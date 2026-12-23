import { AppError } from "../../helpers/AppError";
import { getGoogleAccessToken } from "../../lib/google-auth";
import { alignDaily, dateWindows, type DateWindow } from "./analytics.dates";
import type { AnalyticsRange } from "./analytics.validation";

const SCOPES = ["https://www.googleapis.com/auth/analytics.readonly", "https://www.googleapis.com/auth/webmasters.readonly"];

// Search Console data is about 2 days behind
export const SEARCH_CONSOLE_LAG_DAYS = 2;

type GoogleKey = Record<string, unknown>;

const googleRequest = async <T>(key: GoogleKey, url: string, body: unknown): Promise<T> => {
    const token = await getGoogleAccessToken(key, SCOPES);
    const response = await fetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
    const json = (await response.json().catch(() => null)) as (T & { error?: { message?: string } }) | null;

    if (!response.ok || !json) {
        throw new AppError(`Google: ${json?.error?.message ?? response.statusText}`, 502);
    }

    return json;
};

// ---------- Google Analytics 4 ----------

type GaRow = { dimensionValues?: { value: string }[]; metricValues?: { value: string }[] };
type GaReport = { rows?: GaRow[] };

const dim = (row: GaRow, index = 0) => row.dimensionValues?.[index]?.value ?? "";
const metric = (row: GaRow, index = 0) => Number(row.metricValues?.[index]?.value ?? 0);
const gaDate = (value: string) => `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;

const range = (window: DateWindow, name: string) => ({ startDate: window.start, endDate: window.end, name });

/** Splits rows of a two-range report by the trailing dateRange dimension. */
const byRange = (rows: GaRow[] = [], dimensions: number) => ({
    current: rows.filter((row) => dim(row, dimensions) === "current"),
    previous: rows.filter((row) => dim(row, dimensions) === "previous"),
});

const NOT_SET = new Set(["(not set)", "(other)", ""]);

export const fetchWebAnalytics = async (key: GoogleKey, propertyId: string, days: AnalyticsRange) => {
    const { current, previous } = dateWindows(days);
    const both = [range(current, "current"), range(previous, "previous")];
    const base = `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}`;

    const [batch, pageBatch] = await Promise.all([
        googleRequest<{ reports?: GaReport[] }>(key, `${base}:batchRunReports`, {
            requests: [
                { dateRanges: both, dimensions: [{ name: "date" }], metrics: [{ name: "activeUsers" }] },
                {
                    dateRanges: both,
                    metrics: ["activeUsers", "sessions", "engagementRate", "sessionKeyEventRate"].map((name) => ({ name })),
                },
                {
                    dateRanges: [both[0]],
                    dimensions: [{ name: "sessionDefaultChannelGroup" }],
                    metrics: [{ name: "sessions" }],
                    orderBys: [{ metric: { metricName: "sessions" }, desc: true }],
                },
                {
                    dateRanges: [both[0]],
                    dimensions: [{ name: "deviceCategory" }],
                    metrics: [{ name: "activeUsers" }],
                    orderBys: [{ metric: { metricName: "activeUsers" }, desc: true }],
                },
                {
                    dateRanges: [both[0]],
                    dimensions: [{ name: "city" }],
                    metrics: [{ name: "activeUsers" }],
                    orderBys: [{ metric: { metricName: "activeUsers" }, desc: true }],
                    limit: 8,
                },
            ],
        }),
        googleRequest<{ reports?: GaReport[] }>(key, `${base}:batchRunReports`, {
            requests: [
                {
                    dateRanges: [both[0]],
                    dimensions: [{ name: "pagePath" }, { name: "pageTitle" }],
                    metrics: ["screenPageViews", "activeUsers", "userEngagementDuration", "bounceRate"].map((name) => ({ name })),
                    orderBys: [{ metric: { metricName: "screenPageViews" }, desc: true }],
                    limit: 6,
                },
            ],
        }),
    ]);
    const [daily, totals, channels, devices, cities] = batch.reports ?? [];
    const [pages] = pageBatch.reports ?? [];

    const [live, liveByMinute, livePages] = await Promise.all([
        googleRequest<GaReport>(key, `${base}:runRealtimeReport`, { metrics: [{ name: "activeUsers" }] }),
        googleRequest<GaReport>(key, `${base}:runRealtimeReport`, {
            dimensions: [{ name: "minutesAgo" }],
            metrics: [{ name: "activeUsers" }],
        }),
        googleRequest<GaReport>(key, `${base}:runRealtimeReport`, {
            dimensions: [{ name: "unifiedScreenName" }],
            metrics: [{ name: "activeUsers" }],
            orderBys: [{ metric: { metricName: "activeUsers" }, desc: true }],
            limit: 4,
        }),
    ]);

    const dailyRows = byRange(daily?.rows, 1);
    const toMap = (rows: GaRow[]) => new Map(rows.map((row) => [gaDate(dim(row)), metric(row)]));
    const totalRows = byRange(totals?.rows, 0);
    const total = (rows: GaRow[], index: number) => (rows[0] ? metric(rows[0], index) : 0);
    const kpi = (name: string, index: number) => ({
        key: name,
        value: total(totalRows.current, index),
        previous: total(totalRows.previous, index),
    });

    const perMinute = new Map((liveByMinute.rows ?? []).map((row) => [Number(dim(row)), metric(row)]));
    const channelRows = (channels?.rows ?? []).map((row) => ({ name: dim(row), value: metric(row) }));
    const otherChannels = channelRows.slice(4).reduce((sum, row) => sum + row.value, 0);

    return {
        kpis: [kpi("users", 0), kpi("sessions", 1), kpi("engagementRate", 2), kpi("conversionRate", 3)],
        daily: current.days.map((date, index) => ({
            date,
            value: alignDaily(current, toMap(dailyRows.current))[index]!,
            previous: alignDaily(previous, toMap(dailyRows.previous))[index]!,
        })),
        realtime: {
            active: total(live.rows ?? [], 0),
            // Oldest minute first, so the bars read left to right
            minutes: Array.from({ length: 30 }, (_, index) => perMinute.get(29 - index) ?? 0),
            pages: (livePages.rows ?? []).map((row) => ({ title: dim(row), users: metric(row) })),
        },
        sources: [...channelRows.slice(0, 4), ...(otherChannels ? [{ name: "Other", value: otherChannels }] : [])],
        devices: (devices?.rows ?? []).map((row) => ({ name: dim(row), value: metric(row) })),
        cities: (cities?.rows ?? [])
            .map((row) => ({ name: dim(row), value: metric(row) }))
            .filter((row) => !NOT_SET.has(row.name))
            .slice(0, 5),
        pages: (pages?.rows ?? []).slice(0, 5).map((row) => {
            const users = metric(row, 1);
            return {
                path: dim(row, 0),
                title: dim(row, 1),
                views: metric(row, 0),
                users,
                avgTimeSeconds: users ? metric(row, 2) / users : 0,
                bounceRate: metric(row, 3),
            };
        }),
    };
};

// ---------- Google Search Console ----------

type GscRow = { keys?: string[]; clicks: number; impressions: number; ctr: number; position: number };

export const fetchSearchAnalytics = async (key: GoogleKey, siteUrl: string, days: AnalyticsRange) => {
    const { current, previous } = dateWindows(days, SEARCH_CONSOLE_LAG_DAYS);
    const url = `https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`;
    const query = (window: DateWindow, extra: object = {}) =>
        googleRequest<{ rows?: GscRow[] }>(key, url, { startDate: window.start, endDate: window.end, dataState: "final", ...extra });

    const [dailyCurrent, dailyPrevious, totalCurrent, totalPrevious, queries, pages] = await Promise.all([
        query(current, { dimensions: ["date"] }),
        query(previous, { dimensions: ["date"] }),
        query(current),
        query(previous),
        query(current, { dimensions: ["query"], rowLimit: 5 }),
        query(current, { dimensions: ["page"], rowLimit: 5 }),
    ]);

    const clicksByDay = (rows: GscRow[] = []) => new Map(rows.map((row) => [row.keys?.[0] ?? "", row.clicks]));
    const now = totalCurrent.rows?.[0];
    const before = totalPrevious.rows?.[0];
    const kpi = (name: string, field: keyof Omit<GscRow, "keys">) => ({ key: name, value: now?.[field] ?? 0, previous: before?.[field] ?? 0 });
    const site = siteUrl.startsWith("sc-domain:") ? null : siteUrl.replace(/\/$/, "");

    return {
        dataUntil: current.end,
        kpis: [kpi("clicks", "clicks"), kpi("impressions", "impressions"), kpi("ctr", "ctr"), kpi("position", "position")],
        daily: current.days.map((date, index) => ({
            date,
            value: alignDaily(current, clicksByDay(dailyCurrent.rows))[index]!,
            previous: alignDaily(previous, clicksByDay(dailyPrevious.rows))[index]!,
        })),
        queries: (queries.rows ?? []).map(({ keys, clicks, impressions, ctr, position }) => ({
            query: keys?.[0] ?? "",
            clicks,
            impressions,
            ctr,
            position,
        })),
        pages: (pages.rows ?? []).map(({ keys, clicks, impressions, position }) => {
            const page = keys?.[0] ?? "";
            const path = site && page.startsWith(site) ? page.slice(site.length) || "/" : page.replace(/^https?:\/\/[^/]+/, "") || "/";
            return { path, clicks, impressions, position };
        }),
    };
};

export const FUNNEL_EVENTS = ["view_item", "add_to_cart", "begin_checkout"] as const;

export const fetchStoreTraffic = async (key: GoogleKey, propertyId: string, current: DateWindow, previous: DateWindow) => {
    const base = `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}`;
    const both = [range(current, "current"), range(previous, "previous")];

    const { reports } = await googleRequest<{ reports?: GaReport[] }>(key, `${base}:batchRunReports`, {
        requests: [
            { dateRanges: both, metrics: [{ name: "sessions" }] },
            {
                dateRanges: [range(current, "current")],
                dimensions: [{ name: "eventName" }],
                metrics: [{ name: "sessions" }],
                dimensionFilter: { filter: { fieldName: "eventName", inListFilter: { values: [...FUNNEL_EVENTS] } } },
            },
        ],
    });

    const [totals, events] = reports ?? [];
    const sessions = byRange(totals?.rows, 0);
    const eventSessions = new Map((events?.rows ?? []).map((row) => [dim(row), metric(row)]));

    return {
        sessions: sessions.current[0] ? metric(sessions.current[0]) : 0,
        previousSessions: sessions.previous[0] ? metric(sessions.previous[0]) : 0,
        events: Object.fromEntries(FUNNEL_EVENTS.map((name) => [name, eventSessions.get(name) ?? null])) as Record<
            (typeof FUNNEL_EVENTS)[number],
            number | null
        >,
    };
};
