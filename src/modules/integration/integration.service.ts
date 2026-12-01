import type { Prisma } from "../../generated/prisma/client";
import { AppError } from "../../helpers/AppError";
import { prisma } from "../../lib/prisma";
import { decryptSecret, encryptSecret } from "../../lib/secret-box";
import {
    serviceAccountKeySchema,
    storedIntegrationsSchema,
    type StoredIntegrations,
    type UpdateIntegrationsPayload,
} from "./integration.validation";

// Kept in the settings table, but outside the setting groups so the generic settings endpoints never return it
const SETTING_KEY = "integrations";

const asObject = (value: unknown): Record<string, unknown> =>
    value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/**
 * The GA4 ID, Pixel ID and Search Console code used to be set under Settings › SEO.
 * Until a field has been saved here, it takes the old SEO value, so moving them loses nothing.
 */
const withLegacySeo = async (stored: Record<string, unknown>) => {
    const legacy = [
        ["gaMeasurementId", "googleAnalyticsId"],
        ["metaPixelId", "facebookPixelId"],
        ["gscVerification", "searchConsoleCode"],
    ].filter(([key]) => !(key! in stored));

    if (!legacy.length) return stored;

    const seo = asObject((await prisma.setting.findUnique({ where: { key: "seo" }, select: { value: true } }))?.value);
    const fields = storedIntegrationsSchema.shape;
    const merged = { ...stored };

    for (const [key, seoKey] of legacy) {
        const field = fields[key as keyof typeof fields];
        const parsed = field.safeParse(seo[seoKey!]);
        if (parsed.success && parsed.data) merged[key!] = parsed.data;
    }

    return merged;
};

const load = async (): Promise<StoredIntegrations> => {
    const row = await prisma.setting.findUnique({ where: { key: SETTING_KEY }, select: { value: true } });
    const parsed = storedIntegrationsSchema.safeParse(await withLegacySeo(asObject(row?.value)));

    if (!parsed.success) {
        console.error("Stored integrations are invalid. Using defaults.", parsed.error.issues);
    }

    return parsed.success ? parsed.data : storedIntegrationsSchema.parse({});
};

const save = async (value: StoredIntegrations, userId: string) => {
    const json = value as unknown as Prisma.InputJsonValue;

    await prisma.setting.upsert({
        where: { key: SETTING_KEY },
        create: { key: SETTING_KEY, value: json, updatedById: userId },
        update: { value: json, updatedById: userId },
    });
};

/** Safe for the browser: secrets are replaced by whether they are saved. */
const toView = ({ metaAccessToken, metaAccessTokenHint, serviceAccount, ...rest }: StoredIntegrations) => ({
    ...rest,
    metaAccessToken: { saved: !!metaAccessToken, endsWith: metaAccessToken ? metaAccessTokenHint : null },
    serviceAccount: serviceAccount ? { email: serviceAccount.email, fileName: serviceAccount.fileName } : null,
});

export const integrationService = {
    getIntegrations: async () => toView(await load()),

    updateIntegrations: async ({ metaAccessToken, ...payload }: UpdateIntegrationsPayload, userId: string) => {
        const current = await load();
        const next: StoredIntegrations = {
            ...current,
            ...payload,
            ...(metaAccessToken && {
                metaAccessToken: encryptSecret(metaAccessToken),
                metaAccessTokenHint: metaAccessToken.slice(-4),
            }),
        };

        await save(next, userId);

        return toView(next);
    },

    uploadServiceAccount: async (file: Express.Multer.File | undefined, userId: string) => {
        if (!file) {
            throw new AppError("Choose the JSON key file to upload", 400);
        }

        let json: unknown;

        try {
            json = JSON.parse(file.buffer.toString("utf8"));
        } catch {
            throw new AppError("The key file is not valid JSON", 400);
        }

        const parsed = serviceAccountKeySchema.safeParse(json);

        if (!parsed.success) {
            throw new AppError(parsed.error.issues[0]?.message ?? "This is not a service account key file", 400);
        }

        const current = await load();
        const next: StoredIntegrations = {
            ...current,
            serviceAccount: {
                email: parsed.data.client_email,
                fileName: file.originalname.slice(0, 200),
                key: encryptSecret(JSON.stringify(json)),
            },
        };

        await save(next, userId);

        return toView(next);
    },

    /** Decrypted credentials, for server-side use only. Never send these to the browser. */
    getCredentials: async () => {
        const { metaAccessToken, serviceAccount, ...rest } = await load();

        return {
            ...rest,
            metaAccessToken: metaAccessToken ? decryptSecret(metaAccessToken) : "",
            serviceAccountKey: serviceAccount ? (JSON.parse(decryptSecret(serviceAccount.key)) as Record<string, unknown>) : null,
        };
    },
};
