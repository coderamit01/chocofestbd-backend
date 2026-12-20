import { randomBytes } from "node:crypto";
import { prisma } from "../../lib/prisma";
import { AppError } from "../../helpers/AppError";
import { generateSlug } from "../../helpers/generateSlug";
import type { Prisma } from "../../generated/prisma/client";
import { OrderStatus, ProductStatus, UserRole } from "../../generated/prisma/enums";
import { deleteFile, getFileUrl, getThumbnailUrl, uploadFile } from "../../lib/storage";
import { getPagination, paginationMeta } from "../../shared/pagination";
import { buildRangeFilter, buildSearchFilter } from "../../shared/filters";
import { inStockWhere, outOfStockWhere } from "../../helpers/stock";
import { getSetting } from "../setting/setting.service";
import type { ProductFiles } from "./product.interface";
import { BOUGHT_TOGETHER_LIMIT } from "./product.validation";
import type {
    AdminProductSortOption,
    BulkUpdateProductsPayload,
    CreateProductPayload,
    GetAdminProductsQuery,
    GetAllProductsQuery,
    GetTrashedProductsQuery,
    ProductSortOption,
    UpdateProductPayload,
} from "./product.validation";

const MAX_GALLERY_IMAGES = 8;

const COST_PRICE_ROLES: UserRole[] = [UserRole.SUPER_ADMIN, UserRole.ADMIN];

const TRASH_ROLES: UserRole[] = [UserRole.SUPER_ADMIN, UserRole.ADMIN];

const canSeeCostPrice = (role: UserRole | undefined) => role !== undefined && COST_PRICE_ROLES.includes(role);

const productSelect = {
    id: true,
    name: true,
    slug: true,
    sku: true,
    shortDescription: true,
    description: true,
    image: true,
    price: true,
    discountPrice: true,
    stock: true,
    lowStockThreshold: true,
    manageStock: true,
    stockStatus: true,
    status: true,
    isFeatured: true,
    category: { select: { id: true, name: true, slug: true } },
    brand: { select: { id: true, name: true, slug: true } },
    tags: { select: { id: true, name: true, slug: true } },
    imageGallery: {
        select: { id: true, url: true, alt: true, sortOrder: true },
        orderBy: { sortOrder: "asc" },
    },
    collections: { select: { collectionId: true } },
    soldCount: true,
    averageRating: true,
    reviewCount: true,
    metaTitle: true,
    metaDescription: true,
    metaImage: true,
    createdAt: true,
    updatedAt: true,
} satisfies Prisma.ProductSelect;

const productEditorSelect = {
    ...productSelect,
    boughtTogetherAuto: true,
    boughtTogether: {
        orderBy: { position: "asc" },
        select: {
            related: {
                select: {
                    id: true,
                    name: true,
                    sku: true,
                    image: true,
                    price: true,
                    discountPrice: true,
                    stock: true,
                    manageStock: true,
                    stockStatus: true,
                    status: true,
                },
            },
        },
    },
} satisfies Prisma.ProductSelect;

const BOUGHT_TOGETHER_ORDER_SCAN = 20;

const ensureBoughtTogether = async (ids: string[], productId?: string) => {
    if (productId && ids.includes(productId)) {
        throw new AppError("A product can’t be bought together with itself", 400);
    }

    const found = await prisma.product.count({ where: { id: { in: ids }, deletedAt: null } });

    if (found !== ids.length) {
        throw new AppError("One or more frequently bought together products were not found", 404);
    }
};

const boughtTogetherRows = (ids: string[]) => ids.map((relatedId, position) => ({ relatedId, position }));

export const productListSelect = {
    id: true,
    name: true,
    slug: true,
    image: true,
    imageKey: true,
    price: true,
    discountPrice: true,
    stock: true,
    manageStock: true,
    stockStatus: true,
    isFeatured: true,
    averageRating: true,
    reviewCount: true,
    updatedAt: true,
    category: { select: { id: true, name: true, slug: true } },
    brand: { select: { id: true, name: true, slug: true } },
} satisfies Prisma.ProductSelect;

const productAdminListSelect = {
    ...productListSelect,
    sku: true,
    status: true,
    lowStockThreshold: true,
    soldCount: true,
    createdAt: true,
} satisfies Prisma.ProductSelect;

