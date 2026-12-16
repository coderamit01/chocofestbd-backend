import { AppError } from "../../helpers/AppError";
import type { CourierCredentials } from "./courier.settings";

/**
 * Pathao Courier Merchant API ("Aladdin").
 * Paths and fields follow Pathao's own WooCommerce plugin (github.com/pathao-eng/courier-woocommerce-plugin).
 */
const BASE_URLS = {
    sandbox: "https://courier-api-sandbox.pathao.com",
    live: "https://api-hermes.pathao.com",
} as const;

const API = "/aladdin/api/v1";

/** Normal delivery; 12 is on-demand */
export const PATHAO_DELIVERY_TYPE = 48;
/** 2 = parcel; 1 = document */
export const PATHAO_ITEM_TYPE = 2;

type PathaoConfig = CourierCredentials["pathao"];

type Envelope<T> = { message?: string; code?: number; data?: T; errors?: Record<string, string[] | string> };
type List<T> = { data?: T[] };

export type PathaoCity = { city_id: number; city_name: string };
export type PathaoZone = { zone_id: number; zone_name: string };
export type PathaoArea = { area_id: number; area_name: string; home_delivery_available?: boolean };
export type PathaoStore = { store_id: number; store_name: string; store_address?: string; is_active?: number | boolean; is_default_store?: number | boolean };

const tokens = new Map<string, { token: string; expiresAt: number }>();
const lists = new Map<string, { value: unknown; expiresAt: number }>();
const LIST_CACHE_MS = 12 * 60 * 60 * 1000;

const baseUrl = (config: PathaoConfig) => BASE_URLS[config.environment];

const firstError = (body: Envelope<unknown> | null) => {
    const value = body?.errors && Object.values(body.errors)[0];
    return (Array.isArray(value) ? value[0] : value) || body?.message;
};

const ensureConfigured = (config: PathaoConfig) => {
    if (!config.clientId || !config.clientSecret) {
        throw new AppError("Pathao isn’t set up yet. Add the client ID and secret in Settings › Couriers.", 409);
    }
};

/**
 * Signs in and caches the token until shortly before it expires.
 * With a username and password it uses the password grant; otherwise the client-credentials login
 * Pathao's own plugin uses.
 */
const accessToken = async (config: PathaoConfig, force = false) => {
    ensureConfigured(config);
    const cacheKey = `${config.environment}|${config.clientId}|${config.username}`;
    const cached = tokens.get(cacheKey);
    if (!force && cached && cached.expiresAt > Date.now() + 60_000) return cached.token;

    const withPassword = !!config.username && !!config.password;
    const response = await fetch(`${baseUrl(config)}${API}/${withPassword ? "issue-token" : "external/login"}`, {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify(
            withPassword
                ? {
                      client_id: config.clientId,
                      client_secret: config.clientSecret,
                      grant_type: "password",
                      username: config.username,
                      password: config.password,
                  }
                : { client_id: config.clientId, client_secret: config.clientSecret },
        ),
    });
    const body = (await response.json().catch(() => null)) as (Envelope<unknown> & { access_token?: string; expires_in?: number }) | null;

    if (!response.ok || !body?.access_token) {
        tokens.delete(cacheKey);
        throw new AppError(`Pathao sign-in failed: ${firstError(body) ?? response.statusText}`, 502);
    }

    tokens.set(cacheKey, { token: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000 });
    return body.access_token;
};

const request = async <T>(config: PathaoConfig, method: "GET" | "POST", path: string, payload?: unknown, retried = false): Promise<T> => {
    const token = await accessToken(config, retried);
    const response = await fetch(`${baseUrl(config)}${API}${path}`, {
        method,
        headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        ...(payload !== undefined && { body: JSON.stringify(payload) }),
    });

    // An expired or revoked token: sign in again once
    if (response.status === 401 && !retried) return request<T>(config, method, path, payload, true);

    const body = (await response.json().catch(() => null)) as Envelope<T> | null;

    if (!response.ok || !body) {
        throw new AppError(`Pathao: ${firstError(body) ?? response.statusText}`, response.status === 422 ? 400 : 502);
    }

    return body.data as T;
};

/** City, zone, area and store lists rarely change, so they are cached for 12 hours */
const cachedList = async <T>(config: PathaoConfig, path: string): Promise<T[]> => {
    const key = `${config.environment}|${config.clientId}|${path}`;
    const hit = lists.get(key);
    if (hit && hit.expiresAt > Date.now()) return hit.value as T[];

    const data = await request<List<T> | T[]>(config, "GET", path);
    const value = Array.isArray(data) ? data : (data?.data ?? []);
    lists.set(key, { value, expiresAt: Date.now() + LIST_CACHE_MS });
    return value;
};

export const pathao = {
    /** Signs in again and lists stores: used by "Test connection" */
    test: async (config: PathaoConfig) => {
        tokens.clear();
        lists.clear();
        return pathao.stores(config);
    },

    stores: (config: PathaoConfig) => cachedList<PathaoStore>(config, "/stores"),
    cities: (config: PathaoConfig) => cachedList<PathaoCity>(config, "/countries/1/city-list"),
    zones: (config: PathaoConfig, cityId: number) => cachedList<PathaoZone>(config, `/cities/${cityId}/zone-list`),
    areas: (config: PathaoConfig, zoneId: number) => cachedList<PathaoArea>(config, `/zones/${zoneId}/area-list`),

    createOrder: (
        config: PathaoConfig,
        order: {
            storeId: number;
            merchantOrderId: string;
            recipientName: string;
            recipientPhone: string;
            recipientAddress: string;
            cityId: number;
            zoneId: number;
            areaId: number | null;
            weight: number;
            quantity: number;
            deliveryType: number;
            itemType: number;
            amountToCollect: number;
            description: string;
            instruction: string;
        },
    ) =>
        request<{ consignment_id: string; merchant_order_id?: string; order_status?: string; delivery_fee?: number }>(config, "POST", "/orders", {
            store_id: order.storeId,
            merchant_order_id: order.merchantOrderId,
            recipient_name: order.recipientName,
            recipient_phone: order.recipientPhone,
            recipient_address: order.recipientAddress,
            recipient_city: order.cityId,
            recipient_zone: order.zoneId,
            ...(order.areaId && { recipient_area: order.areaId }),
            delivery_type: order.deliveryType,
            item_type: order.itemType,
            special_instruction: order.instruction,
            item_quantity: order.quantity,
            item_weight: order.weight,
            amount_to_collect: Math.round(order.amountToCollect),
            item_description: order.description,
        }),

    price: (config: PathaoConfig, quote: { storeId: number; cityId: number; zoneId: number; weight: number; deliveryType: number; itemType: number }) =>
        request<{ price?: number; discount?: number; final_price?: number; cod_percentage?: number }>(config, "POST", "/merchant/price-plan", {
            store_id: quote.storeId,
            item_type: quote.itemType,
            delivery_type: quote.deliveryType,
            item_weight: quote.weight,
            recipient_city: quote.cityId,
            recipient_zone: quote.zoneId,
        }),

    orderInfo: (config: PathaoConfig, consignmentId: string) =>
        request<{ consignment_id: string; order_status?: string; order_status_slug?: string; updated_at?: string }>(
            config,
            "GET",
            `/orders/${encodeURIComponent(consignmentId)}/info`,
        ),
};

/** Pathao's webhook handshake answer: every webhook response must carry this header and status 202 */
export const PATHAO_WEBHOOK_RESPONSE_HEADER = {
    name: "X-Pathao-Merchant-Webhook-Integration-Secret",
    value: "f3992ecc-59da-4cbe-a049-a13da2018d51",
} as const;
