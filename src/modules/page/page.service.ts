import { prisma } from "../../lib/prisma";
import { AppError } from "../../helpers/AppError";
import { deleteFile, getFileUrl, uploadFile } from "../../lib/storage";
import type { Prisma } from "../../generated/prisma/client";
import { getPagination, paginationMeta } from "../../shared/pagination";
import type { CreatePagePayload, GetAllPagesQuery, UpdatePagePayload } from "./page.validation";

const pageListSelect = {
    id: true,
    title: true,
    slug: true,
    metaDescription: true,
    thumbnail: true,
    isPublished: true,
    createdAt: true,
    updatedAt: true,
} satisfies Prisma.PageSelect;

const pageSelect = { ...pageListSelect, content: true } satisfies Prisma.PageSelect;

const findPage = async (pageId: string) => {
    const page = await prisma.page.findUnique({ where: { id: pageId }, select: { id: true, slug: true, thumbnailKey: true } });

    if (!page) {
        throw new AppError("Page not found", 404);
    }

    return page;
};

const RESERVED_SLUGS = new Set([
    "account",
    "admin",
    "api",
    "auth",
    "brand",
    "cart",
    "category",
    "checkout",
    "contact",
    "faq",
    "images",
    "login",
    "offers",
    "pages",
    "product",
    "robots",
    "shop",
    "signup",
    "sitemap",
    "track-order",
    "uploads",
    "wishlist",
]);

const ensureSlugFree = async (slug: string, exceptId?: string) => {
    if (RESERVED_SLUGS.has(slug)) {
        throw new AppError("This address is already used by the store. Choose another slug", 409);
    }

    const taken = await prisma.page.findFirst({
        where: { slug, ...(exceptId && { id: { not: exceptId } }) },
        select: { id: true },
    });

    if (taken) {
        throw new AppError("Another page already uses this slug", 409);
    }
};

export const pageService = {
    createPage: async (payload: CreatePagePayload) => {
        await ensureSlugFree(payload.slug);

        return prisma.page.create({ data: payload, select: pageSelect });
    },

    getAllPages: async (query: GetAllPagesQuery) => {
        const { searchTerm } = query;

        const where: Prisma.PageWhereInput = searchTerm
            ? {
                  OR: [
                      { title: { contains: searchTerm, mode: "insensitive" } },
                      { slug: { contains: searchTerm, mode: "insensitive" } },
                  ],
              }
            : {};

        const [pages, total] = await prisma.$transaction([
            prisma.page.findMany({
                where,
                select: pageListSelect,
                orderBy: { createdAt: "asc" },
                ...getPagination(query),
            }),
            prisma.page.count({ where }),
        ]);

        return { pages, meta: paginationMeta(query, total) };
    },

    getPageById: async (pageId: string) => {
        const page = await prisma.page.findUnique({ where: { id: pageId }, select: pageSelect });

        if (!page) {
            throw new AppError("Page not found", 404);
        }

        return page;
    },

    updatePage: async (pageId: string, payload: UpdatePagePayload) => {
        const page = await findPage(pageId);

        if (payload.slug !== undefined && payload.slug !== page.slug) {
            await ensureSlugFree(payload.slug, pageId);
        }

        return prisma.page.update({ where: { id: pageId }, data: payload, select: pageSelect });
    },

    deletePage: async (pageId: string) => {
        const page = await findPage(pageId);

        await prisma.page.delete({ where: { id: pageId } });
        await deleteFile(page.thumbnailKey);
    },

    setThumbnail: async (pageId: string, file: Express.Multer.File | undefined) => {
        if (!file) {
            throw new AppError("Choose an image to upload", 400);
        }

        const page = await findPage(pageId);
        const { key } = await uploadFile(file, "pages");

        let updated;
        try {
            updated = await prisma.page.update({
                where: { id: pageId },
                data: { thumbnail: getFileUrl(key), thumbnailKey: key },
                select: pageSelect,
            });
        } catch (error) {
            await deleteFile(key);
            throw error;
        }

        await deleteFile(page.thumbnailKey);
        return updated;
    },

    removeThumbnail: async (pageId: string) => {
        const page = await findPage(pageId);

        const updated = await prisma.page.update({
            where: { id: pageId },
            data: { thumbnail: null, thumbnailKey: null },
            select: pageSelect,
        });

        await deleteFile(page.thumbnailKey);
        return updated;
    },

    getPublishedPages: async () =>
        prisma.page.findMany({
            where: { isPublished: true },
            select: { title: true, slug: true, thumbnail: true, updatedAt: true },
            orderBy: { createdAt: "asc" },
        }),

    getPublicPage: async (slug: string) => {
        const page = await prisma.page.findFirst({
            where: { slug, isPublished: true },
            select: { title: true, slug: true, content: true, metaDescription: true, thumbnail: true, updatedAt: true },
        });

        if (!page) {
            throw new AppError("Page not found", 404);
        }

        return page;
    },
};
