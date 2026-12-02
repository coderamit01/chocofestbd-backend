import { AppError } from "../../helpers/AppError";
import type { CourierCredentials } from "./courier.settings";

/**
 * Steadfast Courier API. Paths and fields follow Steadfast's own Laravel package
 * (github.com/steadfast-it/SteadFast-Laravel-Package). Steadfast has no sandbox.
 */
const BASE_URL = "https://portal.packzy.com/api/v1";

type SteadfastConfig = CourierCredentials["steadfast"];

type SteadfastResponse = { status?: number; message?: string; errors?: Record<string, string[] | string> };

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
    if (!response.ok || !body || (body.status !== undefined && body.status !== 200)) {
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
};
