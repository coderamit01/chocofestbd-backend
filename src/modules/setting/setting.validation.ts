import * as z from "zod";
import { envVars } from "../../config/env";
import { sanitizeHtml } from "../../lib/sanitize-html";
import { NOTIFICATION_TYPE_KEYS, type NotificationType } from "../notification/notification.constant";

const TELEGRAM_DEFAULTS: Record<NotificationType, boolean> = {
    "order.created": true,
    "order.paymentPending": true,
    "order.cancelledByCustomer": true,
    "stock.low": false,
    "stock.out": true,
    "review.pending": false,
};

const unrecognizedKeysError = {
    error: (issue: z.core.$ZodRawIssue) =>
        issue.code === "unrecognized_keys" ? `Field not allowed: ${issue.keys.join(", ")}` : undefined,
};

const BD_PHONE = /^01[3-9]\d{8}$/;

export const TELEGRAM_TOKEN = /^\d+:[\w-]+$/;

export const TELEGRAM_CHAT_ID = /^-?\d+$/;

const text = (label: string, max: number, fallback = "") =>
    z
        .string({ error: `${label} must be a string` })
        .trim()
        .max(max, { error: `${label} must be at most ${max} characters` })
        .default(fallback);

const url = (label: string) =>
    text(label, 500).refine((value) => value === "" || (URL.canParse(value) && /^https?:\/\//i.test(value)), {
        error: `${label} must be a valid http or https link`,
    });

const phone = (label: string) =>
    text(label, 11).refine((value) => value === "" || BD_PHONE.test(value), {
        error: `${label} must be in the format 01XXXXXXXXX`,
    });

const email = (label: string) =>
    text(label, 200).refine((value) => value === "" || z.email().safeParse(value).success, {
        error: `${label} must be a valid email address`,
    });

const prefix = (label: string, fallback: string) =>
    z
        .string({ error: `${label} must be a string` })
        .trim()
        .toUpperCase()
        .regex(/^[A-Z0-9]{1,10}$/, { error: `${label} must be 1 to 10 letters or numbers, without spaces or dashes` })
        .default(fallback);

const html = (label: string) => text(label, 50000).transform(sanitizeHtml);

const flag = (label: string, fallback: boolean) =>
    z.boolean({ error: `${label} must be true or false` }).default(fallback);

export const STOREFRONT_ICONS = [
    "shield", "truck", "cash", "box", "refresh", "lock", "percent", "gift", "heart", "star", "clock", "phone",
    "home", "grid", "user", "send", "chat", "verified", "flame", "bag", "cart", "products",
] as const;

const linkHref = (label: string) =>
    z
        .string({ error: `${label} must be a string` })
        .trim()
        .min(1, { error: `${label} is required` })
        .max(300, { error: `${label} must be at most 300 characters` })
        .refine((value) => value.startsWith("/") || (URL.canParse(value) && /^https?:\/\//i.test(value)), {
            error: `${label} must start with / or be a valid http or https link`,
        });

const requiredText = (label: string, max: number) =>
    z
        .string({ error: `${label} must be a string` })
        .trim()
        .min(1, { error: `${label} is required` })
        .max(max, { error: `${label} must be at most ${max} characters` });

const listOf = <T extends z.ZodType>(item: T, label: string, max: number, fallback: z.input<T>[]) =>
    z
        .array(item, { error: `${label} must be a list` })
        .max(max, { error: `At most ${max} ${label.toLowerCase()} are allowed` })
        .default(fallback as never);

const iconField = z.enum(STOREFRONT_ICONS, { error: "Choose an icon from the list" });

type Shape = Record<string, z.ZodType>;

const objectOf = <T extends Shape>(shape: T, strict: boolean) =>
    strict ? z.strictObject(shape, unrecognizedKeysError) : z.object(shape);

const eventToggle = (type: NotificationType, strict: boolean) =>
    objectOf({ telegram: flag(`${type} telegram`, TELEGRAM_DEFAULTS[type]) }, strict).prefault({});

