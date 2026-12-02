import { Router } from "express";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/authorization";
import { getNotificationQueueStatisticsController } from "../notifications/controllers/notification-admin.controller";

const router = Router();

// All admin notification operations require authentication and admin role.
router.use(requireAuth, requireRole("admin"));

router.get("/queue", getNotificationQueueStatisticsController);

export default router;
