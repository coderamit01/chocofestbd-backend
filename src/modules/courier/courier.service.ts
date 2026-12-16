import { timingSafeEqual } from "node:crypto";
import { Courier, OrderStatus, PaymentStatus } from "../../generated/prisma/enums";
import type { Prisma } from "../../generated/prisma/client";
import { AppError } from "../../helpers/AppError";
import { prisma } from "../../lib/prisma";
import { amountDue, staffNoteWhere } from "../order/order.advance";
import { applyCourierOrderStatus } from "../order/order.service";
import { PATHAO_DELIVERY_TYPE, PATHAO_ITEM_TYPE, pathao, type PathaoArea, type PathaoCity, type PathaoZone } from "./courier.pathao";
import { courierCredentials, loadCourierSettings, saveCourierSettings, toCourierSettingsView } from "./courier.settings";
import { steadfast } from "./courier.steadfast";
import { COURIER_NOTE_MAX } from "./courier.validation";
import type { BulkSendPayload, PathaoQuotePayload, SendToCourierPayload, UpdateCourierSettingsPayload } from "./courier.validation";

const COURIER_NAMES: Record<Courier, string> = { PATHAO: "Pathao", STEADFAST: "Steadfast" };

const RETURN_REQUESTED_NOTE = "Return requested on Steadfast";

/** Orders can go to a courier once confirmed, and before they ship */
const SENDABLE_STATUSES: OrderStatus[] = [OrderStatus.CONFIRMED, OrderStatus.PROCESSING, OrderStatus.PACKED];

const courierOrderSelect = {
    id: true,
    orderNumber: true,
    status: true,
    recipientName: true,
    recipientPhone: true,
    recipientEmail: true,
    address: true,
    district: true,
    area: true,
    total: true,
    paymentStatus: true,
    customerNote: true,
    courier: true,
    courierConsignmentId: true,
    items: { select: { productName: true, quantity: true } },
} satisfies Prisma.OrderSelect;

type CourierOrder = Prisma.OrderGetPayload<{ select: typeof courierOrderSelect }>;

/** What the admin order page shows about the parcel */
export const courierInfoSelect = {
    courier: true,
    courierConsignmentId: true,
    courierTrackingCode: true,
    courierStatus: true,
    courierCodAmount: true,
    courierFee: true,
    courierSentAt: true,
    courierUpdatedAt: true,
    courierEvents: {
        select: { id: true, courier: true, status: true, message: true, createdAt: true },
        orderBy: { createdAt: "desc" },
        take: 30,
    },
} satisfies Prisma.OrderSelect;

const findOrder = async (orderId: string) => {
    const order = await prisma.order.findUnique({ where: { id: orderId }, select: courierOrderSelect });
    if (!order) throw new AppError("Order not found", 404);
    return order;
};

const parcelDescription = (order: CourierOrder) =>
    order.items
        .map((item) => `${item.quantity} × ${item.productName}`)
        .join(", ")
        .slice(0, 200);

const fullAddress = (order: CourierOrder) => [order.address, order.area, order.district].filter(Boolean).join(", ");

const STEADFAST_ADDRESS_MAX = 250;

const steadfastAddress = (order: CourierOrder) => {
    const tail = [order.area, order.district].filter(Boolean).join(", ");
    const room = STEADFAST_ADDRESS_MAX - (tail ? tail.length + 2 : 0);
    const street = order.address.length > room ? order.address.slice(0, Math.max(0, room)).trimEnd() : order.address;
    return [street, tail].filter(Boolean).join(", ").slice(0, STEADFAST_ADDRESS_MAX);
};

const itemCount = (order: CourierOrder) => order.items.reduce((sum, item) => sum + item.quantity, 0);

const loadCodAmount = async (orderId: string) => {
    const order = await prisma.order.findUniqueOrThrow({
        where: { id: orderId },
        select: { total: true, paymentStatus: true, statusHistory: { where: staffNoteWhere, select: { note: true } } },
    });

    return amountDue(order).toNumber();
};

