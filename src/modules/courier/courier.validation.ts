import * as z from "zod";
import { Courier } from "../../generated/prisma/enums";

const unrecognizedKeys = {
    error: (issue: z.core.$ZodRawIssue) =>
        issue.code === "unrecognized_keys" ? `Field not allowed: ${issue.keys.join(", ")}` : undefined,
};

const text = (label: string, max: number) =>
    z.string({ error: `${label} must be a string` }).trim().max(max, { error: `${label} must be at most ${max} characters` }).default("");

/** An empty secret keeps the saved one */
const secret = (label: string) => text(label, 500);

export const COURIER_ENVIRONMENTS = ["sandbox", "live"] as const;

export const PATHAO_WEIGHT = { min: 0.5, max: 10 } as const;

const weight = z
    .number({ error: "Weight must be a number" })
    .min(PATHAO_WEIGHT.min, { error: `Weight must be at least ${PATHAO_WEIGHT.min} kg` })
    .max(PATHAO_WEIGHT.max, { error: `Weight must be at most ${PATHAO_WEIGHT.max} kg` });

export const COURIER_NOTE_MAX = { STEADFAST: 480, PATHAO: 300 } as const;

const deliveryType = z.union([z.literal(48), z.literal(12)], { error: "Choose normal or on-demand delivery" }).default(48);
const itemType = z.union([z.literal(2), z.literal(1)], { error: "Choose parcel or document" }).default(2);

const courierField = z.enum(Courier, { error: "Courier must be PATHAO or STEADFAST" });

const pathaoFields = {
    enabled: z.boolean().default(false),
    environment: z.enum(COURIER_ENVIRONMENTS).default("sandbox"),
    clientId: text("Client ID", 200),
    username: text("Username", 200),
    storeId: z.number().int().positive().nullable().default(null),
    defaultWeight: weight.default(0.5),
};

const steadfastFields = {
    enabled: z.boolean().default(false),
    apiKey: text("API key", 200),
};

/** What staff send when saving Settings › Couriers */
export const updateCourierSettingsSchema = z.strictObject(
    {
        defaultCourier: courierField.nullable().default(null),
        autoUpdateStatus: z.boolean().default(true),
        pathao: z.strictObject({ ...pathaoFields, clientSecret: secret("Client secret"), password: secret("Password") }, unrecognizedKeys).prefault({}),
        steadfast: z.strictObject({ ...steadfastFields, secretKey: secret("Secret key") }, unrecognizedKeys).prefault({}),
    },
    unrecognizedKeys,
);

const sealed = z.string().default("");

/** What is kept in the database. Secrets are encrypted. */
export const storedCourierSettingsSchema = z.object({
    defaultCourier: courierField.nullable().default(null),
    autoUpdateStatus: z.boolean().default(true),
    pathao: z
        .object({ ...pathaoFields, clientSecret: sealed, password: sealed, webhookSecret: sealed })
        .prefault({}),
    steadfast: z.object({ ...steadfastFields, secretKey: sealed, webhookToken: sealed }).prefault({}),
});

export const courierParamSchema = z.object({ courier: courierField });

export const pathaoLocationSchema = z.object({
    cityId: z.coerce.number().int().positive().optional(),
    zoneId: z.coerce.number().int().positive().optional(),
});

const pathaoParcel = z.strictObject(
    {
        storeId: z.number({ error: "Choose a Pathao store" }).int().positive(),
        cityId: z.number({ error: "Choose the Pathao city" }).int().positive(),
        zoneId: z.number({ error: "Choose the Pathao zone" }).int().positive(),
        areaId: z.number().int().positive().nullable().default(null),
        weight: weight.default(0.5),
        deliveryType,
        itemType,
        quantity: z.number({ error: "Quantity must be a number" }).int().min(1, { error: "Quantity must be at least 1" }).max(1000).optional(),
        description: text("Item description", 200),
    },
    unrecognizedKeys,
);

/** Send one order to a courier */
export const sendToCourierSchema = z.strictObject(
    {
        courier: courierField,
        codAmount: z.number({ error: "COD amount must be a number" }).min(0, { error: "COD amount can’t be negative" }).max(1_000_000),
        note: text("Note", COURIER_NOTE_MAX.STEADFAST),
        pathao: pathaoParcel.optional(),
    },
    unrecognizedKeys,
).refine((data) => data.courier !== Courier.PATHAO || !!data.pathao, { error: "Choose the Pathao store, city and zone", path: ["pathao"] })
    .refine((data) => data.note.length <= COURIER_NOTE_MAX[data.courier], { error: "The rider note is too long for this courier", path: ["note"] });

/** Price estimate before sending to Pathao */
export const pathaoQuoteSchema = z.strictObject(
    {
        storeId: z.number().int().positive(),
        cityId: z.number().int().positive(),
        zoneId: z.number().int().positive(),
        weight: weight.default(0.5),
        deliveryType,
        itemType,
    },
    unrecognizedKeys,
);

/** Send many orders at once: Steadfast uses the order address, Pathao uses the auto-matched area */
export const bulkSendSchema = z.strictObject(
    {
        courier: courierField,
        orderIds: z.array(z.string().min(1)).min(1, { error: "Choose at least one order" }).max(100, { error: "Send at most 100 orders at once" }),
    },
    unrecognizedKeys,
);

export type UpdateCourierSettingsPayload = z.output<typeof updateCourierSettingsSchema>;
export type StoredCourierSettings = z.output<typeof storedCourierSettingsSchema>;
export type SendToCourierPayload = z.output<typeof sendToCourierSchema>;
export type PathaoQuotePayload = z.output<typeof pathaoQuoteSchema>;
export type BulkSendPayload = z.output<typeof bulkSendSchema>;
