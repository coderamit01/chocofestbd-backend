import { AppError } from "../../helpers/AppError";
import { integrationService } from "../integration/integration.service";
import { fetchSearchAnalytics, fetchWebAnalytics } from "./analytics.google";
import { fetchMetaAnalytics } from "./analytics.meta";
import type { AnalyticsRange, AnalyticsSource } from "./analytics.validation";

type Cached = { data: unknown; syncedAt: string; expiresAt: number };

const cache = new Map<string, Cached>();

const notConnected = (what: string) =>
    new AppError(`${what} isn’t connected yet. Add it in Settings › Integrations.`, 409);

type Credentials = Awaited<ReturnType<typeof integrationService.getCredentials>>;

const load = async (source: AnalyticsSource, range: AnalyticsRange, credentials: Credentials) => {
    if (source === "web") {
        if (!credentials.gaPropertyId || !credentials.serviceAccountKey) throw notConnected("Google Analytics");
        return { data: await fetchWebAnalytics(credentials.serviceAccountKey, credentials.gaPropertyId, range), refreshMinutes: credentials.refreshMinutes };
    }

    if (source === "search") {
        if (!credentials.gscSite || !credentials.serviceAccountKey) throw notConnected("Google Search Console");
        return { data: await fetchSearchAnalytics(credentials.serviceAccountKey, credentials.gscSite, range), refreshMinutes: credentials.refreshMinutes };
    }

    if (!credentials.metaAdAccountId || !credentials.metaAccessToken) throw notConnected("Meta Ads");
    const data = await fetchMetaAnalytics(
        {
            token: credentials.metaAccessToken,
            adAccountId: credentials.metaAdAccountId,
            pixelId: credentials.metaPixelId,
            conversionsApi: credentials.conversionsApi,
        },
        range,
    );
    return { data, refreshMinutes: credentials.refreshMinutes };
};

export const analyticsService = {
    /** Cached for the refresh interval set in Settings › Integrations. `refresh` fetches fresh data now. */
    getReport: async (source: AnalyticsSource, range: AnalyticsRange, refresh: boolean) => {
        const credentials = await integrationService.getCredentials();
        // Includes the settings, so changing them in Integrations skips data cached for the old ones
        const key = JSON.stringify([source, range, credentials.gaPropertyId, credentials.gscSite, credentials.metaAdAccountId, credentials.metaPixelId, credentials.metaAccessToken.slice(-8), credentials.serviceAccountKey?.client_email ?? ""]);
        const cached = cache.get(key);

        if (cached && !refresh && cached.expiresAt > Date.now()) {
            return { ...(cached.data as object), syncedAt: cached.syncedAt };
        }

        const { data, refreshMinutes } = await load(source, range, credentials);
        const syncedAt = new Date().toISOString();

        cache.set(key, { data, syncedAt, expiresAt: Date.now() + refreshMinutes * 60_000 });

        return { ...data, syncedAt };
    },
};