// ---------- Courier status → order status ----------

const slug = (value: string) =>
    value
        .trim()
        .toLowerCase()
        .replace(/^order\./, "")
        .replace(/[\s_]+/g, "-");

const PATHAO_TARGETS: Record<string, OrderStatus> = {
    picked: OrderStatus.SHIPPED,
    "at-the-sorting-hub": OrderStatus.SHIPPED,
    "in-transit": OrderStatus.SHIPPED,
    "received-at-last-mile-hub": OrderStatus.SHIPPED,
    "assigned-for-delivery": OrderStatus.SHIPPED,
    delivered: OrderStatus.DELIVERED,
    return: OrderStatus.RETURNED,
    returned: OrderStatus.RETURNED,
    "paid-return": OrderStatus.RETURNED,
};

const STEADFAST_TARGETS: Record<string, OrderStatus> = {
    // "pending" = accepted by Steadfast and on its way; "in_review" = not yet accepted
    pending: OrderStatus.SHIPPED,
    hold: OrderStatus.SHIPPED,
    delivered: OrderStatus.DELIVERED,
    cancelled: OrderStatus.RETURNED,
};

const courierTarget = (courier: Courier, status: string) => (courier === Courier.PATHAO ? PATHAO_TARGETS : STEADFAST_TARGETS)[slug(status)];

/** "order.at-the-sorting-hub" / "partial_delivered" → "At the sorting hub" / "Partial delivered" */
export const courierStatusLabel = (status: string) => {
    const text = slug(status).replace(/-/g, " ");
    return text.charAt(0).toUpperCase() + text.slice(1);
};

/**
 * Logs what the courier reported and, when automatic updates are on, moves the order along.
 * A courier "cancelled" or "returned" only returns an order that already left the shop.
 */
const recordCourierUpdate = async (
    order: { id: string; status: OrderStatus },
    courier: Courier,
    status: string,
    details: { message?: string | null; fee?: number | null; payload?: unknown } = {},
) => {
    const label = courierStatusLabel(status);
    const last = await prisma.courierEvent.findFirst({
        where: { orderId: order.id },
        orderBy: { createdAt: "desc" },
        select: { status: true, message: true },
    });
    const repeated = last?.status === label && (last.message ?? null) === (details.message ?? null);

    await prisma.$transaction([
        ...(repeated
            ? []
            : [
                  prisma.courierEvent.create({
                      data: {
                          orderId: order.id,
                          courier,
                          status: label,
                          message: details.message ?? null,
                          ...(details.payload !== undefined && { payload: details.payload as Prisma.InputJsonValue }),
                      },
                  }),
              ]),
        prisma.order.update({
            where: { id: order.id },
            data: {
                courierStatus: label,
                courierUpdatedAt: new Date(),
                ...(details.fee !== null && details.fee !== undefined && Number.isFinite(details.fee) && { courierFee: details.fee }),
            },
        }),
    ]);

    const settings = await loadCourierSettings();
    const target = courierTarget(courier, status);
    if (!settings.autoUpdateStatus || !target) return;

    const leftShop = order.status === OrderStatus.SHIPPED || order.status === OrderStatus.DELIVERED;
    if (target === OrderStatus.RETURNED && !leftShop && slug(status) === "cancelled") return;

    try {
        await applyCourierOrderStatus(order.id, target, `${COURIER_NAMES[courier]}: ${label}`);
    } catch (error) {
        console.error(`Couldn’t apply ${COURIER_NAMES[courier]} status "${label}" to order ${order.id}`, error);
    }
};

// ---------- Pathao area matching ----------

/** Bangladesh place names have several spellings; compare on one of them */
const PLACE_ALIASES: Record<string, string> = {
    chattogram: "chittagong",
    cumilla: "comilla",
    barishal: "barisal",
    jashore: "jessore",
    bogura: "bogra",
    chapainawabganj: "chapainababganj",
    jhalokathi: "jhalokati",
    netrokona: "netrakona",
    moulvibazar: "maulvibazar",
    coxsbazar: "coxsbazar",
};

