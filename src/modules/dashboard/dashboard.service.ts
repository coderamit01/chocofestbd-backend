import { prisma } from "../../lib/prisma";
import { Prisma } from "../../generated/prisma/client";
import { OrderStatus, ProductStatus, ReviewStatus, UserRole } from "../../generated/prisma/enums";
import { orderService } from "../order/order.service";
import {
    DEFAULT_RANGE_DAYS,
    EXCLUDED_REVENUE_STATUSES,
    OVERVIEW_LIST_LIMIT,
    STORE_UTC_OFFSET_MS,
    type GroupBy,
} from "./dashboard.constant";
import type { DateRangeQuery, SalesChartQuery } from "./dashboard.validation";
import { getCustomers, getDelivery, getInventory, getSources, getTasks, getTraffic } from "./dashboard.insights";

const DAY_MS = 24 * 60 * 60 * 1000;

type ResolvedRange = {
    from: string; // YYYY-MM-DD (store local)
    to: string; // YYYY-MM-DD (store local, inclusive)
    start: Date; // UTC instant, inclusive
    end: Date; // UTC instant, exclusive
};

const todayLocal = () => new Date(Date.now() + STORE_UTC_OFFSET_MS).toISOString().slice(0, 10);

const addDays = (date: string, days: number) =>
    new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

// Local midnight in Dhaka → UTC instant
const localDateToUtc = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) - STORE_UTC_OFFSET_MS);

const resolveRange = (query: DateRangeQuery): ResolvedRange => {
    const to = query.to ?? todayLocal();
    const from = query.from ?? addDays(to, -(DEFAULT_RANGE_DAYS - 1));

    return { from, to, start: localDateToUtc(from), end: localDateToUtc(addDays(to, 1)) };
};

// Same length, right before the current range
const previousRange = (range: ResolvedRange): ResolvedRange => {
    const days = Math.round((range.end.getTime() - range.start.getTime()) / DAY_MS);
    const to = addDays(range.from, -1);
    const from = addDays(to, -(days - 1));

    return { from, to, start: localDateToUtc(from), end: localDateToUtc(addDays(to, 1)) };
};

const toNumber = (value: Prisma.Decimal | number | null | undefined) => (value ? Number(value) : 0);

