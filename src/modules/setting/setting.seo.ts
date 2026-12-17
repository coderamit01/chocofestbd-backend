import { ProductStatus } from "../../generated/prisma/enums";
import { prisma } from "../../lib/prisma";

const META_DESCRIPTION_MIN = 70;
const BANNER_TITLE_MIN = 5;
const SPEC_TEXT = /^\s*(weight|origin|size|brand|country)\s*:/i;

type SeoItemType = "product" | "category" | "brand" | "banner";

type SeoIssue = "no-description" | "weak-meta" | "duplicate-title" | "no-image" | "weak-alt";

type SeoHealthItem = { type: SeoItemType; id: string; name: string; issues: SeoIssue[] };

type Checks = Partial<Record<SeoIssue, boolean>>;

const isWeakMeta = (text: string | null) => !text || text.trim().length < META_DESCRIPTION_MIN || SPEC_TEXT.test(text);

const toItem = (type: SeoItemType, { id, name }: { id: string; name: string }, checks: Checks): SeoHealthItem => ({
    type,
    id,
    name,
    issues: (Object.keys(checks) as SeoIssue[]).filter((issue) => checks[issue]),
});

const titleKey = (name: string) => name.trim().toLowerCase();

const repeatedTitles = (names: string[]) => {
    const seen = new Set<string>();
    return new Set(names.map(titleKey).filter((key) => seen.size === seen.add(key).size));
};

export const getSeoHealth = async () => {
    const active = { isActive: true, deletedAt: null };
    const activeProducts = { status: ProductStatus.ACTIVE, deletedAt: null };
    const groupSelect = { id: true, name: true, description: true, metaDescription: true };

    const [products, withoutText, categories, brands, banners] = await Promise.all([
        prisma.product.findMany({
            where: activeProducts,
            select: { id: true, name: true, image: true, metaDescription: true },
            orderBy: { name: "asc" },
        }),
        prisma.product.findMany({
            where: { ...activeProducts, OR: [{ description: null }, { description: "" }] },
            select: { id: true },
        }),
        prisma.category.findMany({ where: active, select: { ...groupSelect, image: true }, orderBy: { name: "asc" } }),
        prisma.brand.findMany({ where: active, select: { ...groupSelect, logo: true }, orderBy: { name: "asc" } }),
        prisma.banner.findMany({ where: { isActive: true }, select: { id: true, title: true }, orderBy: { title: "asc" } }),
    ]);

    const missingText = new Set(withoutText.map((product) => product.id));
    const repeated = repeatedTitles(products.map((product) => product.name));

    const items = [
        ...products.map((product) =>
            toItem("product", product, {
                "duplicate-title": repeated.has(titleKey(product.name)),
                "no-description": missingText.has(product.id),
                "no-image": !product.image,
                "weak-meta": isWeakMeta(product.metaDescription),
            }),
        ),
        ...categories.map((category) =>
            toItem("category", category, {
                "no-description": !category.description?.trim(),
                "no-image": !category.image,
                "weak-meta": isWeakMeta(category.metaDescription),
            }),
        ),
        ...brands.map((brand) =>
            toItem("brand", brand, {
                "no-description": !brand.description?.trim(),
                "no-image": !brand.logo,
                "weak-meta": isWeakMeta(brand.metaDescription),
            }),
        ),
        ...banners.map(({ id, title }) =>
            toItem("banner", { id, name: title }, { "weak-alt": title.trim().length < BANNER_TITLE_MIN || /\d\s*$/.test(title) }),
        ),
    ];

    return items.filter((item) => item.issues.length > 0);
};