const productSortOrders: Record<ProductSortOption, Prisma.ProductOrderByWithRelationInput[]> = {
    newest: [{ createdAt: "desc" }],
    price_low: [{ price: "asc" }],
    price_high: [{ price: "desc" }],
    popular: [{ soldCount: "desc" }, { createdAt: "desc" }],
    rating: [{ averageRating: "desc" }, { reviewCount: "desc" }],
};

const adminProductSortOrders: Record<AdminProductSortOption, Prisma.ProductOrderByWithRelationInput[]> = {
    ...productSortOrders,
    stock_low: [{ stock: "asc" }, { createdAt: "desc" }],
};

const lowStockWhere: Prisma.ProductWhereInput = {
    manageStock: true,
    stock: { gt: 0, lte: prisma.product.fields.lowStockThreshold },
};

const adminStockWhere: Record<NonNullable<GetAdminProductsQuery["stock"]>, Prisma.ProductWhereInput> = {
    in: inStockWhere,
    low: lowStockWhere,
    out: outOfStockWhere,
};

const makeSlug = async (name: string) => {
    const baseSlug = generateSlug(name);

    if (!baseSlug) {
        throw new AppError("Name must contain letters or numbers", 400);
    }

    let slug = baseSlug;
    let number = 2;

    while (true) {
        const found = await prisma.product.findUnique({ where: { slug }, select: { id: true } });

        if (!found) {
            return slug;
        }

        slug = `${baseSlug}-${number}`;
        number++;
    }
};

const makeSku = async () => {
    const { skuPrefix } = await getSetting("numbering");

    for (let i = 0; i < 5; i++) {
        const sku = `${skuPrefix}-${randomBytes(4).toString("hex").toUpperCase()}`;
        const found = await prisma.product.findUnique({ where: { sku }, select: { id: true } });

        if (!found) {
            return sku;
        }
    }

    throw new AppError("Could not create a SKU, please enter one", 500);
};

const buildProductFilters = async (query: GetAllProductsQuery, onlyActiveCategories: boolean) => {
    const { searchTerm, category, brand, tag, minPrice, maxPrice, minRating, inStock, isFeatured } = query;

    const filters: Prisma.ProductWhereInput[] = [
        { deletedAt: null },
        buildSearchFilter<Prisma.ProductWhereInput>(searchTerm, ["name", "sku"]),
    ];

    if (category) {
        const categoryWhere: Prisma.CategoryWhereInput = { deletedAt: null };

        if (onlyActiveCategories) {
            categoryWhere.isActive = true;
        }

        const allCategories = await prisma.category.findMany({
            where: categoryWhere,
            select: { id: true, slug: true, parentId: true },
        });
        const roots = allCategories.filter((found) => category.includes(found.slug)).map((found) => found.id);

        if (!roots.length) {
            throw new AppError("Category not found", 404);
        }

        const categoryIds = new Set(roots);
        let added = true;
        while (added) {
            added = false;
            allCategories.forEach((found) => {
                if (found.parentId && categoryIds.has(found.parentId) && !categoryIds.has(found.id)) {
                    categoryIds.add(found.id);
                    added = true;
                }
            });
        }
        filters.push({ categoryId: { in: [...categoryIds] } });
    }

    if (brand) {
        filters.push({ brand: { slug: { in: brand }, deletedAt: null } });
    }

    if (tag) {
        filters.push({ tags: { some: { slug: tag } } });
    }

    const priceRange = buildRangeFilter(minPrice, maxPrice);

    if (priceRange) {
        filters.push({
            OR: [
                { discountPrice: null, price: priceRange },
                { discountPrice: priceRange },
            ],
        });
    }

    if (minRating !== undefined) {
        filters.push({ averageRating: { gte: minRating } });
    }

    if (inStock === true) {
        filters.push(inStockWhere);
    }

    if (inStock === false) {
        filters.push(outOfStockWhere);
    }

    if (isFeatured !== undefined) {
        filters.push({ isFeatured });
    }

    return filters;
};

