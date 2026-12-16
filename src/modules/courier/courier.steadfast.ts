import { AppError } from "../../helpers/AppError";
import type { CourierCredentials } from "./courier.settings";

/**
 * Steadfast Courier API. Paths and fields follow Steadfast's own Laravel package
 * (github.com/steadfast-it/SteadFast-Laravel-Package). Steadfast has no sandbox.
 */
const BASE_URL = "https://portal.packzy.com/api/v1";

type SteadfastConfig = CourierCredentials["steadfast"];

type SteadfastResponse = { status?: number | string; message?: string; errors?: Record<string, string[] | string> };

const reportsFailure = (status: number | string | undefined) =>
    typeof status === "number" ? status !== 200 : Number(status) >= 400;

const toCount = (value: unknown) => {
    const count = Number(value);
    return value === null || value === undefined || value === "" || !Number.isFinite(count) ? null : count;
};

const toPercent = (value: unknown) => {
    const percent = Number.parseFloat(String(value ?? ""));
    return Number.isFinite(percent) ? percent : null;
};

type FraudCheckResponse = SteadfastResponse & {
    delivery_ratio?: number | string | null;
    success_ratio?: number | string | null;
    delivered_count?: number | string | null;
    total_delivered?: number | string | null;
    cancelled_count?: number | string | null;
    total_cancelled?: number | string | null;
    total_fraud_reports?: unknown[] | number | null;
    fraud_categories?: unknown[] | null;
};

const firstError = (body: SteadfastResponse | null) => {
    const value = body?.errors && Object.values(body.errors)[0];
    return (Array.isArray(value) ? value[0] : value) || body?.message;
};

const request = async <T extends SteadfastResponse>(config: SteadfastConfig, method: "GET" | "POST", path: string, payload?: unknown): Promise<T> => {
    if (!config.apiKey || !config.secretKey) {
        throw new AppError("Steadfast isn’t set up yet. Add the API key and secret key in Settings › Couriers.", 409);
    }

    const response = await fetch(`${BASE_URL}${path}`, {
        method,
        headers: {
            "Api-Key": config.apiKey,
            "Secret-Key": config.secretKey,
            Accept: "application/json",
            "Content-Type": "application/json",
        },
        ...(payload !== undefined && { body: JSON.stringify(payload) }),
    });
    const body = (await response.json().catch(() => null)) as T | null;

    // Steadfast also reports failures inside a 200 response, in its own status field
    if (!response.ok || !body || reportsFailure(body.status)) {
        throw new AppError(`Steadfast: ${firstError(body) ?? response.statusText}`, response.status === 422 ? 400 : 502);
    }

    return body;
};

export const steadfast = {
    balance: async (config: SteadfastConfig) =>
        (await request<SteadfastResponse & { current_balance?: number }>(config, "GET", "/get_balance")).current_balance ?? 0,

    createOrder: async (
        config: SteadfastConfig,
        order: {
            invoice: string;
            recipientName: string;
            recipientPhone: string;
            recipientEmail: string | null;
            recipientAddress: string;
            codAmount: number;
            note: string;
            description: string;
        },
    ) => {
        const body = await request<
            SteadfastResponse & { consignment?: { consignment_id: number | string; tracking_code?: string; status?: string } }
        >(config, "POST", "/create_order", {
            invoice: order.invoice,
            recipient_name: order.recipientName,
            recipient_phone: order.recipientPhone,
            ...(order.recipientEmail && { recipient_email: order.recipientEmail }),
            recipient_address: order.recipientAddress,
            cod_amount: Math.round(order.codAmount),
            note: order.note,
            item_description: order.description,
        });

        if (!body.consignment?.consignment_id) {
            throw new AppError(`Steadfast: ${body.message ?? "No consignment was created"}`, 502);
        }

        return body.consignment;
    },

    status: async (config: SteadfastConfig, consignmentId: string) =>
        (await request<SteadfastResponse & { delivery_status?: string }>(config, "GET", `/status_by_cid/${encodeURIComponent(consignmentId)}`))
            .delivery_status ?? "unknown",

    fraudCheck: async (config: SteadfastConfig, phone: string) => {
        const body = await request<FraudCheckResponse>(config, "GET", `/fraud_check/score/${encodeURIComponent(phone)}`);
        const delivered = toCount(body.delivered_count ?? body.total_delivered);
        const returned = toCount(body.cancelled_count ?? body.total_cancelled);
        const finished = (delivered ?? 0) + (returned ?? 0);
        const reports = body.total_fraud_reports ?? body.fraud_categories;

        return {
            successRate: finished ? Math.round(((delivered ?? 0) / finished) * 100) : delivered === null ? toPercent(body.delivery_ratio ?? body.success_ratio) : null,
            delivered,
            returned,
            reports: Array.isArray(reports) ? reports.length : toCount(reports),
        };
    },

    createReturn: (config: SteadfastConfig, consignmentId: string) =>
        request<SteadfastResponse & { id?: number }>(config, "POST", "/create_return_request", { consignment_id: consignmentId }),
};
