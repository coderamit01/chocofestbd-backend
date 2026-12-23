import { prisma } from "../../lib/prisma";
import { Prisma } from "../../generated/prisma/client";
import { Courier, OrderStatus, PaymentMethod, ProductStatus, UserRole } from "../../generated/prisma/enums";
import { readStaffNote, staffNoteWhere } from "../order/order.advance";
import { fetchStoreTraffic } from "../analytics/analytics.google";
import { integrationService } from "../integration/integration.service";
import { EXCLUDED_REVENUE_STATUSES, OVERVIEW_LIST_LIMIT, RETURNS_WINDOW_DAYS, SLOW_MOVER_DAYS, TRAFFIC_CACHE_MS } from "./dashboard.constant";

export type InsightRange = { from: string; to: string; start: Date; end: Date };

const DAY_MS = 24 * 60 * 60 * 1000;

const toNumber = (value: Prisma.Decimal | number | bigint | string | null | undefined) => (value ? Number(value) : 0);

const round = (value: number, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;

const share = (part: number, whole: number) => (whole ? round((part / whole) * 100, 1) : 0);

export const getTasks = async () => {
    const since = new Date(Date.now() - RETURNS_WINDOW_DAYS * DAY_MS);
    const [byStatus, returns] = await Promise.all([
        prisma.order.groupBy({
            by: ["status"],
            where: { status: { in: [OrderStatus.PENDING, OrderStatus.CONFIRMED, OrderStatus.PROCESSING, OrderStatus.PACKED, OrderStatus.SHIPPED] } },
            _count: { _all: true },
        }),
        prisma.order.count({ where: { status: OrderStatus.RETURNED, updatedAt: { gte: since } } }),
    ]);
    const count = (...statuses: OrderStatus[]) =>
        byStatus.filter((row) => statuses.includes(row.status)).reduce((sum, row) => sum + row._count._all, 0);

    return {
        toConfirm: count(OrderStatus.PENDING),
        toPack: count(OrderStatus.CONFIRMED, OrderStatus.PROCESSING),
        forPickup: count(OrderStatus.PACKED),
        inTransit: count(OrderStatus.SHIPPED),
        returns,
    };
};

type CourierRow = { courier: Courier | null; delivered: bigint; returned: bigint; avgHours: Prisma.Decimal | null };
type CodRow = { courier: Courier | null; cod: Prisma.Decimal | null };

export const getDelivery = async (range: InsightRange) => {
    const [rows, codRows, zoneGroups, zones] = await Promise.all([
        prisma.$queryRaw<CourierRow[]>`
            SELECT
                courier,
                SUM(CASE WHEN status = ${OrderStatus.DELIVERED} THEN 1 ELSE 0 END) AS delivered,
                SUM(CASE WHEN status = ${OrderStatus.RETURNED} THEN 1 ELSE 0 END) AS returned,
                AVG(CASE WHEN status = ${OrderStatus.DELIVERED} AND deliveredAt IS NOT NULL
                    THEN TIMESTAMPDIFF(MINUTE, COALESCE(courierSentAt, confirmedAt, createdAt), deliveredAt) / 60 END) AS avgHours
            FROM orders
            WHERE createdAt >= ${range.start} AND createdAt < ${range.end}
                AND status IN (${OrderStatus.DELIVERED}, ${OrderStatus.RETURNED})
            GROUP BY courier
        `,
        prisma.$queryRaw<CodRow[]>`
            SELECT courier, SUM(COALESCE(courierCodAmount, total)) AS cod
            FROM orders
            WHERE status = ${OrderStatus.SHIPPED} AND paymentMethod = ${PaymentMethod.COD}
            GROUP BY courier
        `,
        prisma.order.groupBy({
            by: ["deliveryZoneName"],
            where: { createdAt: { gte: range.start, lt: range.end }, status: OrderStatus.DELIVERED },
            _count: { _all: true },
            _sum: { total: true },
            orderBy: { _count: { deliveryZoneName: "desc" } },
        }),
        prisma.deliveryZone.findMany({ select: { name: true, estimatedDays: true } }),
    ]);

    const codBy = new Map(codRows.map((row) => [row.courier, toNumber(row.cod)]));
    const couriers = [...new Set([...rows.map((row) => row.courier), ...codRows.map((row) => row.courier)])].map((courier) => {
        const row = rows.find((item) => item.courier === courier);
        const delivered = toNumber(row?.delivered);
        const returned = toNumber(row?.returned);
        const avgHours = row?.avgHours === null || row?.avgHours === undefined ? null : round(Number(row.avgHours), 1);
        return {
            courier,
            delivered,
            returned,
            successRate: delivered + returned ? share(delivered, delivered + returned) : null,
            avgHours,
            codDue: round(codBy.get(courier) ?? 0),
        };
    });

    const zoneDays = new Map(zones.map((zone) => [zone.name, zone.estimatedDays]));
    const zoneTotal = zoneGroups.reduce((sum, row) => sum + row._count._all, 0);

    return {
        codWithCouriers: round([...codBy.values()].reduce((sum, value) => sum + value, 0)),
        couriers: couriers.sort((a, b) => b.delivered + b.returned - (a.delivered + a.returned)),
        zones: zoneGroups.slice(0, 3).map((row) => ({
            name: row.deliveryZoneName,
            orders: row._count._all,
            share: share(row._count._all, zoneTotal),
            sales: round(toNumber(row._sum.total)),
            estimatedDays: zoneDays.get(row.deliveryZoneName) ?? null,
        })),
    };
};

type CustomerRow = { phone: string; name: string; orders: bigint; spent: Prisma.Decimal | null };
type ReturningRow = { customers: bigint; repeatCustomers: bigint };

export const getCustomers = async (range: InsightRange) => {
    const [newCustomers, [counts], top] = await Promise.all([
        prisma.user.count({ where: { role: UserRole.CUSTOMER, createdAt: { gte: range.start, lt: range.end } } }),
        prisma.$queryRaw<ReturningRow[]>`
            SELECT COUNT(*) AS customers, SUM(CASE WHEN EXISTS (
                SELECT 1 FROM orders p WHERE p.recipientPhone = c.recipientPhone AND p.createdAt < ${range.start}
            ) THEN 1 ELSE 0 END) AS repeatCustomers
            FROM (
                SELECT DISTINCT recipientPhone FROM orders
                WHERE createdAt >= ${range.start} AND createdAt < ${range.end}
            ) AS c
        `,
        prisma.$queryRaw<CustomerRow[]>`
            SELECT recipientPhone AS phone, MAX(recipientName) AS name, COUNT(*) AS orders, SUM(total) AS spent
            FROM orders
            WHERE createdAt >= ${range.start} AND createdAt < ${range.end} AND status = ${OrderStatus.DELIVERED}
            GROUP BY recipientPhone
            ORDER BY spent DESC
            LIMIT 4
        `,
    ]);

    const customers = toNumber(counts?.customers);
    const returning = toNumber(counts?.repeatCustomers);

    return {
        new: newCustomers,
        returning,
        repeatRate: share(returning, customers),
        top: top.map((row) => ({ phone: row.phone, name: row.name, orders: toNumber(row.orders), spent: round(toNumber(row.spent)) })),
    };
};

export const getSources = async (range: InsightRange) => {
    const orders = await prisma.order.findMany({
        where: { createdAt: { gte: range.start, lt: range.end } },
        select: { statusHistory: { where: staffNoteWhere, select: { note: true }, take: 1 } },
    });

    const counts = new Map<string, number>();
    for (const order of orders) {
        const name = order.statusHistory.length ? (readStaffNote(order.statusHistory).source ?? "Staff") : "Website";
        counts.set(name, (counts.get(name) ?? 0) + 1);
    }

    return [...counts]
        .map(([name, count]) => ({ name, orders: count, share: share(count, orders.length) }))
        .sort((a, b) => b.orders - a.orders)
        .slice(0, OVERVIEW_LIST_LIMIT);
};

const stockedWhere: Prisma.ProductWhereInput = { deletedAt: null, status: { not: ProductStatus.ARCHIVED }, manageStock: true };

type SlowRow = { id: string; name: string; image: string | null; stock: number; value: Prisma.Decimal | null; lastSale: Date | null; createdAt: Date };

export const getInventory = async () => {
    const since = new Date(Date.now() - SLOW_MOVER_DAYS * DAY_MS);
    const [[valueRow], lowCount, outCount, slow] = await Promise.all([
        prisma.$queryRaw<{ value: Prisma.Decimal | null }[]>`
            SELECT SUM(stock * COALESCE(costPrice, price)) AS value
            FROM products
            WHERE deletedAt IS NULL AND status <> ${ProductStatus.ARCHIVED} AND manageStock = true AND stock > 0
        `,
        prisma.product.count({ where: { ...stockedWhere, stock: { gt: 0, lte: prisma.product.fields.lowStockThreshold } } }),
        prisma.product.count({ where: { ...stockedWhere, stock: { lte: 0 } } }),
        prisma.$queryRaw<SlowRow[]>`
            SELECT p.id, p.name, p.image, p.stock, p.stock * COALESCE(p.costPrice, p.price) AS value, p.createdAt,
                (SELECT MAX(o.createdAt) FROM order_items oi JOIN orders o ON o.id = oi.orderId
                    WHERE oi.productId = p.id AND o.status NOT IN (${Prisma.join(EXCLUDED_REVENUE_STATUSES)})) AS lastSale
            FROM products p
            WHERE p.deletedAt IS NULL AND p.status = ${ProductStatus.ACTIVE} AND p.createdAt < ${since}
            HAVING lastSale IS NULL OR lastSale < ${since}
            ORDER BY COALESCE(lastSale, p.createdAt) ASC
            LIMIT ${OVERVIEW_LIST_LIMIT}
        `,
    ]);

    const now = Date.now();

    return {
        stockValue: round(toNumber(valueRow?.value)),
        lowCount,
        outCount,
        slowMovers: slow.map((row) => ({
            id: row.id,
            name: row.name,
            image: row.image,
            stock: row.stock,
            value: round(toNumber(row.value)),
            daysWithoutSale: Math.floor((now - new Date(row.lastSale ?? row.createdAt).getTime()) / DAY_MS),
        })),
    };
};

type Traffic =
    | { connected: false }
    | { connected: true; error: string }
    | { connected: true; sessions: number; previousSessions: number; viewedProduct: number | null; addedToCart: number | null; startedCheckout: number | null };

const trafficCache = new Map<string, { data: Traffic; expiresAt: number }>();

const gaWindow = (range: InsightRange) => ({ start: range.from, end: range.to, days: [] });

const trafficError = (error: unknown): Traffic => ({
    connected: true,
    error: error instanceof Error && error.message ? error.message : "Google Analytics is unavailable",
});

export const getTraffic = async (range: InsightRange, previous: InsightRange): Promise<Traffic> => {
    const credentials = await integrationService.getCredentials().catch(() => null);
    if (!credentials) return trafficError(new Error("Couldn’t read the Google Analytics settings. Reconnect it in Settings › Integrations."));
    if (!credentials.gaPropertyId || !credentials.serviceAccountKey) return { connected: false };

    const key = [credentials.gaPropertyId, range.from, range.to].join("|");
    const cached = trafficCache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.data;

    let data: Traffic;
    try {
        const traffic = await fetchStoreTraffic(credentials.serviceAccountKey, credentials.gaPropertyId, gaWindow(range), gaWindow(previous));
        data = {
            connected: true,
            sessions: traffic.sessions,
            previousSessions: traffic.previousSessions,
            viewedProduct: traffic.events.view_item,
            addedToCart: traffic.events.add_to_cart,
            startedCheckout: traffic.events.begin_checkout,
        };
    } catch (error) {
        return trafficError(error);
    }

    trafficCache.set(key, { data, expiresAt: Date.now() + TRAFFIC_CACHE_MS });
    return data;
};
