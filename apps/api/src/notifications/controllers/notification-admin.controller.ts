import type {
  NotificationJobData,
  NotificationJobName,
} from "../../queues/notification.queue";
import { sendError, sendSuccess } from "../../utils/api-response";

import type { Queue } from "bullmq";
import type { Response } from "express";
import type { AuthenticatedRequest } from "../../types/auth";
import { getNotificationQueueStatistics } from "../services/notification-observability.service";

type NotificationQueue = Pick<
  Queue<NotificationJobData, void, NotificationJobName>,
  "name" | "getJobCounts" | "isPaused"
>;

export async function getNotificationQueueStatisticsController(
  req: AuthenticatedRequest,
  res: Response,
) {
  const queue = req.app.locals.notificationQueue as
    | NotificationQueue
    | undefined;

  if (!queue) {
    return sendError(
      res,
      "NOTIFICATION_QUEUE_UNAVAILABLE",
      "Notification queue is unavailable",
      503,
    );
  }

  const statistics = await getNotificationQueueStatistics(queue);

  return sendSuccess(res, statistics);
}
