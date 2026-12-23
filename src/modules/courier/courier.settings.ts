import { randomBytes } from "node:crypto";
import { envVars } from "../../config/env";
import type { Prisma } from "../../generated/prisma/client";
import { prisma } from "../../lib/prisma";
import { decryptSecret, encryptSecret } from "../../lib/secret-box";
import { storedCourierSettingsSchema, type StoredCourierSettings, type UpdateCourierSettingsPayload } from "./courier.validation";

// Kept in the settings table, but outside the setting groups so the generic settings endpoints never return it
const SETTING_KEY = "couriers";

const newWebhookSecret = () => randomBytes(24).toString("base64url");

const backendUrl = () => envVars.BETTER_AUTH_URL.replace(/\/$/, "");

export const courierWebhookUrl = (courier: "pathao" | "steadfast") => `${backendUrl()}/api/v1/couriers/webhooks/${courier}`;

const persist = async (value: StoredCourierSettings, userId: string | null) => {
    const json = value as unknown as Prisma.InputJsonValue;
    await prisma.setting.upsert({
        where: { key: SETTING_KEY },
        create: { key: SETTING_KEY, value: json, updatedById: userId },
        update: { value: json, updatedById: userId },
    });
};

/** Stored settings, with a webhook secret and token created the first time they are needed. */
export const loadCourierSettings = async (): Promise<StoredCourierSettings> => {
    const row = await prisma.setting.findUnique({ where: { key: SETTING_KEY }, select: { value: true } });
    const parsed = storedCourierSettingsSchema.safeParse(row?.value ?? {});

    if (!parsed.success) {
        console.error("Stored courier settings are invalid. Using defaults.", parsed.error.issues);
    }

    const settings = parsed.success ? parsed.data : storedCourierSettingsSchema.parse({});

    if (!settings.pathao.webhookSecret || !settings.steadfast.webhookToken) {
        settings.pathao.webhookSecret ||= encryptSecret(newWebhookSecret());
        settings.steadfast.webhookToken ||= encryptSecret(newWebhookSecret());
        await persist(settings, null);
    }

    return settings;
};

const reveal = (sealed: string) => {
    if (!sealed) return "";
    try {
        return decryptSecret(sealed);
    } catch {
        return "";
    }
};

const readable = (sealed: string) => !!reveal(sealed);

/** Decrypted credentials, for server-side calls only. Never send these to the browser. */
export const courierCredentials = async () => {
    const settings = await loadCourierSettings();
    return {
        ...settings,
        pathao: {
            ...settings.pathao,
            clientSecret: reveal(settings.pathao.clientSecret),
            password: reveal(settings.pathao.password),
            webhookSecret: reveal(settings.pathao.webhookSecret),
        },
        steadfast: {
            ...settings.steadfast,
            secretKey: reveal(settings.steadfast.secretKey),
            webhookToken: reveal(settings.steadfast.webhookToken),
        },
    };
};

export type CourierCredentials = Awaited<ReturnType<typeof courierCredentials>>;

/**
 * Safe for the browser. Account secrets are replaced by whether they are saved.
 * The webhook secret and token are shown, because staff paste them into the courier dashboards.
 */
export const toCourierSettingsView = (settings: StoredCourierSettings) => {
    const { clientSecret, password, webhookSecret, ...pathao } = settings.pathao;
    const { secretKey, webhookToken, ...steadfast } = settings.steadfast;

    return {
        defaultCourier: settings.defaultCourier,
        autoUpdateStatus: settings.autoUpdateStatus,
        pathao: {
            ...pathao,
            clientSecretSaved: readable(clientSecret),
            passwordSaved: readable(password),
            webhookUrl: courierWebhookUrl("pathao"),
            webhookSecret: reveal(webhookSecret),
        },
        steadfast: {
            ...steadfast,
            secretKeySaved: readable(secretKey),
            webhookUrl: courierWebhookUrl("steadfast"),
            webhookToken: reveal(webhookToken),
        },
    };
};

export const saveCourierSettings = async (payload: UpdateCourierSettingsPayload, userId: string) => {
    const current = await loadCourierSettings();
    const { clientSecret, password, ...pathao } = payload.pathao;
    const { secretKey, ...steadfast } = payload.steadfast;

    const next: StoredCourierSettings = {
        defaultCourier: payload.defaultCourier,
        autoUpdateStatus: payload.autoUpdateStatus,
        pathao: {
            ...current.pathao,
            ...pathao,
            webhookSecret: readable(current.pathao.webhookSecret) ? current.pathao.webhookSecret : encryptSecret(newWebhookSecret()),
            ...(clientSecret && { clientSecret: encryptSecret(clientSecret) }),
            ...(password && { password: encryptSecret(password) }),
        },
        steadfast: {
            ...current.steadfast,
            ...steadfast,
            webhookToken: readable(current.steadfast.webhookToken) ? current.steadfast.webhookToken : encryptSecret(newWebhookSecret()),
            ...(secretKey && { secretKey: encryptSecret(secretKey) }),
        },
    };

    await persist(next, userId);
    return next;
};