export const ACCOUNT_TYPES = ["MERCHANT", "PERSONAL"] as const;

const mobileWallet = (label: string, strict: boolean) =>
    objectOf(
        {
            enabled: flag(`${label} enabled`, false),
            accountType: z
                .enum(ACCOUNT_TYPES, { error: `${label} account type must be MERCHANT or PERSONAL` })
                .default("PERSONAL"),
            accountNumber: phone(`${label} account number`),
            instructions: text(`${label} instructions`, 2000),
        },
        strict,
    )
        .refine((data) => !data.enabled || data.accountNumber, {
            path: ["accountNumber"],
            error: `${label} account number is required when it is enabled`,
        })
        .prefault({});

const bankTransfer = (strict: boolean) =>
    objectOf(
        {
            enabled: flag("Bank transfer enabled", false),
            bankName: text("Bank name", 100),
            accountName: text("Account name", 100),
            accountNumber: text("Account number", 30),
            branch: text("Branch", 100),
            routingNumber: text("Routing number", 20),
            instructions: text("Bank transfer instructions", 2000),
        },
        strict,
    )
        .refine((data) => !data.enabled || (data.bankName && data.accountName && data.accountNumber), {
            path: ["enabled"],
            error: "Bank name, account name and account number are required when bank transfer is enabled",
        })
        .prefault({});

export const SHOP_BY_CATEGORY_MAX = 20;

export const MENU_ITEM_TYPES = ["CATEGORY", "PAGE", "CUSTOM"] as const;

export type MenuItemType = (typeof MENU_ITEM_TYPES)[number];

const MENU_ITEM_LIMITS = { header: 40, footer: 12 };

const menuItem = (strict: boolean) =>
    objectOf(
        {
            id: requiredText("Menu item id", 40),
            label: requiredText("Label", 40),
            type: z.enum(MENU_ITEM_TYPES, { error: "Menu item type must be CATEGORY, PAGE or CUSTOM" }).default("CUSTOM"),
            categoryId: z.string({ error: "Category must be a string" }).trim().max(60).nullable().default(null),
            url: linkHref("URL"),
            level: z
                .number({ error: "Level must be a number" })
                .int({ error: "Level must be 0 or 1" })
                .min(0, { error: "Level must be 0 or 1" })
                .max(1, { error: "Level must be 0 or 1" })
                .default(0),
            badge: text("Badge", 8),
            newTab: flag("Open in a new tab", false),
            visible: flag("Visible on website", true),
        },
        strict,
    ).refine((item) => item.type !== "CATEGORY" || !!item.categoryId, {
        path: ["categoryId"],
        error: "Pick the category this item links to",
    });

type DefaultMenuItem = [label: string, type: MenuItemType, url: string, badge?: string];

const defaultItems = (prefix: string, items: DefaultMenuItem[]) =>
    items.map(([label, type, url, badge = ""], index) => ({
        id: `${prefix}-${index + 1}`,
        label,
        type,
        categoryId: null,
        url,
        level: 0,
        badge,
        newTab: false,
        visible: true,
    }));

const headerMenu = (strict: boolean) =>
    objectOf(
        {
            items: listOf(
                menuItem(strict),
                "Header menu items",
                MENU_ITEM_LIMITS.header,
                defaultItems("header", [
                    ["Home", "PAGE", "/"],
                    ["Chocolates", "CUSTOM", "/category/chocolate"],
                    ["Gift boxes", "CUSTOM", "/category/gift-boxes"],
                    ["Offers", "PAGE", "/offers", "Hot"],
                    ["Brands", "CUSTOM", "/brands"],
                    ["New arrivals", "CUSTOM", "/new-arrivals"],
                    ["Blog", "CUSTOM", "/blog"],
                ]),
            ),
        },
        strict,
    )
        .refine((menu) => (menu.items[0]?.level ?? 0) === 0, {
            path: ["items", 0, "level"],
            error: "The first item can't be a dropdown item",
        })
        .prefault({});

