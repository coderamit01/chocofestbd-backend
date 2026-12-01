import { Request, Response } from "express";
import { catchAsync } from "../../shared/catchAsync";
import { sendResponse } from "../../shared/sendResponse";
import { analyticsService } from "./analytics.service";
import { analyticsQuerySchema, analyticsSourceSchema } from "./analytics.validation";

export const analyticsController = {
    getReport: catchAsync(async (req: Request, res: Response) => {
        const { source } = analyticsSourceSchema.parse(req.params);
        const { range, refresh } = analyticsQuerySchema.parse(req.query);
        const data = await analyticsService.getReport(source, range, refresh);

        res.setHeader("Cache-Control", "no-store");
        sendResponse(res, { statusCode: 200, success: true, message: "Analytics retrieved successfully", data });
    }),
};
