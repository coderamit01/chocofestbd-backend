import { Request, Response } from "express";
import { catchAsync } from "../../shared/catchAsync";
import { sendResponse } from "../../shared/sendResponse";
import { integrationService } from "./integration.service";

export const integrationController = {
    getIntegrations: catchAsync(async (_req: Request, res: Response) => {
        const data = await integrationService.getIntegrations();

        res.setHeader("Cache-Control", "no-store");
        sendResponse(res, { statusCode: 200, success: true, message: "Integrations retrieved successfully", data });
    }),

    updateIntegrations: catchAsync(async (req: Request, res: Response) => {
        const data = await integrationService.updateIntegrations(req.body, req.user!.id);

        sendResponse(res, { statusCode: 200, success: true, message: "Integrations saved successfully", data });
    }),

    uploadServiceAccount: catchAsync(async (req: Request, res: Response) => {
        const data = await integrationService.uploadServiceAccount(req.file, req.user!.id);

        sendResponse(res, { statusCode: 200, success: true, message: "Service account key saved", data });
    }),
};
