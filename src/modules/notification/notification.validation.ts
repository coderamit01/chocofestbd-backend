import * as z from "zod";
import { NotificationSeverity } from "../../generated/prisma/enums";
import { paginationQuerySchema } from "../../shared/pagination";
import { booleanQuery } from "../../shared/filters";
import { TELEGRAM_CHAT_ID, TELEGRAM_TOKEN } from "../setting/setting.validation";
import { NOTIFICATION_TYPE_KEYS, type NotificationType } from "./notification.constant";

export const notificationIdParamSchema = z.object({
    notificationId: z
        .string({ error: "Notification id is required" })
        .trim()
        .min(1, { error: "Notification id is required" }),
});

export const getMyNotificationsQuerySchema = paginationQuerySchema.extend({
    unreadOnly: booleanQuery("unreadOnly"),
    readOnly: booleanQuery("readOnly"),
    type: z
        .enum(NOTIFICATION_TYPE_KEYS as [NotificationType, ...NotificationType[]], { error: "Invalid notification type" })
        .optional(),
    severity: z.enum(NotificationSeverity, { error: "Invalid severity" }).optional(),
});

export type GetMyNotificationsQuery = z.infer<typeof getMyNotificationsQuerySchema>;

/** Both empty: test the saved values. Both filled: test the values typed in the form. */
export const telegramTestSchema = z
    .strictObject({
        botToken: z.string({ error: "Bot token must be a string" }).trim().default(""),
        chatId: z.string({ error: "Group chat ID must be a string" }).trim().default(""),
    })
    .superRefine((data, ctx) => {
        if (!data.botToken && !data.chatId) return;

        if (!TELEGRAM_TOKEN.test(data.botToken)) {
            ctx.addIssue({ code: "custom", path: ["botToken"], message: "Bot token must look like 123456789:ABC… — copy it from @BotFather" });
        }
        if (!TELEGRAM_CHAT_ID.test(data.chatId)) {
            ctx.addIssue({ code: "custom", path: ["chatId"], message: "Group chat ID must be a number like -1001234567890" });
        }
    })
    .transform((data) => (data.botToken && data.chatId ? data : undefined));