const normalizePlace = (value: string) => {
    const plain = value
        .toLowerCase()
        .replace(/\b(city|sadar|district|thana|upazila|zila|metro|corporation)\b/g, "")
        .replace(/[^a-z]/g, "");
    return PLACE_ALIASES[plain] ?? plain;
};

const bestMatch = <T>(items: T[], name: (item: T) => string, ...wanted: string[]) => {
    const targets = wanted.map(normalizePlace).filter(Boolean);
    const scored = items.map((item) => {
        const candidate = normalizePlace(name(item));
        const score = Math.max(
            0,
            ...targets.map((target) =>
                candidate === target ? 3 : candidate.startsWith(target) || target.startsWith(candidate) ? 2 : candidate.includes(target) || target.includes(candidate) ? 1 : 0,
            ),
        );
        return { item, score };
    });
    const best = scored.sort((a, b) => b.score - a.score)[0];
    return best && best.score > 0 ? best.item : null;
};

type PathaoMatch = {
    storeId: number | null;
    city: PathaoCity | null;
    zone: PathaoZone | null;
    area: PathaoArea | null;
};

const matchPathao = async (config: Awaited<ReturnType<typeof courierCredentials>>["pathao"], order: Pick<CourierOrder, "district" | "area" | "address">): Promise<PathaoMatch> => {
    const [stores, cities] = await Promise.all([pathao.stores(config), pathao.cities(config)]);
    const storeId = config.storeId ?? stores.find((store) => store.is_default_store)?.store_id ?? stores[0]?.store_id ?? null;

    const city = bestMatch(cities, (item) => item.city_name, order.district);
    if (!city) return { storeId, city: null, zone: null, area: null };

    const zones = await pathao.zones(config, city.city_id);
    const zone = bestMatch(zones, (item) => item.zone_name, order.area, order.district);
    if (!zone) return { storeId, city, zone: null, area: null };

    const areas = await pathao.areas(config, zone.zone_id);
    const area = bestMatch(areas, (item) => item.area_name, order.area, ...order.address.split(/[,\-/]/));
    return { storeId, city, zone, area };
};

// ---------- Booking ----------

const ensureSendable = (order: CourierOrder) => {
    if (order.courier) {
        throw new AppError(`This order was already sent to ${COURIER_NAMES[order.courier]}`, 409);
    }
    if (!SENDABLE_STATUSES.includes(order.status)) {
        throw new AppError("Only confirmed orders that haven’t shipped can be sent to a courier", 400);
    }
};

