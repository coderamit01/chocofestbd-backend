import { Request, Response } from "express";
import * as z from "zod";
import { catchAsync } from "../../shared/catchAsync";
import { sendResponse } from "../../shared/sendResponse";
import { PATHAO_WEBHOOK_RESPONSE_HEADER } from "./courier.pathao";
import { courierService } from "./courier.service";
import { courierParamSchema, pathaoLocationSchema } from "./courier.validation";

const orderIdSchema = z.object({ orderId: z.string().min(1) });
const phoneSchema = z.object({ phone: z.string().regex(/^01[3-9]\d{8}$/, { error: "Enter a valid phone number" }) });

const ok = <T>(res: Response, message: string, data: T) => sendResponse(res, { statusCode: 200, success: true, message, data });

export const courierController = {
    getSettings: catchAsync(async (_req: Request, res: Response) => {
        res.setHeader("Cache-Control", "no-store");
        ok(res, "Courier settings retrieved successfully", await courierService.getSettings());
    }),

    updateSettings: catchAsync(async (req: Request, res: Response) => {
        ok(res, "Courier settings saved", await courierService.updateSettings(req.body, req.user!.id));
    }),

    test: catchAsync(async (req: Request, res: Response) => {
        const { courier } = courierParamSchema.parse(req.params);
        const result = await courierService.test(courier);
        ok(res, result.message, result);
    }),

    steadfastBalance: catchAsync(async (_req: Request, res: Response) => {
        ok(res, "Steadfast balance retrieved", await courierService.steadfastBalance());
    }),

    pathaoStores: catchAsync(async (_req: Request, res: Response) => {
        ok(res, "Pathao stores retrieved", await courierService.pathaoStores());
    }),

    pathaoCities: catchAsync(async (_req: Request, res: Response) => {
        ok(res, "Pathao cities retrieved", await courierService.pathaoCities());
    }),

    pathaoZones: catchAsync(async (req: Request, res: Response) => {
        const { cityId } = pathaoLocationSchema.required({ cityId: true }).parse(req.params);
        ok(res, "Pathao zones retrieved", await courierService.pathaoZones(cityId));
    }),

    pathaoAreas: catchAsync(async (req: Request, res: Response) => {
        const { zoneId } = pathaoLocationSchema.required({ zoneId: true }).parse(req.params);
        ok(res, "Pathao areas retrieved", await courierService.pathaoAreas(zoneId));
    }),

    pathaoQuote: catchAsync(async (req: Request, res: Response) => {
        ok(res, "Pathao price retrieved", await courierService.pathaoQuote(req.body));
    }),

    sendOptions: catchAsync(async (req: Request, res: Response) => {
        const { orderId } = orderIdSchema.parse(req.params);
        res.setHeader("Cache-Control", "no-store");
        ok(res, "Courier options retrieved", await courierService.sendOptions(orderId));
    }),

    send: catchAsync(async (req: Request, res: Response) => {
        const { orderId } = orderIdSchema.parse(req.params);
        ok(res, "Sent to courier", await courierService.send(orderId, req.body, req.user!.id));
    }),

    sendBulk: catchAsync(async (req: Request, res: Response) => {
        const result = await courierService.sendBulk(req.body, req.user!.id);
        ok(res, `${result.sent} sent${result.failed ? `, ${result.failed} failed` : ""}`, result);
    }),

    fraudCheck: catchAsync(async (req: Request, res: Response) => {
        const { orderId } = orderIdSchema.parse(req.params);
        res.setHeader("Cache-Control", "no-store");
        ok(res, "Fraud check retrieved", await courierService.fraudCheck(orderId));
    }),

    phoneFraudCheck: catchAsync(async (req: Request, res: Response) => {
        const { phone } = phoneSchema.parse(req.query);
        res.setHeader("Cache-Control", "no-store");
        ok(res, "Fraud check retrieved", await courierService.phoneFraudCheck(phone));
    }),

    requestReturn: catchAsync(async (req: Request, res: Response) => {
        const { orderId } = orderIdSchema.parse(req.params);
        ok(res, "Return requested", await courierService.requestReturn(orderId, req.user!.id));
    }),

    refresh: catchAsync(async (req: Request, res: Response) => {
        const { orderId } = orderIdSchema.parse(req.params);
        ok(res, "Courier status updated", await courierService.refresh(orderId));
    }),

    /** Pathao expects status 202 and its integration header on every webhook response */
    pathaoWebhook: catchAsync(async (req: Request, res: Response) => {
        const accepted = await courierService.handlePathaoWebhook(req.get("X-PATHAO-Signature"), req.body ?? {});
        res.setHeader(PATHAO_WEBHOOK_RESPONSE_HEADER.name, PATHAO_WEBHOOK_RESPONSE_HEADER.value);
        res.status(accepted ? 202 : 401).json({ status: accepted ? "success" : "error", message: accepted ? "Received" : "Invalid signature", data: null });
    }),

    steadfastWebhook: catchAsync(async (req: Request, res: Response) => {
        const accepted = await courierService.handleSteadfastWebhook(req.get("Authorization"), req.body ?? {});
        res.status(accepted ? 200 : 401).json({ status: accepted ? "success" : "error", message: accepted ? "Webhook received successfully." : "Invalid token" });
    }),
};
