import * as z from "zod";

export const ANALYTICS_RANGES = [7, 28, 90] as const;

export const analyticsQuerySchema = z.object({
    range: z.coerce
        .number({ error: "Range must be a number" })
        .pipe(z.union(ANALYTICS_RANGES.map((value) => z.literal(value)), { error: "Range must be 7, 28 or 90 days" }))
        .default(28),
    refresh: z
        .enum(["true", "false", "1", "0"], { error: "Refresh must be true or false" })
        .transform((value) => value === "true" || value === "1")
        .default(false),
});

export const analyticsSourceSchema = z.object({
    source: z.enum(["web", "search", "meta"], { error: "Source must be web, search or meta" }),
});

export type AnalyticsRange = (typeof ANALYTICS_RANGES)[number];
export type AnalyticsSource = z.output<typeof analyticsSourceSchema>["source"];
