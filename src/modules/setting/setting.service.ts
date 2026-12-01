import { prisma } from "../../lib/prisma";
import { AppError } from "../../helpers/AppError";
import type { Prisma } from "../../generated/prisma/client";
import { deleteFile, getFileUrl, uploadFile } from "../../lib/storage";
import {
    MENU_LOCATIONS,
    SETTING_GROUPS,
    SETTING_IMAGE_FIELDS,
    settingInputSchemas,
    settingStoredSchemas,
    type SettingGroup,
    type SettingValue,
} from "./setting.validation";
import type { SettingFiles } from "./setting.interface";
import { integrationService } from "../integration/integration.service";

type ImageKeys = Record<string, string>;

type LoadedGroup<G extends SettingGroup> = { value: SettingValue<G>; images: ImageKeys };

const cache = new Map<SettingGroup, LoadedGroup<SettingGroup>>();

const allowedImageFields = (group: SettingGroup): readonly string[] => SETTING_IMAGE_FIELDS[group];

const cleanImageKeys = (group: SettingGroup, images: unknown): ImageKeys => {
    if (!images || typeof images !== "object" || Array.isArray(images)) {
        return {};
    }

    const allowed = allowedImageFields(group);

    return Object.fromEntries(
        Object.entries(images).filter(
            (entry): entry is [string, string] => allowed.includes(entry[0]) && typeof entry[1] === "string",
        ),
    );
};

const loadGroup = async <G extends SettingGroup>(group: G): Promise<LoadedGroup<G>> => {
    const cached = cache.get(group);

    if (cached) {
        return cached as LoadedGroup<G>;
    }

    const row = await prisma.setting.findUnique({
        where: { key: group },
        select: { value: true, images: true },
    });

    const schema = settingStoredSchemas[group];
    const parsed = schema.safeParse(row?.value ?? {});

    if (!parsed.success) {
        console.error(`Stored "${group}" settings are invalid. Using defaults.`, parsed.error.issues);
    }

    const loaded = {
        value: (parsed.success ? parsed.data : schema.parse({})) as SettingValue<G>,
        images: cleanImageKeys(group, row?.images),
    };

    cache.set(group, loaded);

    return loaded;
};

const imageUrls = (group: SettingGroup, images: ImageKeys) =>
    Object.fromEntries(allowedImageFields(group).map((field) => [field, getFileUrl(images[field])]));

const toAdminView = <G extends SettingGroup>(group: G, loaded: LoadedGroup<G>) => ({
    group,
    value: loaded.value,
    images: imageUrls(group, loaded.images),
});

const saveImages = async (group: SettingGroup, images: ImageKeys, userId: string) => {
    await prisma.setting.upsert({
        where: { key: group },
        create: { key: group, images, updatedById: userId },
        update: { images, updatedById: userId },
    });

    cache.delete(group);
};

export const getSetting = async <G extends SettingGroup>(group: G) => (await loadGroup(group)).value;

type Menus = SettingValue<"menus">;
type MenuItem = Menus["header"]["items"][number];
type MenuCategory = { slug: string; isActive: boolean };

export type PublicMenuLink = { label: string; href: string; badge: string; newTab: boolean; children: PublicMenuLink[] };

const loadMenuCategories = async (menus: Menus) => {
    const ids = [
        ...new Set(
            MENU_LOCATIONS.flatMap((location) => menus[location].items)
                .filter((item) => item.type === "CATEGORY" && item.categoryId)
                .map((item) => item.categoryId as string),
        ),
    ];

    if (!ids.length) return new Map<string, MenuCategory>();

    const categories = await prisma.category.findMany({
        where: { id: { in: ids }, deletedAt: null },
        select: { id: true, slug: true, isActive: true },
    });

    return new Map(categories.map(({ id, ...category }) => [id, category]));
};

const categoryUrl = (slug: string) => `/category/${slug}`;

