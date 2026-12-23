import * as z from "zod";
import { OrderStatus, PaymentMethod, PaymentStatus } from "../../generated/prisma/enums";
import { paginationQuerySchema } from "../../shared/pagination";
import { searchTermQuery } from "../../shared/filters";
import { findThana } from "../location/location.service";
import { addressFields } from "../address/address.validation";

const unrecognizedKeysError = {
    error: (issue: z.core.$ZodRawIssue) =>
        issue.code === "unrecognized_keys" ? `Field not allowed: ${issue.keys.join(", ")}` : undefined,
};

const BD_PHONE = /^01[3-9]\d{8}$/;

export const CHECKOUT_PAYMENT_METHODS = [
    PaymentMethod.COD,
    PaymentMethod.BKASH,
    PaymentMethod.NAGAD,
    PaymentMethod.ROCKET,
    PaymentMethod.BANK_TRANSFER,
] as const;

const shippingSchema = z
    .strictObject(
        {
            recipientName: addressFields.recipientName,
            recipientPhone: addressFields.recipientPhone,
            address: addressFields.address,
            district: addressFields.district,
            area: addressFields.area,
            deliveryZoneId: addressFields.deliveryZoneId,
        },
        unrecognizedKeysError,
    )
    .transform((data, ctx) => {
        const area = findThana(data.district, data.area);

        if (!area) {
            ctx.addIssue({ code: "custom", path: ["area"], message: "Select a valid area for this district" });
            return z.NEVER;
        }

        return { ...data, area: area.name };
    });

const checkoutFields = {
    items: z
        .array(
            z.strictObject(
                {
                    productId: z.string({ error: "Product id is required" }).trim().min(1, { error: "Product id is required" }),
                    quantity: z
                        .number({ error: "Quantity must be a number" })
                        .int({ error: "Quantity must be a whole number" })
                        .min(1, { error: "Quantity must be at least 1" })
                        .max(50, { error: "Quantity must be at most 50" }),
                },
                unrecognizedKeysError,
            ),
            { error: "Items must be a list" },
        )
        .min(1, { error: "Add at least one item" })
        .max(50, { error: "At most 50 items are allowed" })
        .exactOptional(),
    addressId: z.string({ error: "Address id must be a string" }).trim().min(1, { error: "Address id is required" }).exactOptional(),
    shipping: shippingSchema.exactOptional(),
    email: z.email({ error: "Enter a valid email address" }).trim().toLowerCase().exactOptional(),
    couponCode: z
        .string({ error: "Coupon code must be a string" })
        .trim()
        .toUpperCase()
        .transform((value) => value || undefined)
        .exactOptional(),
    customerNote: z
        .string({ error: "Note must be a string" })
        .trim()
        .max(500, { error: "Note must be at most 500 characters" })
        .transform((value) => value || undefined)
        .exactOptional(),
    paymentMethod: z
        .enum(CHECKOUT_PAYMENT_METHODS, { error: "Select a valid payment method" })
        .default(PaymentMethod.COD),
    paymentSender: z
        .string({ error: "Sender number must be a string" })
        .trim()
        .min(1, { error: "Sender number is required" })
        .max(30, { error: "Sender number must be at most 30 characters" })
        .exactOptional(),
    paymentTransactionId: z
        .string({ error: "Transaction id must be a string" })
        .trim()
        .toUpperCase()
        .regex(/^[A-Z0-9-]{6,30}$/, { error: "Transaction id must be 6 to 30 letters or numbers" })
        .exactOptional(),
    saveAddress: z.boolean({ error: "saveAddress must be true or false" }).exactOptional(),
};