const book = async (order: CourierOrder, payload: SendToCourierPayload, userId: string | null) => {
    ensureSendable(order);
    const credentials = await courierCredentials();
    const courierName = COURIER_NAMES[payload.courier];

    if (payload.courier === Courier.PATHAO ? !credentials.pathao.enabled : !credentials.steadfast.enabled) {
        throw new AppError(`${courierName} is turned off. Turn it on in Settings › Couriers.`, 409);
    }

    const note = payload.courier === Courier.STEADFAST ? payload.note.replace(/[{};<>$]/g, " ") : payload.note;
    let booked: { consignmentId: string; trackingCode: string | null; status: string; fee: number | null };

    if (payload.courier === Courier.PATHAO) {
        const parcel = payload.pathao!;
        const result = await pathao.createOrder(credentials.pathao, {
            storeId: parcel.storeId,
            merchantOrderId: order.orderNumber,
            recipientName: order.recipientName,
            recipientPhone: order.recipientPhone,
            recipientAddress: fullAddress(order),
            cityId: parcel.cityId,
            zoneId: parcel.zoneId,
            areaId: parcel.areaId,
            weight: parcel.weight,
            quantity: parcel.quantity ?? itemCount(order),
            deliveryType: parcel.deliveryType,
            itemType: parcel.itemType,
            amountToCollect: payload.codAmount,
            description: parcel.description || parcelDescription(order),
            instruction: note,
        });
        booked = {
            consignmentId: String(result.consignment_id),
            trackingCode: null,
            status: result.order_status ?? "Pending",
            fee: result.delivery_fee ?? null,
        };
    } else {
        const result = await steadfast.createOrder(credentials.steadfast, {
            invoice: order.orderNumber,
            recipientName: order.recipientName,
            recipientPhone: order.recipientPhone,
            recipientEmail: order.recipientEmail,
            recipientAddress: steadfastAddress(order),
            codAmount: payload.codAmount,
            note,
            description: parcelDescription(order),
        });
        booked = {
            consignmentId: String(result.consignment_id),
            trackingCode: result.tracking_code ?? null,
            status: result.status ?? "in_review",
            fee: null,
        };
    }

    const label = courierStatusLabel(booked.status);
    const now = new Date();

    await prisma.$transaction([
        prisma.order.update({
            where: { id: order.id },
            data: {
                courier: payload.courier,
                courierConsignmentId: booked.consignmentId,
                courierTrackingCode: booked.trackingCode,
                courierStatus: label,
                courierCodAmount: payload.codAmount,
                courierFee: booked.fee,
                courierSentAt: now,
                courierUpdatedAt: now,
            },
        }),
        prisma.courierEvent.create({
            data: { orderId: order.id, courier: payload.courier, status: label, message: `Sent to ${courierName} · ${booked.consignmentId}` },
        }),
        prisma.orderStatusHistory.create({
            data: { orderId: order.id, status: order.status, note: `Sent to ${courierName} (${booked.consignmentId})`, changedById: userId },
        }),
    ]);

    return { consignmentId: booked.consignmentId, trackingCode: booked.trackingCode };
};

const getCourierInfo = async (orderId: string) => {
    const order = await prisma.order.findUnique({ where: { id: orderId }, select: courierInfoSelect });
    if (!order) throw new AppError("Order not found", 404);
    return order;
};

// ---------- Webhooks ----------

const sameSecret = (given: string | undefined, expected: string) => {
    if (!given || !expected) return false;
    const a = Buffer.from(given);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
};

type PathaoWebhook = {
    event?: string;
    consignment_id?: string | number;
    merchant_order_id?: string;
    order_status?: string;
    delivery_fee?: number | string;
    reason?: string;
};

type SteadfastWebhook = {
    notification_type?: string;
    consignment_id?: string | number;
    invoice?: string;
    status?: string;
    delivery_charge?: number | string;
    tracking_message?: string;
};

const findByConsignment = (courier: Courier, consignmentId: string | number | undefined, orderNumber?: string) => {
    const or: Prisma.OrderWhereInput[] = [];
    if (consignmentId !== undefined && consignmentId !== null && consignmentId !== "") {
        or.push({ courier, courierConsignmentId: String(consignmentId) });
    }
    if (orderNumber) or.push({ courier, orderNumber });
    return or.length ? prisma.order.findFirst({ where: { OR: or }, select: { id: true, status: true } }) : null;
};

const toNumber = (value: unknown) => (value === undefined || value === null || value === "" ? null : Number(value));