/** Category items always point at the category's current slug. */
const withCategoryUrls = (menus: Menus, categories: Map<string, MenuCategory>): Menus => {
    const fix = (item: MenuItem): MenuItem => {
        const category = item.type === "CATEGORY" && item.categoryId ? categories.get(item.categoryId) : undefined;
        return category ? { ...item, url: categoryUrl(category.slug) } : item;
    };

    return Object.fromEntries(
        MENU_LOCATIONS.map((location) => [location, { ...menus[location], items: menus[location].items.map(fix) }]),
    ) as Menus;
};

const toPublicMenus = (menus: Menus, categories: Map<string, MenuCategory>) => {
    // Hidden items, and items whose category was deleted or switched off, stay off the website
    const isLive = (item: MenuItem) => {
        if (!item.visible) return false;
        if (item.type !== "CATEGORY") return true;
        const category = item.categoryId ? categories.get(item.categoryId) : undefined;
        return !!category?.isActive;
    };

    const toLink = (item: MenuItem): PublicMenuLink => ({
        label: item.label,
        href: item.url,
        badge: item.badge,
        newTab: item.newTab,
        children: [],
    });

    const header: PublicMenuLink[] = [];
    let parentLive = false;

    for (const item of menus.header.items) {
        if (item.level === 0) {
            parentLive = isLive(item);
            if (parentLive) header.push(toLink(item));
        } else if (parentLive && isLive(item)) {
            header.at(-1)?.children.push(toLink(item));
        }
    }

    const footer = (["footer1", "footer2", "footer3"] as const)
        .map((location) => menus[location])
        .filter((column) => column.visible)
        .map((column) => ({
            heading: column.title,
            links: column.items.filter(isLive).map(({ label, url, newTab }) => ({ label, href: url, newTab })),
        }))
        .filter((column) => column.links.length > 0);

    return { header, footer };
};

const getMenusView = async () => {
    const menus = await getSetting("menus");
    return withCategoryUrls(menus, await loadMenuCategories(menus));
};