export const checkoutSchema = z
    .strictObject(checkoutFields, unrecognizedKeysError)
    .refine((data) => !(data.addressId && data.shipping), {
        path: ["addressId"],
        error: "Send either a saved address or a new shipping address, not both",
    })
    .refine((data) => data.addressId || data.shipping, {
        path: ["shipping"],
        error: "Shipping address is required",
    })
    .superRefine((data, ctx) => {
        if (data.paymentMethod === PaymentMethod.COD) {
            if (data.paymentSender !== undefined || data.paymentTransactionId !== undefined) {
                ctx.addIssue({
                    code: "custom",
                    path: ["paymentTransactionId"],
                    message: "Sender and transaction id are only for advance payments",
                });
            }
            return;
        }

        if (!data.paymentSender) {
            ctx.addIssue({ code: "custom", path: ["paymentSender"], message: "Sender number is required" });
        } else if (data.paymentMethod !== PaymentMethod.BANK_TRANSFER && !BD_PHONE.test(data.paymentSender)) {
            ctx.addIssue({
                code: "custom",
                path: ["paymentSender"],
                message: "Sender number must be in the format 01XXXXXXXXX",
            });
        }

        if (!data.paymentTransactionId) {
            ctx.addIssue({ code: "custom", path: ["paymentTransactionId"], message: "Transaction id is required" });
        }
    });

export const checkoutPreviewSchema = z
    .strictObject(
        {
            items: checkoutFields.items,
            addressId: checkoutFields.addressId,
            deliveryZoneId: addressFields.deliveryZoneId.exactOptional(),
            couponCode: checkoutFields.couponCode,
            phone: addressFields.recipientPhone.exactOptional(),
        },
        unrecognizedKeysError,
    )
    .refine((data) => !(data.addressId && data.deliveryZoneId), {
        path: ["addressId"],
        error: "Send either a saved address or a delivery zone, not both",
    });

const noteField = (label: string, max: number) =>
    z
        .string({ error: `${label} must be a string` })
        .trim()
        .max(max, { error: `${label} must be at most ${max} characters` })
        .transform((value) => value || undefined);

const dateQuery = (label: string) =>
    z.iso
        .date({ error: `${label} must be a date like 2026-11-14` })
        .optional();

export const orderIdParamSchema = z.object({
    orderId: z.string({ error: "Order id is required" }).trim().min(1, { error: "Order id is required" }),
});

export const orderSortOptions = ["newest", "oldest", "highest", "lowest"] as const;

const sortQuery = z
    .enum(orderSortOptions, { error: "Sort must be newest, oldest, highest or lowest" })
    .default("newest");

export const getMyOrdersQuerySchema = paginationQuerySchema.extend({
    status: z.enum(OrderStatus, { error: "Invalid order status" }).optional(),
});

const filterText = (label: string) =>
    z
        .string({ error: `${label} must be a string` })
        .trim()
        .min(1, { error: `${label} cannot be empty` })
        .max(100, { error: `${label} must be at most 100 characters` })
        .optional();

const orderFilterFields = {
    paymentStatus: z.enum(PaymentStatus, { error: "Invalid payment status" }).optional(),
    paymentMethod: z.enum(PaymentMethod, { error: "Invalid payment method" }).optional(),
    deliveryZone: filterText("Delivery zone"),
    district: filterText("District"),
    coupon: z.enum(["yes", "no"], { error: "Coupon must be yes or no" }).optional(),
    searchTerm: searchTermQuery,
    from: dateQuery("from"),
    to: dateQuery("to"),
};

const validDateRange = <T extends { from?: string | undefined; to?: string | undefined }>(data: T) =>
    !(data.from && data.to && data.from > data.to);

export const ORDER_GROUPS = ["today", "confirm", "ship", "courier", "unpaid", "lost"] as const;

export const getAllOrdersQuerySchema = paginationQuerySchema
    .extend({
        status: z.enum(OrderStatus, { error: "Invalid order status" }).optional(),
        group: z.enum(ORDER_GROUPS, { error: "Invalid order group" }).optional(),
        ...orderFilterFields,
        sort: sortQuery,
    })
    .refine(validDateRange, {
        path: ["to"],
        error: "to must be on or after from",
    });

export const orderCountsQuerySchema = z.object(orderFilterFields).refine(validDateRange, {
    path: ["to"],
    error: "to must be on or after from",
});

export const PAYMENT_VERIFICATION_STATUSES = ["PENDING", "VERIFIED", "REJECTED"] as const;