const footerColumn = (strict: boolean, title: string, items: DefaultMenuItem[], prefix: string) =>
    objectOf(
        {
            title: requiredText("Column heading", 40).default(title),
            visible: flag("Show this column", true),
            items: listOf(menuItem(strict), "Column links", MENU_ITEM_LIMITS.footer, defaultItems(prefix, items)),
        },
        strict,
    )
        .refine((column) => column.items.every((item) => item.level === 0 && !item.badge), {
            path: ["items"],
            error: "Footer links can't have dropdown items or badges",
        })
        .prefault({});

const buildMenus = (strict: boolean) =>
    objectOf(
        {
            header: headerMenu(strict),
            footer1: footerColumn(
                strict,
                "Shop",
                [
                    ["Chocolates", "CUSTOM", "/category/chocolates"],
                    ["Gift boxes", "CUSTOM", "/category/gift-boxes"],
                    ["Offers", "PAGE", "/offers"],
                    ["New arrivals", "CUSTOM", "/new-arrivals"],
                    ["All brands", "CUSTOM", "/brands"],
                ],
                "footer1",
            ),
            footer2: footerColumn(
                strict,
                "Help",
                [
                    ["Track order", "PAGE", "/track-order"],
                    ["Delivery info", "PAGE", "/delivery"],
                    ["Returns & refunds", "PAGE", "/returns"],
                    ["FAQ", "PAGE", "/faq"],
                ],
                "footer2",
            ),
            footer3: footerColumn(
                strict,
                "Company",
                [
                    ["About us", "CUSTOM", "/about"],
                    ["Corporate gifting", "CUSTOM", "/corporate-gifting"],
                    ["Blog", "CUSTOM", "/blog"],
                    ["Careers", "CUSTOM", "/careers"],
                ],
                "footer3",
            ),
        },
        strict,
    );

export const MENU_LOCATIONS = ["header", "footer1", "footer2", "footer3"] as const;

export type MenuLocation = (typeof MENU_LOCATIONS)[number];

const trustItem = (strict: boolean) =>
    objectOf(
        { icon: iconField, title: requiredText("Badge title", 60), description: text("Badge description", 120) },
        strict,
    );

const buildStorefront = (strict: boolean) =>
    objectOf(
        {
            announcements: listOf(requiredText("Announcement", 160), "Announcements", 8, [
                "Free delivery inside Dhaka on orders over ৳1,500",
                "Cash on delivery all over Bangladesh — pay when it arrives",
                "Use code CHOCO10 for 10% off your first order",
            ]),
            announcementTrust: text("Announcement trust text", 100, "100% authentic · Cash on delivery"),
            popularSearches: listOf(requiredText("Popular search", 40), "Popular searches", 10, [
                "Lindt",
                "Ferrero Rocher",
                "KitKat",
                "Gift box",
                "Dark chocolate",
            ]),
            mobileLinks: listOf(
                objectOf(
                    {
                        label: requiredText("Link label", 40),
                        href: linkHref("Link"),
                        icon: iconField,
                        tag: text("Link tag", 12),
                    },
                    strict,
                ),
                "Mobile menu links",
                8,
                [
                    { label: "Offers", href: "/offers", icon: "percent", tag: "Hot" },
                    { label: "Gift boxes", href: "/category/gift-boxes", icon: "gift", tag: "" },
                    { label: "Track order", href: "/track-order", icon: "truck", tag: "" },
                    { label: "Wishlist", href: "/wishlist", icon: "heart", tag: "" },
                ],
            ),
            trustItems: listOf(trustItem(strict), "Trust badges", 6, [
                { icon: "shield", title: "100% authentic", description: "Sourced from official importers" },
                { icon: "truck", title: "Delivery in 64 districts", description: "Same day in Dhaka before 12 PM" },
                { icon: "cash", title: "Cash on delivery", description: "Pay when it reaches you" },
                { icon: "box", title: "Cool-packed", description: "Insulated so nothing melts" },
                { icon: "refresh", title: "Easy returns", description: "Damaged? Replaced in 3 days" },
            ]),
            productTrustItems: listOf(trustItem(strict), "Product page badges", 4, [
                { icon: "shield", title: "100% authentic", description: "Official importer" },
                { icon: "cash", title: "Cash on delivery", description: "Pay at your door" },
                { icon: "lock", title: "Secure payment", description: "SSL encrypted" },
            ]),
            homeRails: listOf(
                objectOf(
                    {
                        title: requiredText("Section title", 60),
                        category: requiredText("Category slug", 120),
                        moreLabel: text("View all label", 40, "View all"),
                    },
                    strict,
                ),
                "Home sections",
                6,
                [
                    { title: "Lindt Collections", category: "lindt", moreLabel: "View all Lindt" },
                    { title: "Coffee Collections", category: "coffee-and-cappuccino", moreLabel: "View all coffee" },
                    { title: "Kitkat Collections", category: "kitkat", moreLabel: "View all" },
                ],
            ),
        },
        strict,
    );

