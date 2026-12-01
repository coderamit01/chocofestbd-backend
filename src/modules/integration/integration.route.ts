import { Router } from "express";
import multer from "multer";
import { UserRole } from "../../generated/prisma/enums";
import { AppError } from "../../helpers/AppError";
import Authentication from "../../middlewares/Authentication";
import { validateRequest } from "../../middlewares/validateRequest";
import { integrationController } from "./integration.controller";
import { updateIntegrationsSchema } from "./integration.validation";


const router = Router();

const integrationAdmins = [UserRole.SUPER_ADMIN, UserRole.ADMIN];

const keyUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 64 * 1024, files: 1 },
    fileFilter: (_req, file, cb) => {
        if (!/\.json$/i.test(file.originalname)) {
            return cb(new AppError("Upload the service account key as a .json file", 400));
        }

        cb(null, true);
    },
});

router.get("/", Authentication(...integrationAdmins), integrationController.getIntegrations);
router.put("/", Authentication(...integrationAdmins), validateRequest(updateIntegrationsSchema), integrationController.updateIntegrations);
router.put("/service-account", Authentication(...integrationAdmins), keyUpload.single("key"), integrationController.uploadServiceAccount);


export const integrationRoutes = router;
