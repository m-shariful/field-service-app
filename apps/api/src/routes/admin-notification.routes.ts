import {
  dismissNotificationDeadLetterController,
  getNotificationQueueStatisticsController,
  listNotificationDeadLettersController,
  replayNotificationDeadLetterController,
} from "../notifications/controllers/notification-admin.controller";

import { Router } from "express";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/authorization";

const router = Router();

router.use(requireAuth, requireRole("admin"));

router.get("/queue", getNotificationQueueStatisticsController);
router.get("/dead-letters", listNotificationDeadLettersController);

router.post("/dead-letters/:id/replay", replayNotificationDeadLetterController);

router.post(
  "/dead-letters/:id/dismiss",
  dismissNotificationDeadLetterController,
);

export default router;