const buildSchemas = (strict: boolean) => ({
    general: objectOf(
        {
            storeName: text("Store name", 100, "ChocoFest BD"),
            tagline: text("Tagline", 200),
            footerText: text("Footer text", 300),
            phone: phone("Phone"),
            whatsapp: phone("WhatsApp number"),
            email: email("Email"),
            address: text("Address", 300),
            mapUrl: url("Map link"),
            businessHours: text("Business hours", 200),
            copyright: text("Copyright text", 200),
        },
        strict,
    ),
    social: objectOf(
        {
            facebook: url("Facebook link"),
            instagram: url("Instagram link"),
            youtube: url("YouTube link"),
            tiktok: url("TikTok link"),
            messenger: url("Messenger link"),
        },
        strict,
    ),
    seo: objectOf(
        {
            metaTitle: text("Meta title", 150),
            // %s is replaced by the page name, e.g. "Gift boxes | ChocoFest BD"
            titleTemplate: text("Title template", 100, "%s | ChocoFest BD").refine((value) => value === "" || value.includes("%s"), {
                error: "Title template must include %s where the page name goes",
            }),
            allowIndexing: flag("Allow indexing", true),
            metaDescription: text("Meta description", 300),
            googleAnalyticsId: text("Google Analytics id", 50),
            gtmId: text("GTM id", 50),
            facebookPixelId: text("Facebook Pixel id", 50),
            searchConsoleCode: text("Search Console code", 200),
            robotsTxt: text("robots.txt", 5000),
        },
        strict,
    ),
    payment: objectOf(
        {
            cod: objectOf(
                {
                    enabled: flag("Cash on delivery enabled", true),
                    instructions: text("Cash on delivery instructions", 2000),
                },
                strict,
            ).prefault({}),
            bkash: mobileWallet("bKash", strict),
            nagad: mobileWallet("Nagad", strict),
            rocket: mobileWallet("Rocket", strict),
            bankTransfer: bankTransfer(strict),
        },
        strict,
    ).refine(
        (data) =>
            data.cod.enabled || data.bkash.enabled || data.nagad.enabled || data.rocket.enabled || data.bankTransfer.enabled,
        { error: "Enable at least one payment method" },
    ),
    inventory: objectOf(
        {
            defaultLowStockThreshold: z
                .number({ error: "Low stock threshold must be a number" })
                .int({ error: "Low stock threshold must be a whole number" })
                .min(0, { error: "Low stock threshold cannot be negative" })
                .max(1000, { error: "Low stock threshold must be at most 1000" })
                .default(5),
            showOutOfStock: flag("showOutOfStock", true),
            showStockCount: flag("showStockCount", false),
        },
        strict,
    ),
    maintenance: objectOf(
        {
            enabled: flag("Maintenance mode", false),
            message: text("Maintenance message", 500, "We are updating our store. Please check back soon."),
            storeClosed: flag("Store closed", false),
            closedMessage: text("Store closed message", 500),
        },
        strict,
    ),
    notifications: objectOf(
        {
            telegramEnabled: flag("Telegram enabled", false),
            telegramBotToken: text("Bot token", 100).refine((value) => value === "" || TELEGRAM_TOKEN.test(value), {
                error: "Bot token must look like 123456789:ABC… — copy it from @BotFather",
            }),
            telegramChatId: text("Group chat ID", 30).refine((value) => value === "" || TELEGRAM_CHAT_ID.test(value), {
                error: "Group chat ID must be a number like -1001234567890",
            }),
            events: objectOf(
                Object.fromEntries(
                    NOTIFICATION_TYPE_KEYS.map((type) => [type, eventToggle(type, strict)]),
                ) as unknown as Record<NotificationType, ReturnType<typeof eventToggle>>,
                strict,
            ).prefault({}),
        },
        strict,
    ).superRefine((data, ctx) => {
        // Only checked when saving: a stored value failing this would reset every notification setting to defaults.
        // The .env values still work as a fallback, so the fields are only required when neither is set.
        if (!strict || !data.telegramEnabled || (envVars.TELEGRAM_BOT_TOKEN && envVars.TELEGRAM_CHAT_ID)) return;

        if (!data.telegramBotToken) {
            ctx.addIssue({ code: "custom", path: ["telegramBotToken"], message: "Add the bot token to turn on Telegram" });
        }
        if (!data.telegramChatId) {
            ctx.addIssue({ code: "custom", path: ["telegramChatId"], message: "Add the group chat ID to turn on Telegram" });
        }
    }),
    numbering: objectOf(
        {
            orderPrefix: prefix("Order number prefix", "CF"),
            invoicePrefix: prefix("Invoice number prefix", "INV"),
            skuPrefix: prefix("SKU prefix", "CF"),
        },
        strict,
    ),
    storefront: buildStorefront(strict),
    menus: buildMenus(strict),
    // Categories (main or sub) shown in "Shop by category" on the home page, in this order. Empty hides the section.
    shopByCategory: objectOf(
        {
            categoryIds: listOf(requiredText("Category", 60), "Categories", SHOP_BY_CATEGORY_MAX, []).refine(
                (ids) => new Set(ids).size === ids.length,
                { error: "Each category can only be added once" },
            ),
        },
        strict,
    ),
    legal: objectOf(
        {
            terms: html("Terms"),
            privacyPolicy: html("Privacy policy"),
            returnPolicy: html("Return policy"),
            deliveryPolicy: html("Delivery policy"),
        },
        strict,
    ),
});