export const settingService = {
    getAllSettings: async () => {
        const groups = await Promise.all(SETTING_GROUPS.map(async (group) => toAdminView(group, await loadGroup(group))));
        return groups;
    },

    getSettingGroup: async <G extends SettingGroup>(group: G) => {
        return toAdminView(group, await loadGroup(group));
    },

    updateSettingGroup: async (group: SettingGroup, body: unknown, userId: string) => {
        const value = (await settingInputSchemas[group].parseAsync(body ?? {})) as Prisma.InputJsonValue;

        await prisma.setting.upsert({
            where: { key: group },
            create: { key: group, value, updatedById: userId },
            update: { value, updatedById: userId },
        });

        cache.delete(group);

        return toAdminView(group, await loadGroup(group));
    },

    uploadSettingImages: async (group: SettingGroup, files: SettingFiles | undefined, userId: string) => {
        const entries = Object.entries(files ?? {}).flatMap(([field, list]) => (list?.[0] ? [[field, list[0]] as const] : []));

        if (!entries.length) {
            throw new AppError("Upload at least one image", 400);
        }

        const allowed = allowedImageFields(group);
        const invalid = entries.map(([field]) => field).filter((field) => !allowed.includes(field));

        if (invalid.length) {
            throw new AppError(
                allowed.length
                    ? `Image field not allowed: ${invalid.join(", ")}. Allowed: ${allowed.join(", ")}`
                    : `The ${group} settings have no images`,
                400,
            );
        }

        const uploaded: ImageKeys = {};

        try {
            for (const [field, file] of entries) {
                const { key } = await uploadFile(file, "settings", { accept: ["image", "svg"] });
                uploaded[field] = key;
            }
        } catch (error) {
            await Promise.all(Object.values(uploaded).map((key) => deleteFile(key)));
            throw error;
        }

        const current = await loadGroup(group);
        const oldKeys = Object.keys(uploaded).map((field) => current.images[field]);

        try {
            await saveImages(group, { ...current.images, ...uploaded }, userId);
        } catch (error) {
            await Promise.all(Object.values(uploaded).map((key) => deleteFile(key)));
            throw error;
        }

        await Promise.all(oldKeys.map((key) => deleteFile(key)));

        return toAdminView(group, await loadGroup(group));
    },

    removeSettingImage: async (group: SettingGroup, field: string, userId: string) => {
        if (!allowedImageFields(group).includes(field)) {
            throw new AppError("Image field not found", 404);
        }

        const current = await loadGroup(group);
        const oldKey = current.images[field];

        if (!oldKey) {
            throw new AppError("No image to remove", 404);
        }

        const { [field]: _removed, ...rest } = current.images;

        await saveImages(group, rest, userId);
        await deleteFile(oldKey);

        return toAdminView(group, await loadGroup(group));
    },

    getPublicSettings: async () => {
        const [integrations, general, social, seo, payment, inventory, maintenance, storefront, menus, shopByCategory] = await Promise.all([
            integrationService.getIntegrations(),
            loadGroup("general"),
            loadGroup("social"),
            loadGroup("seo"),
            loadGroup("payment"),
            loadGroup("inventory"),
            loadGroup("maintenance"),
            loadGroup("storefront"),
            loadGroup("menus"),
            loadGroup("shopByCategory"),
        ]);
        const menuCategories = await loadMenuCategories(menus.value);

        const paymentLogo = (field: string) => getFileUrl(payment.images[field]);
        const { cod, bkash, nagad, rocket, bankTransfer } = payment.value;

        const paymentMethods = [
            { method: "COD", label: "Cash on Delivery", logo: paymentLogo("cod"), ...cod },
            { method: "BKASH", label: "bKash", logo: paymentLogo("bkash"), ...bkash },
            { method: "NAGAD", label: "Nagad", logo: paymentLogo("nagad"), ...nagad },
            { method: "ROCKET", label: "Rocket", logo: paymentLogo("rocket"), ...rocket },
            { method: "BANK_TRANSFER", label: "Bank Transfer", logo: paymentLogo("bankTransfer"), ...bankTransfer },
        ]
            .filter((method) => method.enabled)
            .map(({ enabled: _enabled, ...method }) => method);

        return {
            general: { ...general.value, ...imageUrls("general", general.images) },
            social: social.value,
            seo: { ...seo.value, ...imageUrls("seo", seo.images) },
            // Tags the store adds to every page, from Settings › Integrations
            tracking: {
                gaMeasurementId: integrations.gaMeasurementId,
                gtmId: seo.value.gtmId,
                metaPixelId: integrations.metaPixelId,
                searchConsoleCode: integrations.gscVerification,
            },
            paymentMethods,
            inventory: {
                showOutOfStock: inventory.value.showOutOfStock,
                showStockCount: inventory.value.showStockCount,
            },
            maintenance: maintenance.value,
            storefront: storefront.value,
            menus: toPublicMenus(withCategoryUrls(menus.value, menuCategories), menuCategories),
            shopByCategory: shopByCategory.value,
        };
    },

    getShopByCategory: () => getSetting("shopByCategory"),

    updateShopByCategory: async (body: unknown, userId: string) => {
        const { categoryIds } = await settingInputSchemas.shopByCategory.parseAsync(body ?? {});

        if (categoryIds.length) {
            const found = await prisma.category.findMany({
                where: { id: { in: categoryIds }, deletedAt: null },
                select: { id: true },
            });

            if (found.length !== categoryIds.length) {
                throw new AppError("Some categories were deleted. Remove them and try again.", 400);
            }
        }

        await settingService.updateSettingGroup("shopByCategory", { categoryIds }, userId);
        return getSetting("shopByCategory");
    },

    getMenus: getMenusView,

    updateMenus: async (body: unknown, userId: string) => {
        await settingService.updateSettingGroup("menus", body, userId);
        return getMenusView();
    },

    getLegalPages: async () => {
        const [legal, row] = await Promise.all([
            loadGroup("legal"),
            prisma.setting.findUnique({ where: { key: "legal" }, select: { updatedAt: true } }),
        ]);

        return { ...legal.value, updatedAt: row?.updatedAt ?? null };
    },
};
