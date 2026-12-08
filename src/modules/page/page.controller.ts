import { Request, Response } from "express";
import { catchAsync } from "../../shared/catchAsync";
import { sendResponse } from "../../shared/sendResponse";
import { pageService } from "./page.service";
import { getAllPagesQuerySchema, pageIdParamSchema, pageSlugParamSchema } from "./page.validation";

export const pageController = {
    createPage: catchAsync(async (req: Request, res: Response) => {
        const page = await pageService.createPage(req.body);

        sendResponse(res, { statusCode: 201, success: true, message: "Page created successfully", data: page });
    }),

    getAllPages: catchAsync(async (req: Request, res: Response) => {
        const query = getAllPagesQuerySchema.parse(req.query);
        const { pages, meta } = await pageService.getAllPages(query);

        res.setHeader("Cache-Control", "no-store");
        sendResponse(res, { statusCode: 200, success: true, message: "Pages retrieved successfully", data: pages, meta });
    }),

    getPageById: catchAsync(async (req: Request, res: Response) => {
        const { pageId } = pageIdParamSchema.parse(req.params);
        const page = await pageService.getPageById(pageId);

        res.setHeader("Cache-Control", "no-store");
        sendResponse(res, { statusCode: 200, success: true, message: "Page retrieved successfully", data: page });
    }),

    updatePage: catchAsync(async (req: Request, res: Response) => {
        const { pageId } = pageIdParamSchema.parse(req.params);
        const page = await pageService.updatePage(pageId, req.body);

        sendResponse(res, { statusCode: 200, success: true, message: "Page updated successfully", data: page });
    }),

    deletePage: catchAsync(async (req: Request, res: Response) => {
        const { pageId } = pageIdParamSchema.parse(req.params);
        await pageService.deletePage(pageId);

        sendResponse(res, { statusCode: 200, success: true, message: "Page deleted successfully" });
    }),

    setThumbnail: catchAsync(async (req: Request, res: Response) => {
        const { pageId } = pageIdParamSchema.parse(req.params);
        const page = await pageService.setThumbnail(pageId, req.file);

        sendResponse(res, { statusCode: 200, success: true, message: "Thumbnail updated", data: page });
    }),

    removeThumbnail: catchAsync(async (req: Request, res: Response) => {
        const { pageId } = pageIdParamSchema.parse(req.params);
        const page = await pageService.removeThumbnail(pageId);

        sendResponse(res, { statusCode: 200, success: true, message: "Thumbnail removed", data: page });
    }),

    getPublishedPages: catchAsync(async (_req: Request, res: Response) => {
        const pages = await pageService.getPublishedPages();

        sendResponse(res, { statusCode: 200, success: true, message: "Pages retrieved successfully", data: pages });
    }),

    getPublicPage: catchAsync(async (req: Request, res: Response) => {
        const { slug } = pageSlugParamSchema.parse(req.params);
        const page = await pageService.getPublicPage(slug);

        sendResponse(res, { statusCode: 200, success: true, message: "Page retrieved successfully", data: page });
    }),
};
