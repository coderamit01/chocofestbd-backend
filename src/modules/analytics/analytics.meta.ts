import { AppError } from "../../helpers/AppError";
import { dateWindows, type DateWindow } from "./analytics.dates";
import type { AnalyticsRange } from "./analytics.validation";

const GRAPH = "https://graph.facebook.com/v21.0";

const PURCHASE_TYPES = ["omni_purchase", "purchase", "offsite_conversion.fb_pixel_purchase"];

export const FUNNEL_EVENTS = ["PageView", "ViewContent", "AddToCart", "InitiateCheckout", "Purchase"] as const;

type Action = { action_type: string; value: string };
type Insight = {
    spend?: string;
    reach?: string;
    actions?: Action[];
    action_values?: Action[];
};

const graph = async <T>(path: string, token: string, params: Record<string, string> = {}): Promise<T> => {
    const url = new URL(`${GRAPH}/${path}`);
    Object.entries({ ...params, access_token: token }).forEach(([name, value]) => url.searchParams.set(name, value));

    const response = await fetch(url);
    const json = (await response.json().catch(() => null)) as (T & { error?: { message?: string } }) | null;

    if (!response.ok || !json || json.error) {
        throw new AppError(`Meta: ${json?.error?.message ?? response.statusText}`, 502);
    }

    return json;
};

/** The first purchase action type Meta reports, so the same purchase is not counted twice. */
const purchaseValue = (actions: Action[] = []) => {
    for (const type of PURCHASE_TYPES) {
        const match = actions.find((action) => action.action_type === type);
        if (match) return Number(match.value);
    }
    return 0;
};

const timeRange = (window: DateWindow) => JSON.stringify({ since: window.start, until: window.end });

const summarize = (insight: Insight | undefined) => {
    const spend = Number(insight?.spend ?? 0);
    const purchases = purchaseValue(insight?.actions);
    const revenue = purchaseValue(insight?.action_values);
    return { spend, purchases, revenue, reach: Number(insight?.reach ?? 0) };
};

type MetaConfig = { token: string; adAccountId: string; pixelId: string; conversionsApi: boolean };

export const fetchMetaAnalytics = async ({ token, adAccountId, pixelId, conversionsApi }: MetaConfig, days: AnalyticsRange) => {
    const { current, previous } = dateWindows(days);
    const fields = "spend,reach,actions,action_values";
    const insights = (window: DateWindow, extra: Record<string, string> = {}) =>
        graph<{ data?: Insight[] }>(`${adAccountId}/insights`, token, { fields, level: "account", time_range: timeRange(window), ...extra });

    const [account, totalCurrent, totalPrevious, campaigns, pixel, stats] = await Promise.all([
        graph<{ currency?: string }>(adAccountId, token, { fields: "currency" }),
        insights(current),
        insights(previous),
        graph<{ data?: { name: string; objective?: string; effective_status?: string; insights?: { data?: Insight[] } }[] }>(
            `${adAccountId}/campaigns`,
            token,
            { fields: `name,objective,effective_status,insights.time_range(${timeRange(current)}){${fields}}`, limit: "50" },
        ),
        pixelId
            ? graph<{ last_fired_time?: string; is_unavailable?: boolean }>(pixelId, token, { fields: "last_fired_time,is_unavailable" })
            : Promise.resolve(null),
        pixelId
            ? graph<{ data?: { data?: { value: string; count: number }[] }[] }>(`${pixelId}/stats`, token, {
                  aggregation: "event",
                  start_time: `${current.start}T00:00:00+0600`,
                  end_time: `${current.end}T23:59:59+0600`,
              })
            : Promise.resolve(null),
    ]);

    const now = summarize(totalCurrent.data?.[0]);
    const before = summarize(totalPrevious.data?.[0]);
    const costPer = (total: ReturnType<typeof summarize>) => (total.purchases ? total.spend / total.purchases : 0);
    const roas = (total: ReturnType<typeof summarize>) => (total.spend ? total.revenue / total.spend : 0);

    const eventCounts = new Map<string, number>();
    stats?.data?.forEach((bucket) =>
        bucket.data?.forEach(({ value, count }) => eventCounts.set(value, (eventCounts.get(value) ?? 0) + count)),
    );

    return {
        currency: account.currency ?? "BDT",
        adAccountId,
        kpis: [
            { key: "spend", value: now.spend, previous: before.spend },
            { key: "purchases", value: now.purchases, previous: before.purchases },
            { key: "costPerPurchase", value: costPer(now), previous: costPer(before) },
            { key: "roas", value: roas(now), previous: roas(before) },
        ],
        funnel: FUNNEL_EVENTS.map((event) => ({ event, count: eventCounts.get(event) ?? 0 })),
        pixel: pixelId
            ? {
                  id: pixelId,
                  active: !pixel?.is_unavailable && !!pixel?.last_fired_time,
                  lastFiredAt: pixel?.last_fired_time ?? null,
                  conversionsApi,
              }
            : null,
        campaigns: (campaigns.data ?? [])
            .map((campaign) => {
                const total = summarize(campaign.insights?.data?.[0]);
                return {
                    name: campaign.name,
                    objective: campaign.objective ?? "",
                    status: campaign.effective_status ?? "",
                    spend: total.spend,
                    reach: total.reach,
                    purchases: total.purchases,
                    costPerPurchase: costPer(total),
                    roas: roas(total),
                };
            })
            .filter((campaign) => campaign.spend > 0 || campaign.status === "ACTIVE")
            .sort((a, b) => b.spend - a.spend)
            .slice(0, 8),
    };
};
