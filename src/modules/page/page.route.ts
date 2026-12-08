import { Router } from "express";
import { UserRole } from "../../generated/prisma/enums";
import Authentication from "../../middlewares/Authentication";
import { upload } from "../../middlewares/upload";
import { validateRequest } from "../../middlewares/validateRequest";
import { pageController } from "./page.controller";
import { createPageSchema, updatePageSchema } from "./page.validation";


const router = Router();

const pageEditors = [UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.MANAGER];
const pageAdmins = [UserRole.SUPER_ADMIN, UserRole.ADMIN];

router.get("/", pageController.getPublishedPages);
router.get("/admin", Authentication(...pageEditors), pageController.getAllPages);
router.get("/admin/:pageId", Authentication(...pageEditors), pageController.getPageById);
router.get("/slug/:slug", pageController.getPublicPage);
router.post("/", Authentication(...pageEditors), validateRequest(createPageSchema), pageController.createPage);
router.put("/:pageId", Authentication(...pageEditors), validateRequest(updatePageSchema), pageController.updatePage);
router.put("/:pageId/thumbnail", Authentication(...pageEditors), upload.single("thumbnail"), pageController.setThumbnail);
router.delete("/:pageId/thumbnail", Authentication(...pageEditors), pageController.removeThumbnail);
router.delete("/:pageId", Authentication(...pageAdmins), pageController.deletePage);


export const pageRoutes = router;
