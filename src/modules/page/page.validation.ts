import * as z from "zod";
import { sanitizeHtml } from "../../lib/sanitize-html";
import { paginationQuerySchema } from "../../shared/pagination";

const unrecognizedKeysError = {
    error: (issue: z.core.$ZodRawIssue) =>
        issue.code === "unrecognized_keys" ? `Field not allowed: ${issue.keys.join(", ")}` : undefined,
};

export const pageIdParamSchema = z.object({
    pageId: z.string({ error: "Page id is required" }).trim().min(1, { error: "Page id is required" }),
});

export const pageSlugParamSchema = z.object({
    slug: z.string({ error: "Slug is required" }).trim().min(1, { error: "Slug is required" }).max(100),
});

const pageFields = {
    title: z
        .string({ error: "Title is required" })
        .trim()
        .min(2, { error: "Title must be at least 2 characters" })
        .max(150, { error: "Title must be at most 150 characters" }),
    slug: z
        .string({ error: "Slug is required" })
        .trim()
        .toLowerCase()
        .min(1, { error: "Slug is required" })
        .max(100, { error: "Slug must be at most 100 characters" })
        .regex(/^[\p{L}\p{M}\p{N}]+(?:-[\p{L}\p{M}\p{N}]+)*$/u, { error: "Use letters, numbers and single hyphens" }),
    content: z
        .string({ error: "Content must be a string" })
        .max(200000, { error: "Content is too long" })
        .transform(sanitizeHtml),
    metaDescription: z
        .string({ error: "Meta description must be a string" })
        .trim()
        .max(300, { error: "Meta description must be at most 300 characters" }),
    isPublished: z.boolean({ error: "isPublished must be true or false" }),
};

export const createPageSchema = z.strictObject(
    {
        title: pageFields.title,
        slug: pageFields.slug,
        content: pageFields.content.exactOptional(),
        metaDescription: pageFields.metaDescription.exactOptional(),
        isPublished: pageFields.isPublished.exactOptional(),
    },
    unrecognizedKeysError,
);

export const updatePageSchema = z
    .strictObject(
        {
            title: pageFields.title.exactOptional(),
            slug: pageFields.slug.exactOptional(),
            content: pageFields.content.exactOptional(),
            metaDescription: pageFields.metaDescription.exactOptional(),
            isPublished: pageFields.isPublished.exactOptional(),
        },
        unrecognizedKeysError,
    )
    .refine((data) => Object.keys(data).length > 0, { error: "Provide at least one field to update" });

export const getAllPagesQuerySchema = paginationQuerySchema.extend({
    searchTerm: z.string().trim().min(1).optional(),
});

export type CreatePagePayload = z.infer<typeof createPageSchema>;
export type UpdatePagePayload = z.infer<typeof updatePageSchema>;
export type GetAllPagesQuery = z.infer<typeof getAllPagesQuerySchema>;