export const courierService = {
    getSettings: async () => toCourierSettingsView(await loadCourierSettings()),

    updateSettings: async (payload: UpdateCourierSettingsPayload, userId: string) =>
        toCourierSettingsView(await saveCourierSettings(payload, userId)),

    /** Checks the saved credentials with a real call */
    test: async (courier: Courier) => {
        const { pathao: pathaoConfig, steadfast: steadfastConfig } = await courierCredentials();

        if (courier === Courier.PATHAO) {
            const stores = await pathao.test(pathaoConfig);
            return {
                message: `Connected to Pathao (${pathaoConfig.environment}). ${stores.length} store${stores.length === 1 ? "" : "s"} found.`,
                stores,
            };
        }

        const balance = await steadfast.balance(steadfastConfig);
        return { message: "Connected to Steadfast.", balance };
    },

    steadfastBalance: async () => ({ balance: await steadfast.balance((await courierCredentials()).steadfast) }),

    pathaoStores: async () => pathao.stores((await courierCredentials()).pathao),
    pathaoCities: async () => pathao.cities((await courierCredentials()).pathao),
    pathaoZones: async (cityId: number) => pathao.zones((await courierCredentials()).pathao, cityId),
    pathaoAreas: async (zoneId: number) => pathao.areas((await courierCredentials()).pathao, zoneId),

    pathaoQuote: async (payload: PathaoQuotePayload) => {
        const price = await pathao.price((await courierCredentials()).pathao, payload);
        return { price: price.final_price ?? price.price ?? null, discount: price.discount ?? 0, codPercentage: price.cod_percentage ?? null };
    },

    /** Everything the "Send to courier" dialog starts with */
    sendOptions: async (orderId: string) => {
        const order = await findOrder(orderId);
        const settings = await courierCredentials();
        const codAmount = await loadCodAmount(orderId);

        let pathaoMatch: (PathaoMatch & { error?: string }) | null = null;
        if (settings.pathao.enabled) {
            try {
                pathaoMatch = await matchPathao(settings.pathao, order);
            } catch (error) {
                pathaoMatch = { storeId: null, city: null, zone: null, area: null, error: error instanceof Error ? error.message : "Couldn’t reach Pathao" };
            }
        }

        return {
            defaultCourier: settings.defaultCourier,
            enabled: { PATHAO: settings.pathao.enabled, STEADFAST: settings.steadfast.enabled },
            codAmount,
            quantity: itemCount(order),
            description: parcelDescription(order),
            pathao: pathaoMatch && { ...pathaoMatch, weight: settings.pathao.defaultWeight, environment: settings.pathao.environment },
        };
    },

    send: async (orderId: string, payload: SendToCourierPayload, userId: string) => {
        const order = await findOrder(orderId);
        await book(order, payload, userId);
        return getCourierInfo(orderId);
    },

    /** Sends each order with its own address; Pathao uses the auto-matched area and the default store and weight */
    sendBulk: async ({ courier, orderIds }: BulkSendPayload, userId: string) => {
        const credentials = await courierCredentials();
        const results: { orderId: string; orderNumber: string | null; ok: boolean; message: string }[] = [];

        for (const orderId of [...new Set(orderIds)]) {
            let orderNumber: string | null = null;
            try {
                const order = await findOrder(orderId);
                orderNumber = order.orderNumber;
                ensureSendable(order);

                let pathaoParcel: SendToCourierPayload["pathao"];
                if (courier === Courier.PATHAO) {
                    const match = await matchPathao(credentials.pathao, order);
                    if (!match.storeId) throw new AppError("No Pathao store found", 400);
                    if (!match.city || !match.zone) throw new AppError("Couldn’t match the address to a Pathao city and zone. Send it from the order page.", 400);
                    pathaoParcel = { storeId: match.storeId, cityId: match.city.city_id, zoneId: match.zone.zone_id, areaId: match.area?.area_id ?? null, weight: credentials.pathao.defaultWeight, deliveryType: PATHAO_DELIVERY_TYPE, itemType: PATHAO_ITEM_TYPE, description: "" };
                }

                const codAmount = await loadCodAmount(orderId);
                const { consignmentId } = await book(order, { courier, codAmount, note: (order.customerNote ?? "").slice(0, COURIER_NOTE_MAX[courier]), pathao: pathaoParcel }, userId);
                results.push({ orderId, orderNumber, ok: true, message: consignmentId });
            } catch (error) {
                results.push({ orderId, orderNumber, ok: false, message: error instanceof Error ? error.message : "Couldn’t send" });
            }
        }

        return { sent: results.filter((result) => result.ok).length, failed: results.filter((result) => !result.ok).length, results };
    },

    fraudCheck: async (orderId: string) => {
        const order = await findOrder(orderId);
        return steadfast.fraudCheck((await courierCredentials()).steadfast, order.recipientPhone);
    },

    phoneFraudCheck: async (phone: string) => steadfast.fraudCheck((await courierCredentials()).steadfast, phone),

    requestReturn: async (orderId: string, userId: string) => {
        const order = await findOrder(orderId);
        if (order.courier !== Courier.STEADFAST || !order.courierConsignmentId) {
            throw new AppError("Only parcels booked on Steadfast can be returned from here", 400);
        }
        if (order.status === OrderStatus.DELIVERED || order.status === OrderStatus.RETURNED) {
            throw new AppError("This parcel has already been delivered or returned", 409);
        }

        const requested = await prisma.orderStatusHistory.findFirst({
            where: { orderId, note: { startsWith: RETURN_REQUESTED_NOTE } },
            select: { id: true },
        });
        if (requested) throw new AppError("A return was already requested for this parcel", 409);

        await steadfast.createReturn((await courierCredentials()).steadfast, order.courierConsignmentId);
        await prisma.orderStatusHistory.create({
            data: { orderId, status: order.status, note: `${RETURN_REQUESTED_NOTE} (${order.courierConsignmentId})`, changedById: userId },
        });

        return getCourierInfo(orderId);
    },

    /** Asks the courier for the latest status now */
    refresh: async (orderId: string) => {
        const order = await prisma.order.findUnique({
            where: { id: orderId },
            select: { id: true, status: true, courier: true, courierConsignmentId: true },
        });
        if (!order) throw new AppError("Order not found", 404);
        if (!order.courier || !order.courierConsignmentId) throw new AppError("This order hasn’t been sent to a courier", 400);

        const credentials = await courierCredentials();
        if (order.courier === Courier.PATHAO) {
            const info = await pathao.orderInfo(credentials.pathao, order.courierConsignmentId);
            await recordCourierUpdate(order, order.courier, info.order_status_slug ?? info.order_status ?? "unknown");
        } else {
            const status = await steadfast.status(credentials.steadfast, order.courierConsignmentId);
            await recordCourierUpdate(order, order.courier, status);
        }

        return getCourierInfo(orderId);
    },

    getCourierInfo,

    /** Returns false when the request isn’t from Pathao */
    handlePathaoWebhook: async (signature: string | undefined, body: PathaoWebhook) => {
        const { pathao: config } = await courierCredentials();
        if (!sameSecret(signature, config.webhookSecret)) return false;
        if (!body.event || body.event === "webhook_integration") return true;

        const order = await findByConsignment(Courier.PATHAO, body.consignment_id, body.merchant_order_id);
        if (!order) return true;

        await recordCourierUpdate(order, Courier.PATHAO, body.event, {
            message: body.reason ?? null,
            fee: toNumber(body.delivery_fee),
            payload: body,
        });
        return true;
    },

    /** Returns false when the request isn’t from Steadfast */
    handleSteadfastWebhook: async (authorization: string | undefined, body: SteadfastWebhook) => {
        const { steadfast: config } = await courierCredentials();
        const token = authorization?.replace(/^Bearer\s+/i, "");
        if (!sameSecret(token, config.webhookToken)) return false;

        const order = await findByConsignment(Courier.STEADFAST, body.consignment_id, body.invoice);
        if (!order) return true;

        if (body.notification_type === "tracking_update" || !body.status) {
            const current = await prisma.order.findUnique({ where: { id: order.id }, select: { courierStatus: true } });
            await recordCourierUpdate(order, Courier.STEADFAST, current?.courierStatus ?? "in_review", {
                message: body.tracking_message ?? null,
                payload: body,
            });
            return true;
        }

        await recordCourierUpdate(order, Courier.STEADFAST, body.status, {
            message: body.tracking_message ?? null,
            fee: toNumber(body.delivery_charge),
            payload: body,
        });
        return true;
    },
};
