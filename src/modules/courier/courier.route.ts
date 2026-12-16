import { Router } from "express";
import { UserRole } from "../../generated/prisma/enums";
import Authentication from "../../middlewares/Authentication";
import { validateRequest } from "../../middlewares/validateRequest";
import { courierController } from "./courier.controller";
import { bulkSendSchema, pathaoQuoteSchema, sendToCourierSchema, updateCourierSettingsSchema } from "./courier.validation";


const router = Router();

const courierAdmins = [UserRole.SUPER_ADMIN, UserRole.ADMIN];
const orderStaff = [...courierAdmins, UserRole.MANAGER, UserRole.ORDER_HANDLER];

// Called by Pathao and Steadfast; each checks its own secret
router.post("/webhooks/pathao", courierController.pathaoWebhook);
router.post("/webhooks/steadfast", courierController.steadfastWebhook);

router.get("/settings", Authentication(...courierAdmins), courierController.getSettings);
router.put("/settings", Authentication(...courierAdmins), validateRequest(updateCourierSettingsSchema), courierController.updateSettings);
router.post("/settings/:courier/test", Authentication(...courierAdmins), courierController.test);

router.get("/steadfast/balance", Authentication(...orderStaff), courierController.steadfastBalance);
router.get("/pathao/stores", Authentication(...orderStaff), courierController.pathaoStores);
router.get("/pathao/cities", Authentication(...orderStaff), courierController.pathaoCities);
router.get("/pathao/cities/:cityId/zones", Authentication(...orderStaff), courierController.pathaoZones);
router.get("/pathao/zones/:zoneId/areas", Authentication(...orderStaff), courierController.pathaoAreas);
router.post("/pathao/quote", Authentication(...orderStaff), validateRequest(pathaoQuoteSchema), courierController.pathaoQuote);

router.get("/fraud-check", Authentication(...orderStaff), courierController.phoneFraudCheck);
router.post("/orders/bulk", Authentication(...orderStaff), validateRequest(bulkSendSchema), courierController.sendBulk);
router.get("/orders/:orderId/options", Authentication(...orderStaff), courierController.sendOptions);
router.post("/orders/:orderId/send", Authentication(...orderStaff), validateRequest(sendToCourierSchema), courierController.send);
router.get("/orders/:orderId/fraud-check", Authentication(...orderStaff), courierController.fraudCheck);
router.post("/orders/:orderId/return", Authentication(...orderStaff), courierController.requestReturn);
router.post("/orders/:orderId/refresh", Authentication(...orderStaff), courierController.refresh);


export const courierRoutes = router;
