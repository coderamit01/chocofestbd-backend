import * as z from "zod";

export const REFRESH_MINUTES = [15, 30, 60] as const;

const pattern = (label: string, max: number, regex: RegExp, message: string) =>
    z
        .string({ error: `${label} must be a string` })
        .trim()
        .max(max, { error: `${label} must be at most ${max} characters` })
        .refine((value) => value === "" || regex.test(value), { error: message })
        .default("");

const fields = {
    gaMeasurementId: pattern("Measurement ID", 20, /^G-[A-Z0-9]{6,12}$/, "Measurement ID must look like G-XXXXXXXXXX"),
    gaPropertyId: pattern("Property ID", 20, /^\d{6,15}$/, "Property ID must be a number like 123456789"),
    gscSite: pattern(
        "Site property",
        200,
        /^(sc-domain:[a-z0-9.-]+\.[a-z]{2,}|https?:\/\/[^\s]+\/)$/i,
        "Use sc-domain:example.com or a URL prefix ending in /",
    ),
    gscVerification: z
        .string({ error: "Verification code must be a string" })
        .trim()
        .max(300, { error: "Verification code must be at most 300 characters" })
        // Accepts the bare code, google-site-verification=…, or the whole <meta> tag, and keeps only the code
        .transform((value) => value.match(/content=["']([^"']+)["']/)?.[1] ?? value.replace(/^google-site-verification[=:]\s*/i, ""))
        .refine((value) => value === "" || /^[\w-]{10,100}$/.test(value), { error: "Paste the verification code from Search Console" })
        .default(""),
    metaPixelId: pattern("Pixel ID", 20, /^\d{15,16}$/, "Pixel ID must be 15 or 16 digits"),
    metaAdAccountId: pattern("Ad account ID", 30, /^act_\d{5,20}$/, "Ad account ID must look like act_1234567890"),
    conversionsApi: z.boolean({ error: "Conversions API must be true or false" }).default(false),
    refreshMinutes: z
        .union(REFRESH_MINUTES.map((value) => z.literal(value)), { error: "Refresh must be 15, 30 or 60 minutes" })
        .default(30),
};

/** Body for saving. An empty token keeps the saved one. */
export const updateIntegrationsSchema = z.strictObject(
    {
        ...fields,
        metaAccessToken: z
            .string({ error: "Access token must be a string" })
            .trim()
            .max(1000, { error: "Access token must be at most 1000 characters" })
            .refine((value) => value === "" || /^[A-Za-z0-9_-]{20,}$/.test(value), {
                error: "Paste the full system user access token",
            })
            .default(""),
    },
    {
        error: (issue) =>
            issue.code === "unrecognized_keys" ? `Field not allowed: ${issue.keys.join(", ")}` : undefined,
    },
);

const sealed = z.string().default("");

/** What is kept in the database. Secrets are encrypted. */
export const storedIntegrationsSchema = z.object({
    ...fields,
    metaAccessToken: sealed,
    metaAccessTokenHint: z.string().default(""),
    serviceAccount: z
        .object({ email: z.string(), fileName: z.string(), key: z.string() })
        .nullable()
        .default(null),
});

export const serviceAccountKeySchema = z.object(
    {
        type: z.literal("service_account", { error: "This is not a service account key file" }),
        client_email: z.email({ error: "The key file has no service account email" }),
        private_key: z.string().includes("PRIVATE KEY", { error: "The key file has no private key" }),
    },
    { error: "This is not a service account key file" },
);

export type UpdateIntegrationsPayload = z.output<typeof updateIntegrationsSchema>;
export type StoredIntegrations = z.output<typeof storedIntegrationsSchema>;
