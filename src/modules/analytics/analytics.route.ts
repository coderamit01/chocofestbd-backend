import { Router } from "express";
import { UserRole } from "../../generated/prisma/enums";
import Authentication from "../../middlewares/Authentication";
import { analyticsController } from "./analytics.controller";


const router = Router();

const analyticsViewers = [UserRole.SUPER_ADMIN, UserRole.ADMIN];

router.get("/:source", Authentication(...analyticsViewers), analyticsController.getReport);


export const analyticsRoutes = router;
