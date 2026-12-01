const STORE_TIME_ZONE = "Asia/Dhaka";

const isoDate = new Intl.DateTimeFormat("en-CA", { timeZone: STORE_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });

/** YYYY-MM-DD in the store's time zone, `days` days before today. */
export const daysAgo = (days: number) => isoDate.format(new Date(Date.now() - days * 86_400_000));

export type DateWindow = { start: string; end: string; days: string[] };

/**
 * The current window of `range` days ending `lag` days ago, and the window right before it.
 * Both list their days oldest first, so day i of one lines up with day i of the other.
 */
export const dateWindows = (range: number, lag = 0) => {
    const window = (offset: number): DateWindow => {
        const days = Array.from({ length: range }, (_, index) => daysAgo(offset + range - 1 - index));
        return { start: days[0]!, end: days[range - 1]!, days };
    };

    return { current: window(lag), previous: window(lag + range) };
};

/** Values per day in the window, 0 for days with no data. */
export const alignDaily = (window: DateWindow, values: Map<string, number>) => window.days.map((day) => values.get(day) ?? 0);

export const change = (current: number, previous: number) => (previous ? (current - previous) / previous : null);
