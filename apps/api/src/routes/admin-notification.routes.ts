import {
  getNotificationQueueStatisticsController,
  listNotificationDeadLettersController,
} from "../notifications/controllers/notification-admin.controller";

import { Router } from "express";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/authorization";

const router = Router();

router.use(requireAuth, requireRole("admin"));

router.get("/queue", getNotificationQueueStatisticsController);
router.get("/dead-letters", listNotificationDeadLettersController);

export default router;