export const getPaymentsQuerySchema = paginationQuerySchema.extend({
    verification: z
        .enum(PAYMENT_VERIFICATION_STATUSES, { error: "Verification must be PENDING, VERIFIED or REJECTED" })
        .optional(),
    paymentMethod: z
        .enum(PaymentMethod, { error: "Invalid payment method" })
        .refine((value) => value !== PaymentMethod.COD, { error: "Cash on delivery has no payment to verify" })
        .optional(),
    searchTerm: searchTermQuery,
});

export const invoiceIdsQuerySchema = z.object({
    ids: z
        .string({ error: "Order ids are required" })
        .trim()
        .min(1, { error: "Order ids are required" })
        .transform((value) => [...new Set(value.split(",").map((id) => id.trim()).filter(Boolean))])
        .refine((ids) => ids.length > 0 && ids.length <= 100, { error: "Send between 1 and 100 order ids" }),
});

export const customerLookupQuerySchema = z.object({
    searchTerm: searchTermQuery,
});

export const trackOrderQuerySchema = z.object({
    orderNumber: z
        .string({ error: "Order number is required" })
        .trim()
        .toUpperCase()
        .min(1, { error: "Order number is required" }),
    phone: addressFields.recipientPhone,
});

export const cancelMyOrderSchema = z.strictObject(
    {
        reason: noteField("Reason", 300).exactOptional(),
    },
    unrecognizedKeysError,
);

export const updateOrderStatusSchema = z
    .strictObject(
        {
            status: z.enum(OrderStatus, { error: "Invalid order status" }),
            note: noteField("Note", 300).exactOptional(),
            cancelReason: noteField("Cancel reason", 300).exactOptional(),
            restock: z.boolean({ error: "restock must be true or false" }).default(true),
        },
        unrecognizedKeysError,
    )
    .refine((data) => data.status !== OrderStatus.CANCELLED || data.cancelReason, {
        path: ["cancelReason"],
        error: "Cancel reason is required",
    })
    .refine((data) => data.status === OrderStatus.CANCELLED || !data.cancelReason, {
        path: ["cancelReason"],
        error: "Cancel reason is only for cancelled orders",
    });

export const updatePaymentStatusSchema = z.strictObject(
    {
        paymentStatus: z.enum([PaymentStatus.PAID, PaymentStatus.UNPAID], {
            error: "Payment status must be PAID or UNPAID",
        }),
        note: noteField("Note", 300).exactOptional(),
    },
    unrecognizedKeysError,
);

export const updateAdminNoteSchema = z.strictObject(
    {
        adminNote: z
            .string({ error: "Admin note must be a string" })
            .trim()
            .max(1000, { error: "Admin note must be at most 1000 characters" })
            .transform((value) => value || null),
    },
    unrecognizedKeysError,
);

export const rejectPaymentSchema = z.strictObject(
    {
        reason: noteField("Reason", 300).exactOptional(),
    },
    unrecognizedKeysError,
);

export const recordRefundSchema = z.strictObject(
    {
        amount: z
            .number({ error: "Amount must be a number" })
            .positive({ error: "Amount must be more than 0" })
            .max(10_000_000, { error: "Amount is too large" }),
        reference: noteField("Refund reference", 100).exactOptional(),
    },
    unrecognizedKeysError,
);

export const bulkOrderStatusSchema = z.strictObject(
    {
        orderIds: z
            .array(z.string({ error: "Order id must be a string" }).trim().min(1, { error: "Order id is required" }), {
                error: "Order ids must be a list",
            })
            .min(1, { error: "Select at least one order" })
            .max(100, { error: "At most 100 orders can be updated at once" }),
        status: z.enum(OrderStatus, { error: "Invalid order status" }),
        note: noteField("Note", 300).exactOptional(),
    },
    unrecognizedKeysError,
);

