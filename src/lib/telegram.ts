import { envVars } from "../config/env";
import { AppError } from "../helpers/AppError";
import { getSetting } from "../modules/setting/setting.service";

const TELEGRAM_API = "https://api.telegram.org";
const TIMEOUT_MS = 5000;
const MAX_LENGTH = 4000;

export type TelegramCredentials = { botToken: string; chatId: string };

export const getTelegramCredentials = async (): Promise<TelegramCredentials | null> => {
    const settings = await getSetting("notifications");
    const botToken = settings.telegramBotToken || envVars.TELEGRAM_BOT_TOKEN || "";
    const chatId = settings.telegramChatId || envVars.TELEGRAM_CHAT_ID || "";

    return botToken && chatId ? { botToken, chatId } : null;
};

export const escapeTelegramHtml = (value: string) =>
    value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const sendTelegramMessage = async (html: string, credentials?: TelegramCredentials | null) => {
    const target = credentials ?? (await getTelegramCredentials());

    if (!target) {
        throw new AppError("Telegram is not set up. Add the bot token and group chat ID in Settings → Notifications", 400);
    }

    const response = await fetch(`${TELEGRAM_API}/bot${target.botToken}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            chat_id: target.chatId,
            text: html.slice(0, MAX_LENGTH),
            parse_mode: "HTML",
            link_preview_options: { is_disabled: true },
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    const result = (await response.json().catch(() => null)) as { ok?: boolean; description?: string } | null;

    if (!response.ok || !result?.ok) {
        throw new AppError(`Telegram error: ${result?.description ?? `HTTP ${response.status}`}`, 502);
    }
};

export type TelegramStatus = {
    configured: boolean;
    botUsername: string | null;
    chatTitle: string | null;
};

const STATUS_TTL_MS = 5 * 60 * 1000;
let statusCache: { key: string; value: TelegramStatus; expiresAt: number } | null = null;

const callTelegram = async <T>(botToken: string, method: string, params: Record<string, string> = {}) => {
    const query = new URLSearchParams(params).toString();
    const response = await fetch(`${TELEGRAM_API}/bot${botToken}/${method}${query ? `?${query}` : ""}`, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = (await response.json().catch(() => null)) as { ok?: boolean; result?: T } | null;
    return body?.ok ? (body.result ?? null) : null;
};

export const getTelegramStatus = async (): Promise<TelegramStatus> => {
    const credentials = await getTelegramCredentials();

    if (!credentials) {
        return { configured: false, botUsername: null, chatTitle: null };
    }

    const key = `${credentials.botToken}|${credentials.chatId}`;

    if (statusCache && statusCache.key === key && statusCache.expiresAt > Date.now()) {
        return statusCache.value;
    }

    const [bot, chat] = await Promise.all([
        callTelegram<{ username?: string }>(credentials.botToken, "getMe").catch(() => null),
        callTelegram<{ title?: string; first_name?: string }>(credentials.botToken, "getChat", { chat_id: credentials.chatId }).catch(
            () => null,
        ),
    ]);

    const value = {
        configured: true,
        botUsername: bot?.username ?? null,
        chatTitle: chat?.title ?? chat?.first_name ?? null,
    };

    statusCache = { key, value, expiresAt: Date.now() + STATUS_TTL_MS };

    return value;
};