export const productService = {
    getAllProducts: async (query: GetAllProductsQuery) => {
        const filters = await buildProductFilters(query, true);
        filters.push({ status: ProductStatus.ACTIVE });

        const where: Prisma.ProductWhereInput = { AND: filters };

        const [products, total] = await prisma.$transaction([
            prisma.product.findMany({
                where,
                select: productListSelect,
                orderBy: productSortOrders[query.sortBy],
                ...getPagination(query),
            }),
            prisma.product.count({ where }),
        ]);

        const productList = products.map(({ imageKey, ...product }) => ({
            ...product,
            thumbnail: getThumbnailUrl(imageKey),
        }));

        return { products: productList, meta: paginationMeta(query, total) };
    },

    getAdminProducts: async (query: GetAdminProductsQuery, role: UserRole) => {
        const filters = await buildProductFilters({ ...query, sortBy: "newest" }, false);

        if (query.status) {
            filters.push({ status: query.status });
        }

        if (query.stock) {
            filters.push(adminStockWhere[query.stock]);
        }

        const where: Prisma.ProductWhereInput = { AND: filters };

        const [products, total] = await prisma.$transaction([
            prisma.product.findMany({
                where,
                select: { ...productAdminListSelect, costPrice: canSeeCostPrice(role) },
                orderBy: adminProductSortOrders[query.sortBy],
                ...getPagination(query),
            }),
            prisma.product.count({ where }),
        ]);

        const productList = products.map(({ imageKey, ...product }) => ({
            ...product,
            thumbnail: getThumbnailUrl(imageKey),
        }));

        return { products: productList, meta: paginationMeta(query, total) };
    },

    getProductById: async (productId: string, role: UserRole) => {
        const product = await prisma.product.findFirst({
            where: { id: productId, deletedAt: null },
            select: { ...productEditorSelect, costPrice: canSeeCostPrice(role) },
        });

        if (!product) {
            throw new AppError("Product not found", 404);
        }

        return product;
    },

    getBoughtTogether: async (productId: string) => {
        const product = await prisma.product.findFirst({
            where: { id: productId, status: ProductStatus.ACTIVE, deletedAt: null },
            select: { boughtTogetherAuto: true, boughtTogether: { orderBy: { position: "asc" }, select: { relatedId: true } } },
        });

        if (!product) {
            throw new AppError("Product not found", 404);
        }

        const picked = product.boughtTogether.map((item) => item.relatedId);
        const ordered =
            product.boughtTogetherAuto && picked.length < BOUGHT_TOGETHER_LIMIT
                ? await prisma.orderItem.groupBy({
                      by: ["productId"],
                      where: {
                          productId: { notIn: [productId, ...picked] },
                          order: {
                              status: { notIn: [OrderStatus.CANCELLED, OrderStatus.RETURNED] },
                              items: { some: { productId } },
                          },
                      },
                      _count: { productId: true },
                      orderBy: { _count: { productId: "desc" } },
                      take: BOUGHT_TOGETHER_ORDER_SCAN,
                  })
                : [];
        const candidates = [...picked, ...ordered.map((item) => item.productId).filter((id): id is string => Boolean(id))];

        if (!candidates.length) return [];

        const products = await prisma.product.findMany({
            where: { AND: [{ id: { in: candidates }, status: ProductStatus.ACTIVE, deletedAt: null }, inStockWhere] },
            select: productListSelect,
        });
        const byId = new Map(products.map(({ imageKey, ...item }) => [item.id, { ...item, thumbnail: getThumbnailUrl(imageKey) }]));

        return candidates.flatMap((id) => byId.get(id) ?? []).slice(0, BOUGHT_TOGETHER_LIMIT);
    },

    getProductBySlug: async (slug: string) => {
        const product = await prisma.product.findFirst({
            where: { slug, status: ProductStatus.ACTIVE, deletedAt: null },
            select: productSelect,
        });

        if (!product) {
            throw new AppError("Product not found", 404);
        }

        return product;
    },

    createProduct: async (payload: CreateProductPayload, files: ProductFiles | undefined, role: UserRole) => {
        const imageFile = files?.image?.[0];
        const metaImageFile = files?.metaImage?.[0];
        const galleryFiles = files?.gallery ?? [];
        const status = payload.status ?? ProductStatus.ACTIVE;

        if (payload.costPrice !== undefined && !canSeeCostPrice(role)) {
            throw new AppError("You are not allowed to set the cost price", 403);
        }

        if (status === ProductStatus.ACTIVE && !imageFile) {
            throw new AppError("An active product needs a main image. Upload an image or save it as a draft", 400);
        }

        const category = await prisma.category.findFirst({
            where: { id: payload.categoryId, deletedAt: null },
            select: { id: true },
        });

        if (!category) {
            throw new AppError("Category not found", 404);
        }

        if (payload.brandId) {
            const brand = await prisma.brand.findFirst({
                where: { id: payload.brandId, deletedAt: null },
                select: { id: true },
            });

            if (!brand) {
                throw new AppError("Brand not found", 404);
            }
        }

        if (payload.boughtTogetherIds?.length) {
            await ensureBoughtTogether(payload.boughtTogetherIds);
        }

        if (payload.tagIds?.length) {
            const tagCount = await prisma.tag.count({ where: { id: { in: payload.tagIds } } });

            if (tagCount !== payload.tagIds.length) {
                throw new AppError("One or more tags were not found", 404);
            }
        }

        if (payload.sku) {
            const skuUsed = await prisma.product.findUnique({ where: { sku: payload.sku }, select: { id: true } });

            if (skuUsed) {
                throw new AppError("A product with this SKU already exists", 409);
            }
        }

        if (payload.slug) {
            const slugUsed = await prisma.product.findUnique({ where: { slug: payload.slug }, select: { id: true } });

            if (slugUsed) {
                throw new AppError("A product with this slug already exists", 409);
            }
        }

        const slug = payload.slug ?? (await makeSlug(payload.name));
        const sku = payload.sku ?? (await makeSku());

        const savedFiles: string[] = [];

        try {
            let imageKey: string | null = null;

            if (imageFile) {
                const result = await uploadFile(imageFile, "products", { thumbnail: true });
                imageKey = result.key;
                savedFiles.push(result.key);
            }

            let metaImageKey = imageKey;

            if (metaImageFile) {
                const result = await uploadFile(metaImageFile, "products");
                metaImageKey = result.key;
                savedFiles.push(result.key);
            }

            const galleryKeys: string[] = [];

            for (const file of galleryFiles) {
                const result = await uploadFile(file, "products", { thumbnail: true });
                galleryKeys.push(result.key);
                savedFiles.push(result.key);
            }

            const { tagIds, boughtTogetherIds, ...productData } = payload;

            return await prisma.product.create({
                data: {
                    ...productData,
                    status,
                    slug,
                    sku,
                    image: getFileUrl(imageKey),
                    imageKey,
                    metaImage: getFileUrl(metaImageKey),
                    metaImageKey,
                    tags: {
                        connect: (tagIds ?? []).map((id) => ({ id })),
                    },
                    boughtTogether: { create: boughtTogetherRows(boughtTogetherIds ?? []) },
                    imageGallery: {
                        create: galleryKeys.map((key, index) => ({
                            url: getFileUrl(key) as string,
                            key,
                            alt: payload.name,
                            sortOrder: index,
                        })),
                    },
                },
                select: { ...productEditorSelect, costPrice: canSeeCostPrice(role) },
            });
        } catch (error) {
            for (const key of savedFiles) {
                await deleteFile(key);
            }

            throw error;
        }
    },

    updateProduct: async (
        productId: string,
        payload: UpdateProductPayload,
        files: ProductFiles | undefined,
        role: UserRole,
    ) => {
        const imageFile = files?.image?.[0];
        const metaImageFile = files?.metaImage?.[0];
        const galleryFiles = files?.gallery ?? [];
        const removeGalleryIds = payload.removeGalleryImageIds ?? [];

        const hasFiles = Boolean(imageFile || metaImageFile || galleryFiles.length);

        if (!hasFiles && Object.keys(payload).length === 0) {
            throw new AppError("Provide at least one field to update", 400);
        }

        if (payload.costPrice !== undefined && !canSeeCostPrice(role)) {
            throw new AppError("You are not allowed to set the cost price", 403);
        }

        const product = await prisma.product.findFirst({
            where: { id: productId, deletedAt: null },
            select: {
                name: true,
                slug: true,
                sku: true,
                price: true,
                discountPrice: true,
                status: true,
                imageKey: true,
                metaImageKey: true,
                imageGallery: { select: { id: true, key: true, sortOrder: true } },
            },
        });

        if (!product) {
            throw new AppError("Product not found", 404);
        }

        const newPrice = payload.price ?? product.price.toString();
        const newDiscountPrice =
            payload.discountPrice !== undefined ? payload.discountPrice : (product.discountPrice?.toString() ?? null);

        if (newDiscountPrice && Number(newDiscountPrice) >= Number(newPrice)) {
            throw new AppError("Discount price must be lower than the price", 400);
        }

        const newStatus = payload.status ?? product.status;
        const willHaveImage = Boolean(imageFile || product.imageKey);

        if (newStatus === ProductStatus.ACTIVE && !willHaveImage) {
            throw new AppError("An active product needs a main image", 400);
        }

        if (payload.categoryId) {
            const category = await prisma.category.findFirst({
                where: { id: payload.categoryId, deletedAt: null },
                select: { id: true },
            });

            if (!category) {
                throw new AppError("Category not found", 404);
            }
        }

        if (payload.brandId) {
            const brand = await prisma.brand.findFirst({
                where: { id: payload.brandId, deletedAt: null },
                select: { id: true },
            });

            if (!brand) {
                throw new AppError("Brand not found", 404);
            }
        }

        if (payload.boughtTogetherIds?.length) {
            await ensureBoughtTogether(payload.boughtTogetherIds, productId);
        }

        if (payload.tagIds?.length) {
            const tagCount = await prisma.tag.count({ where: { id: { in: payload.tagIds } } });

            if (tagCount !== payload.tagIds.length) {
                throw new AppError("One or more tags were not found", 404);
            }
        }

        if (payload.sku && payload.sku !== product.sku) {
            const skuUsed = await prisma.product.findUnique({ where: { sku: payload.sku }, select: { id: true } });

            if (skuUsed) {
                throw new AppError("A product with this SKU already exists", 409);
            }
        }

        if (payload.slug && payload.slug !== product.slug) {
            const slugUsed = await prisma.product.findUnique({ where: { slug: payload.slug }, select: { id: true } });

            if (slugUsed) {
                throw new AppError("A product with this slug already exists", 409);
            }
        }

        const galleryToRemove = product.imageGallery.filter((image) => removeGalleryIds.includes(image.id));

        if (galleryToRemove.length !== removeGalleryIds.length) {
            throw new AppError("One or more gallery images were not found on this product", 404);
        }

        const galleryCount = product.imageGallery.length - galleryToRemove.length + galleryFiles.length;

        if (galleryCount > MAX_GALLERY_IMAGES) {
            throw new AppError(`A product can have at most ${MAX_GALLERY_IMAGES} gallery images`, 400);
        }

        const savedFiles: string[] = [];

        try {
            let imageKey = product.imageKey;

            if (imageFile) {
                const result = await uploadFile(imageFile, "products", { thumbnail: true });
                imageKey = result.key;
                savedFiles.push(result.key);
            }

            let metaImageKey = product.metaImageKey;
            const metaUsedMainImage = !product.metaImageKey || product.metaImageKey === product.imageKey;

            if (metaImageFile) {
                const result = await uploadFile(metaImageFile, "products");
                metaImageKey = result.key;
                savedFiles.push(result.key);
            } else if (metaUsedMainImage) {
                metaImageKey = imageKey;
            }

            const lastSortOrder = Math.max(
                -1,
                payload.galleryOrder ? payload.galleryOrder.length - 1 : -1,
                ...product.imageGallery.map((image) => image.sortOrder),
            );
            const productName = payload.name ?? product.name;
            const newGalleryImages: Prisma.ProductImageCreateWithoutProductInput[] = [];

            for (const file of galleryFiles) {
                const result = await uploadFile(file, "products", { thumbnail: true });
                savedFiles.push(result.key);

                newGalleryImages.push({
                    url: getFileUrl(result.key) as string,
                    key: result.key,
                    alt: productName,
                    sortOrder: lastSortOrder + newGalleryImages.length + 1,
                });
            }

            const { tagIds, boughtTogetherIds, removeGalleryImageIds, galleryOrder, galleryAlts, sku, ...productData } = payload;

            const keptGalleryIds = product.imageGallery
                .map((image) => image.id)
                .filter((id) => !removeGalleryIds.includes(id));
            const orderedIds = galleryOrder?.filter((id) => keptGalleryIds.includes(id)) ?? [];
            const galleryUpdates = keptGalleryIds
                .map((id) => {
                    const position = orderedIds.indexOf(id);
                    const alt = galleryAlts?.[id];
                    const imageData: Prisma.ProductImageUpdateWithoutProductInput = {
                        ...(position >= 0 && { sortOrder: position }),
                        ...(alt !== undefined && { alt: alt || productName }),
                    };
                    return { where: { id }, data: imageData };
                })
                .filter((update) => Object.keys(update.data).length > 0);

            const data: Prisma.ProductUncheckedUpdateInput = {
                ...productData,
                image: getFileUrl(imageKey),
                imageKey,
                metaImage: getFileUrl(metaImageKey),
                metaImageKey,
                imageGallery: {
                    deleteMany: { id: { in: removeGalleryIds } },
                    update: galleryUpdates,
                    create: newGalleryImages,
                },
            };

            if (sku) {
                data.sku = sku;
            }

            if (tagIds !== undefined) {
                data.tags = { set: tagIds.map((id) => ({ id })) };
            }

            if (boughtTogetherIds !== undefined) {
                data.boughtTogether = { deleteMany: {}, create: boughtTogetherRows(boughtTogetherIds) };
            }

            const updatedProduct = await prisma.product.update({
                where: { id: productId },
                data,
                select: { ...productEditorSelect, costPrice: canSeeCostPrice(role) },
            });

            const oldKeys = [product.imageKey, product.metaImageKey, ...galleryToRemove.map((image) => image.key)];
            const keysInUse = [imageKey, metaImageKey];

            for (const key of new Set(oldKeys)) {
                if (key && !keysInUse.includes(key)) {
                    await deleteFile(key);
                }
            }

            return updatedProduct;
        } catch (error) {
            for (const key of savedFiles) {
                await deleteFile(key);
            }

            throw error;
        }
    },

    getTrashedProducts: async (query: GetTrashedProductsQuery) => {
        const where: Prisma.ProductWhereInput = {
            AND: [
                { deletedAt: { not: null } },
                buildSearchFilter<Prisma.ProductWhereInput>(query.searchTerm, ["name", "sku"]),
            ],
        };

        const [products, total] = await prisma.$transaction([
            prisma.product.findMany({
                where,
                select: { ...productListSelect, sku: true, status: true, deletedAt: true },
                orderBy: { deletedAt: "desc" },
                ...getPagination(query),
            }),
            prisma.product.count({ where }),
        ]);

        const productList = products.map(({ imageKey, ...product }) => ({
            ...product,
            thumbnail: getThumbnailUrl(imageKey),
        }));

        return { products: productList, meta: paginationMeta(query, total) };
    },

    restoreProduct: async (productId: string) => {
        const product = await prisma.product.findFirst({
            where: { id: productId, deletedAt: { not: null } },
            select: { category: { select: { deletedAt: true } } },
        });

        if (!product) {
            throw new AppError("Product not found in trash", 404);
        }

        if (product.category.deletedAt) {
            throw new AppError("This product's category is in trash. Restore the category first", 400);
        }

        return prisma.product.update({
            where: { id: productId },
            data: { deletedAt: null },
            select: productSelect,
        });
    },

    getAdminSummary: async (role: UserRole) => {
        const live: Prisma.ProductWhereInput = { deletedAt: null };
        const canSeeTrash = TRASH_ROLES.includes(role);

        const [all, active, draft, archived, lowStock, outOfStock, trash, categories, brands, tags] = await prisma.$transaction([
            prisma.product.count({ where: live }),
            prisma.product.count({ where: { ...live, status: ProductStatus.ACTIVE } }),
            prisma.product.count({ where: { ...live, status: ProductStatus.DRAFT } }),
            prisma.product.count({ where: { ...live, status: ProductStatus.ARCHIVED } }),
            prisma.product.count({ where: { AND: [live, lowStockWhere] } }),
            prisma.product.count({ where: { AND: [live, outOfStockWhere] } }),
            prisma.product.count({ where: { deletedAt: canSeeTrash ? { not: null } : { equals: new Date(0) } } }),
            prisma.category.findMany({ where: { deletedAt: null }, select: { id: true, name: true, slug: true }, orderBy: { name: "asc" } }),
            prisma.brand.findMany({ where: { deletedAt: null }, select: { id: true, name: true, slug: true }, orderBy: { name: "asc" } }),
            prisma.tag.findMany({ select: { id: true, name: true, slug: true }, orderBy: { name: "asc" } }),
        ]);

        return {
            counts: { all, active, draft, archived, lowStock, outOfStock, ...(canSeeTrash && { trash }) },
            categories,
            brands,
            tags,
        };
    },

    bulkUpdateProducts: async ({ productIds, status, isFeatured, categoryId }: BulkUpdateProductsPayload) => {
        if (categoryId) {
            const category = await prisma.category.findFirst({ where: { id: categoryId, deletedAt: null }, select: { id: true } });

            if (!category) {
                throw new AppError("Category not found", 404);
            }
        }

        const targets = await prisma.product.findMany({
            where: { id: { in: productIds }, deletedAt: null },
            select: { id: true, imageKey: true },
        });

        const blocked = status === ProductStatus.ACTIVE ? targets.filter((product) => !product.imageKey).map((product) => product.id) : [];
        const allowed = targets.map((product) => product.id).filter((id) => !blocked.includes(id));

        const data: Prisma.ProductUpdateManyMutationInput & { categoryId?: string } = {
            ...(status && { status }),
            ...(isFeatured !== undefined && { isFeatured }),
            ...(categoryId && { categoryId }),
        };

        const { count } = allowed.length
            ? await prisma.product.updateMany({ where: { id: { in: allowed } }, data })
            : { count: 0 };

        return { updated: count, skippedWithoutImage: blocked.length, notFound: productIds.length - targets.length };
    },

    bulkMoveToTrash: async (productIds: string[]) => {
        const { count } = await prisma.product.updateMany({
            where: { id: { in: productIds }, deletedAt: null },
            data: { deletedAt: new Date() },
        });

        return { trashed: count };
    },

    duplicateProduct: async (productId: string) => {
        const source = await prisma.product.findFirst({
            where: { id: productId, deletedAt: null },
            select: {
                name: true,
                shortDescription: true,
                description: true,
                price: true,
                discountPrice: true,
                costPrice: true,
                stock: true,
                lowStockThreshold: true,
                manageStock: true,
                stockStatus: true,
                categoryId: true,
                brandId: true,
                metaTitle: true,
                metaDescription: true,
                tags: { select: { id: true } },
            },
        });

        if (!source) {
            throw new AppError("Product not found", 404);
        }

        const { tags, ...fields } = source;
        const name = `${source.name} (copy)`.slice(0, 200);

        return prisma.product.create({
            data: {
                ...fields,
                name,
                slug: await makeSlug(name),
                sku: await makeSku(),
                status: ProductStatus.DRAFT,
                isFeatured: false,
                tags: { connect: tags },
            },
            select: { id: true, name: true, slug: true, sku: true },
        });
    },

    moveToTrash: async (productId: string) => {
        const product = await prisma.product.findFirst({
            where: { id: productId, deletedAt: null },
            select: { id: true },
        });

        if (!product) {
            throw new AppError("Product not found", 404);
        }

        await prisma.product.update({
            where: { id: productId },
            data: { deletedAt: new Date() },
        });
    },

    hardDeleteProduct: async (productId: string) => {
        const product = await prisma.product.findUnique({
            where: { id: productId },
            select: {
                deletedAt: true,
                imageKey: true,
                metaImageKey: true,
                imageGallery: { select: { key: true } },
            },
        });

        if (!product) {
            throw new AppError("Product not found", 404);
        }

        if (!product.deletedAt) {
            throw new AppError("Move the product to trash before deleting it permanently", 400);
        }

        await prisma.product.delete({ where: { id: productId } });

        const fileKeys = [product.imageKey, product.metaImageKey, ...product.imageGallery.map((image) => image.key)];

        for (const key of new Set(fileKeys)) {
            await deleteFile(key);
        }
    },
};