export const adminCreateOrderSchema = z
    .strictObject(
        {
            recipientName: addressFields.recipientName,
            recipientPhone: addressFields.recipientPhone,
            email: checkoutFields.email,
            address: addressFields.address,
            district: addressFields.district,
            area: addressFields.area,
            deliveryZoneId: addressFields.deliveryZoneId,
            items: checkoutFields.items.unwrap(),
            couponCode: checkoutFields.couponCode,
            customerNote: checkoutFields.customerNote,
            staffNote: noteField("Staff note", 1000).exactOptional(),
            source: noteField("Order source", 60).exactOptional(),
            extraDiscount: z
                .number({ error: "Extra discount must be a number" })
                .min(0, { error: "Extra discount cannot be negative" })
                .max(10_000_000, { error: "Extra discount is too large" })
                .default(0),
            paymentMethod: checkoutFields.paymentMethod,
            paymentSender: checkoutFields.paymentSender,
            paymentTransactionId: checkoutFields.paymentTransactionId,
            paidAmount: z
                .number({ error: "Amount paid must be a number" })
                .positive({ error: "Amount paid must be more than 0" })
                .max(10_000_000, { error: "Amount paid is too large" })
                .exactOptional(),
        },
        unrecognizedKeysError,
    )
    .superRefine((data, ctx) => {
        const hasPayment =
            data.paymentSender !== undefined || data.paymentTransactionId !== undefined || data.paidAmount !== undefined;

        if (!hasPayment) return;

        if (data.paymentMethod === PaymentMethod.COD) {
            ctx.addIssue({ code: "custom", path: ["paymentMethod"], message: "Payment details are only for advance payments" });
            return;
        }

        if (!data.paymentTransactionId) {
            ctx.addIssue({ code: "custom", path: ["paymentTransactionId"], message: "Transaction id is required" });
        }

        if (data.paymentSender && data.paymentMethod !== PaymentMethod.BANK_TRANSFER && !BD_PHONE.test(data.paymentSender)) {
            ctx.addIssue({ code: "custom", path: ["paymentSender"], message: "Sender number must be in the format 01XXXXXXXXX" });
        }
    })
    .transform((data, ctx) => {
        const area = findThana(data.district, data.area);

        if (!area) {
            ctx.addIssue({ code: "custom", path: ["area"], message: "Select a valid area for this district" });
            return z.NEVER;
        }

        return { ...data, area: area.name };
    });

export type CheckoutPayload = z.infer<typeof checkoutSchema>;
export type CheckoutPreviewPayload = z.infer<typeof checkoutPreviewSchema>;
export type CheckoutItem = NonNullable<CheckoutPayload["items"]>[number];
export type GetMyOrdersQuery = z.infer<typeof getMyOrdersQuerySchema>;
export type GetAllOrdersQuery = z.infer<typeof getAllOrdersQuerySchema>;
export type TrackOrderQuery = z.infer<typeof trackOrderQuerySchema>;
export type CancelMyOrderPayload = z.infer<typeof cancelMyOrderSchema>;
export type UpdateOrderStatusPayload = z.infer<typeof updateOrderStatusSchema>;
export type UpdatePaymentStatusPayload = z.infer<typeof updatePaymentStatusSchema>;
export type UpdateAdminNotePayload = z.infer<typeof updateAdminNoteSchema>;
export type OrderSortOption = (typeof orderSortOptions)[number];
export type OrderCountsQuery = z.infer<typeof orderCountsQuerySchema>;
export type OrderFilters = OrderCountsQuery & { status?: GetAllOrdersQuery["status"]; group?: GetAllOrdersQuery["group"] };
export type OrderGroup = (typeof ORDER_GROUPS)[number];
export type GetPaymentsQuery = z.infer<typeof getPaymentsQuerySchema>;
export type PaymentVerificationStatus = (typeof PAYMENT_VERIFICATION_STATUSES)[number];
export type RejectPaymentPayload = z.infer<typeof rejectPaymentSchema>;
export type RecordRefundPayload = z.infer<typeof recordRefundSchema>;
export type BulkOrderStatusPayload = z.infer<typeof bulkOrderStatusSchema>;
export type AdminCreateOrderPayload = z.infer<typeof adminCreateOrderSchema>;