export const settingInputSchemas = buildSchemas(true);
export const settingStoredSchemas = buildSchemas(false);

export const SETTING_GROUPS = Object.keys(settingInputSchemas) as SettingGroup[];

export type SettingGroup = keyof typeof settingInputSchemas;
export type SettingValue<G extends SettingGroup> = z.output<(typeof settingStoredSchemas)[G]>;

export const SETTING_IMAGE_FIELDS = {
    general: ["logo", "darkLogo", "favicon"],
    social: [],
    seo: ["ogImage"],
    payment: ["cod", "bkash", "nagad", "rocket", "bankTransfer"],
    inventory: [],
    maintenance: [],
    notifications: [],
    numbering: [],
    storefront: [],
    menus: [],
    shopByCategory: [],
    legal: [],
} as const satisfies Record<SettingGroup, readonly string[]>;

export const ALL_SETTING_IMAGE_FIELDS = [...new Set(Object.values(SETTING_IMAGE_FIELDS).flat())];

export const settingGroupParamSchema = z.object({
    group: z.enum(SETTING_GROUPS as [SettingGroup, ...SettingGroup[]], { error: "Invalid setting group" }),
});

export const settingImageParamSchema = settingGroupParamSchema.extend({
    field: z.string({ error: "Image field is required" }).trim().min(1, { error: "Image field is required" }),
});