const round = (value: number, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;

const percentChange = (current: number, previous: number) =>
    previous === 0 ? null : round(((current - previous) / Math.abs(previous)) * 100, 1);

const getPeriodStats = async (range: ResolvedRange) => {
    const createdAt = { gte: range.start, lt: range.end };

    const [byStatus, newCustomers, [profitRow]] = await Promise.all([
        prisma.order.groupBy({
            by: ["status"],
            where: { createdAt },
            _count: { _all: true },
            _sum: { total: true, discountAmount: true },
        }),
        prisma.user.count({ where: { role: UserRole.CUSTOMER, createdAt } }),
        prisma.$queryRaw<{ sales: Prisma.Decimal | null; cost: Prisma.Decimal | null }[]>`
            SELECT SUM(oi.quantity * oi.unitPrice) AS sales, SUM(oi.quantity * p.costPrice) AS cost
            FROM order_items oi
            JOIN orders o ON o.id = oi.orderId
            JOIN products p ON p.id = oi.productId
            WHERE o.createdAt >= ${range.start}
                AND o.createdAt < ${range.end}
                AND o.status = ${OrderStatus.DELIVERED}
                AND p.costPrice IS NOT NULL
        `,
    ]);

    let orders = 0;
    let validOrders = 0;
    let validTotal = 0;
    let revenue = 0;
    let discountGiven = 0;
    let cancelledOrReturned = 0;

    for (const row of byStatus) {
        const count = row._count._all;
        const total = toNumber(row._sum.total);
        orders += count;

        if (EXCLUDED_REVENUE_STATUSES.includes(row.status)) {
            cancelledOrReturned += count;
            continue;
        }

        validOrders += count;
        validTotal += total;
        if (row.status === OrderStatus.DELIVERED) revenue += total;
        discountGiven += toNumber(row._sum.discountAmount);
    }

    const productSales = toNumber(profitRow?.sales);
    const productCost = toNumber(profitRow?.cost);

    return {
        revenue: round(revenue),
        netProfit: round(productSales - productCost),
        productSales: round(productSales),
        productCost: round(productCost),
        orders,
        averageOrderValue: validOrders ? round(validTotal / validOrders) : 0,
        newCustomers,
        discountGiven: round(discountGiven),
        cancelRate: orders ? round((cancelledOrReturned / orders) * 100, 1) : 0,
    };
};

const getSummary = async (query: DateRangeQuery) => {
    const range = resolveRange(query);
    const prevRange = previousRange(range);

    const [current, previous, pendingOrders] = await Promise.all([
        getPeriodStats(range),
        getPeriodStats(prevRange),
        prisma.order.count({ where: { status: OrderStatus.PENDING } }),
    ]);

    const metrics = Object.fromEntries(
        (Object.keys(current) as (keyof typeof current)[]).map((key) => [
            key,
            { value: current[key], previous: previous[key], change: percentChange(current[key], previous[key]) },
        ]),
    ) as Record<keyof typeof current, { value: number; previous: number; change: number | null }>;

    return {
        range: { from: range.from, to: range.to },
        previousRange: { from: prevRange.from, to: prevRange.to },
        ...metrics,
        pendingOrders,
    };
};

type SalesChartRow = { bucket: string; orders: bigint; deliveredOrders: Prisma.Decimal; revenue: Prisma.Decimal };

const LOCAL_CREATED_AT = Prisma.raw(`DATE_ADD(createdAt, INTERVAL ${STORE_UTC_OFFSET_MS / 60_000} MINUTE)`);

const BUCKET_SQL: Record<GroupBy, Prisma.Sql> = {
    hour: Prisma.sql`DATE_FORMAT(${LOCAL_CREATED_AT}, '%Y-%m-%dT%H:00')`,
    day: Prisma.sql`DATE_FORMAT(${LOCAL_CREATED_AT}, '%Y-%m-%d')`,
    week: Prisma.sql`DATE_FORMAT(DATE_SUB(${LOCAL_CREATED_AT}, INTERVAL WEEKDAY(${LOCAL_CREATED_AT}) DAY), '%Y-%m-%d')`,
    month: Prisma.sql`DATE_FORMAT(${LOCAL_CREATED_AT}, '%Y-%m-01')`,
};

const listBuckets = (from: string, to: string, unit: GroupBy) => {
    const buckets: string[] = [];
    const cursor = new Date(`${from}T00:00:00Z`);
    const end = new Date(`${to}T23:00:00Z`);

    if (unit === "week") cursor.setUTCDate(cursor.getUTCDate() - ((cursor.getUTCDay() + 6) % 7));
    if (unit === "month") cursor.setUTCDate(1);

    while (cursor <= end) {
        const iso = cursor.toISOString();
        buckets.push(unit === "hour" ? iso.slice(0, 16) : iso.slice(0, 10));

        if (unit === "hour") cursor.setUTCHours(cursor.getUTCHours() + 1);
        else if (unit === "month") cursor.setUTCMonth(cursor.getUTCMonth() + 1);
        else cursor.setUTCDate(cursor.getUTCDate() + (unit === "week" ? 7 : 1));
    }

    return buckets;
};

const getSalesChart = async (query: SalesChartQuery) => {
    const range = resolveRange(query);
    const unit = query.groupBy;

    const rows = await prisma.$queryRaw<SalesChartRow[]>`
        SELECT
            o.bucket,
            COUNT(*) AS orders,
            SUM(CASE WHEN o.status = ${OrderStatus.DELIVERED} THEN 1 ELSE 0 END) AS deliveredOrders,
            SUM(CASE WHEN o.status = ${OrderStatus.DELIVERED} THEN o.total ELSE 0 END) AS revenue
        FROM (
            SELECT ${BUCKET_SQL[unit]} AS bucket, status, total
            FROM orders
            WHERE createdAt >= ${range.start} AND createdAt < ${range.end}
        ) AS o
        GROUP BY o.bucket
    `;

    const byBucket = new Map(rows.map((row) => [row.bucket, row]));

    return {
        range: { from: range.from, to: range.to },
        groupBy: unit,
        points: listBuckets(range.from, range.to, unit).map((date) => {
            const row = byBucket.get(date);
            const revenue = toNumber(row?.revenue);
            const deliveredOrders = toNumber(row?.deliveredOrders);

            return {
                date,
                orders: Number(row?.orders ?? 0),
                revenue: round(revenue),
                averageOrderValue: deliveredOrders ? round(revenue / deliveredOrders) : 0,
            };
        }),
    };
};

const lowStockWhere: Prisma.ProductWhereInput = {
    deletedAt: null,
    status: { not: ProductStatus.ARCHIVED },
    manageStock: true,
    stock: { lte: prisma.product.fields.lowStockThreshold },
};

const activeCouponWhere = (now: Date): Prisma.CouponWhereInput => ({
    isActive: true,
    deletedAt: null,
    AND: [
        { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
        { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
    ],
});

const getOverview = async (query: DateRangeQuery) => {
    const range = resolveRange(query);
    const createdAt = { gte: range.start, lt: range.end };
    const now = new Date();

    const [
        byStatus,
        byMethod,
        byDistrict,
        itemGroups,
        recentOrders,
        pendingPayments,
        lowStock,
        lowStockCount,
        reviews,
        reviewCount,
        coupons,
    ] = await Promise.all([
        prisma.order.groupBy({ by: ["status"], where: { createdAt }, _count: { _all: true } }),
        prisma.order.groupBy({ by: ["paymentMethod"], where: { createdAt }, _count: { _all: true } }),
        prisma.order.groupBy({
            by: ["district"],
            where: { createdAt },
            _count: { _all: true },
            orderBy: { _count: { district: "desc" } },
        }),
        prisma.orderItem.groupBy({
            by: ["productId"],
            where: { productId: { not: null }, order: { createdAt, status: OrderStatus.DELIVERED } },
            _sum: { lineTotal: true, quantity: true },
        }),
        prisma.order.findMany({
            select: {
                id: true,
                orderNumber: true,
                recipientName: true,
                recipientPhone: true,
                total: true,
                status: true,
                paymentMethod: true,
                paymentStatus: true,
                createdAt: true,
            },
            orderBy: { createdAt: "desc" },
            take: 8,
        }),
        orderService.getPendingPayments(4),
        prisma.product.findMany({
            where: lowStockWhere,
            select: { id: true, name: true, stock: true, lowStockThreshold: true },
            orderBy: { stock: "asc" },
            take: 4,
        }),
        prisma.product.count({ where: lowStockWhere }),
        prisma.productReview.findMany({
            where: { status: ReviewStatus.PENDING },
            select: { id: true, rating: true, comment: true, user: { select: { name: true } } },
            orderBy: { createdAt: "desc" },
            take: 3,
        }),
        prisma.productReview.count({ where: { status: ReviewStatus.PENDING } }),
        prisma.coupon.findMany({
            where: activeCouponWhere(now),
            select: {
                id: true,
                code: true,
                discountType: true,
                discountValue: true,
                usedCount: true,
                usageLimit: true,
            },
            orderBy: { usedCount: "desc" },
            take: 3,
        }),
    ]);

    const [tasks, delivery, customers, sources, inventory] = await Promise.all([
        getTasks(),
        getDelivery(range),
        getCustomers(range),
        getSources(range),
        getInventory(),
    ]);

    const productIds = itemGroups.map((group) => group.productId).filter((id): id is string => !!id);
    const products = await prisma.product.findMany({
        where: { id: { in: productIds } },
        select: { id: true, name: true, image: true, category: { select: { name: true } } },
    });
    const productMap = new Map(products.map((product) => [product.id, product]));

    const sales = itemGroups
        .map((group) => ({
            product: group.productId ? productMap.get(group.productId) : undefined,
            units: group._sum.quantity ?? 0,
            revenue: toNumber(group._sum.lineTotal),
        }))
        .filter((row): row is typeof row & { product: NonNullable<typeof row.product> } => !!row.product);

    const categoryRevenue = new Map<string, number>();
    for (const row of sales) {
        const name = row.product.category.name;
        categoryRevenue.set(name, (categoryRevenue.get(name) ?? 0) + row.revenue);
    }

    const statusCounts = Object.fromEntries(Object.values(OrderStatus).map((status) => [status, 0])) as Record<
        OrderStatus,
        number
    >;
    for (const row of byStatus) statusCounts[row.status] = row._count._all;

    const totalOrders = byMethod.reduce((sum, row) => sum + row._count._all, 0);
    const topDistricts = byDistrict.slice(0, OVERVIEW_LIST_LIMIT);
    const otherDistricts = byDistrict.slice(OVERVIEW_LIST_LIMIT).reduce((sum, row) => sum + row._count._all, 0);

    return {
        range: { from: range.from, to: range.to },
        statusCounts,
        paymentMethods: byMethod
            .map((row) => ({
                method: row.paymentMethod,
                orders: row._count._all,
                share: totalOrders ? round((row._count._all / totalOrders) * 100, 1) : 0,
            }))
            .sort((a, b) => b.orders - a.orders),
        topCategories: topWithOthers(
            [...categoryRevenue].map(([name, revenue]) => ({ name, revenue })).sort((a, b) => b.revenue - a.revenue),
        ),
        districts: [
            ...topDistricts.map((row) => ({ district: row.district, orders: row._count._all })),
            ...(otherDistricts ? [{ district: "Others", orders: otherDistricts }] : []),
        ],
        topProducts: [...sales]
            .sort((a, b) => b.units - a.units || b.revenue - a.revenue)
            .slice(0, OVERVIEW_LIST_LIMIT)
            .map((row) => ({
                id: row.product.id,
                name: row.product.name,
                image: row.product.image,
                units: row.units,
                revenue: round(row.revenue),
            })),
        recentOrders: recentOrders.map((order) => ({ ...order, total: toNumber(order.total) })),
        pendingPayments: { total: pendingPayments.total, items: pendingPayments.payments },
        lowStock: { total: lowStockCount, items: lowStock },
        pendingReviews: {
            total: reviewCount,
            items: reviews.map((review) => ({
                id: review.id,
                rating: review.rating,
                comment: review.comment,
                customerName: review.user.name,
            })),
        },
        activeCoupons: coupons.map((coupon) => ({ ...coupon, discountValue: toNumber(coupon.discountValue) })),
        tasks,
        delivery,
        customers,
        sources,
        inventory,
    };
};

const topWithOthers = (rows: { name: string; revenue: number }[]) => {
    const others = rows.slice(OVERVIEW_LIST_LIMIT).reduce((sum, row) => sum + row.revenue, 0);
    return [
        ...rows.slice(0, OVERVIEW_LIST_LIMIT).map((row) => ({ name: row.name, revenue: round(row.revenue) })),
        ...(others ? [{ name: "Others", revenue: round(others) }] : []),
    ];
};

const getTrafficReport = async (query: DateRangeQuery) => {
    const range = resolveRange(query);
    return getTraffic(range, previousRange(range));
};

export const dashboardService = {
    getSummary,
    getSalesChart,
    getOverview,
    getTraffic: getTrafficReport,
};
