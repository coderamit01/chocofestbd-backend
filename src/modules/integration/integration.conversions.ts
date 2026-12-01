import { createHash } from "node:crypto";
import { envVars } from "../../config/env";
import { integrationService } from "./integration.service";

const GRAPH = "https://graph.facebook.com/v21.0";

type PurchaseOrder = {
    orderNumber: string;
    total: unknown;
    recipientPhone: string;
    recipientEmail?: string | null;
    recipientName: string;
    district?: string | null;
    items: { productId: string | null; quantity: number; unitPrice: unknown }[];
};

const sha256 = (value: string) => createHash("sha256").update(value.trim().toLowerCase()).digest("hex");

/** 01XXXXXXXXX → 8801XXXXXXXXX, the format Meta expects before hashing */
const normalizePhone = (phone: string) => {
    const digits = phone.replace(/\D/g, "");
    return digits.startsWith("880") ? digits : `88${digits}`;
};

/**
 * Sends a website purchase to Meta from the server (Conversions API), so ad blockers don't hide sales.
 * Uses the same event ID as the browser Pixel's Purchase, so Meta counts the order once.
 * Never throws: a Meta problem must not affect the order.
 */
export const sendMetaPurchase = async (order: PurchaseOrder) => {
    try {
        const settings = await integrationService.getCredentials();
        if (!settings.conversionsApi || !settings.metaPixelId || !settings.metaAccessToken) return;

        const [firstName, ...rest] = order.recipientName.trim().split(/\s+/);
        const userData: Record<string, string[]> = { ph: [sha256(normalizePhone(order.recipientPhone))], country: [sha256("bd")] };
        if (order.recipientEmail) userData.em = [sha256(order.recipientEmail)];
        if (firstName) userData.fn = [sha256(firstName)];
        if (rest.length) userData.ln = [sha256(rest.join(" "))];
        if (order.district) userData.ct = [sha256(order.district.replace(/\s+/g, ""))];

        const items = order.items.filter((item) => item.productId);
        const response = await fetch(`${GRAPH}/${settings.metaPixelId}/events?access_token=${encodeURIComponent(settings.metaAccessToken)}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                data: [
                    {
                        event_name: "Purchase",
                        event_time: Math.floor(Date.now() / 1000),
                        event_id: `purchase-${order.orderNumber}`,
                        action_source: "website",
                        event_source_url: `${envVars.APP_URL.replace(/\/$/, "")}/checkout/success`,
                        user_data: userData,
                        custom_data: {
                            currency: "BDT",
                            value: Number(order.total),
                            order_id: order.orderNumber,
                            content_type: "product",
                            content_ids: items.map((item) => item.productId),
                            contents: items.map((item) => ({ id: item.productId, quantity: item.quantity, item_price: Number(item.unitPrice) })),
                            num_items: items.reduce((sum, item) => sum + item.quantity, 0),
                        },
                    },
                ],
            }),
        });

        if (!response.ok) {
            console.error("Meta Conversions API rejected a purchase", order.orderNumber, await response.text().catch(() => ""));
        }
    } catch (error) {
        console.error("Meta Conversions API failed", order.orderNumber, error);
    }
};
