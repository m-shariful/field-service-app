import type {
  NotificationJobData,
  NotificationJobName,
} from "../../queues/notification.queue";

import type { Queue } from "bullmq";
import { NotificationDeadLetterModel } from "../models/notification-dead-letter";

type NotificationQueue = Pick<
  Queue<NotificationJobData, void, NotificationJobName>,
  "name" | "getJobCounts" | "isPaused"
>;

export interface NotificationQueueStatistics {
  queue: {
    name: string;
    paused: boolean;
    counts: {
      waiting: number;
      active: number;
      completed: number;
      failed: number;
      delayed: number;
      waitingChildren: number;
      prioritized: number;
    };
  };
  deadLetters: {
    open: number;
    replaying: number;
    replayed: number;
    dismissed: number;
    total: number;
  };
  observedAt: Date;
}

export async function getNotificationQueueStatistics(
  queue: NotificationQueue,
): Promise<NotificationQueueStatistics> {
  const [jobCounts, isPaused, open, replaying, replayed, dismissed] =
    await Promise.all([
      queue.getJobCounts(
        "wait",
        "active",
        "completed",
        "failed",
        "delayed",
        "waiting-children",
        "prioritized",
      ),
      queue.isPaused(),
      NotificationDeadLetterModel.countDocuments({ status: "open" }),
      NotificationDeadLetterModel.countDocuments({ status: "replaying" }),
      NotificationDeadLetterModel.countDocuments({ status: "replayed" }),
      NotificationDeadLetterModel.countDocuments({ status: "dismissed" }),
    ]);

  return {
    queue: {
      name: queue.name,
      paused: isPaused,
      counts: {
        waiting: jobCounts.wait ?? 0,
        active: jobCounts.active ?? 0,
        completed: jobCounts.completed ?? 0,
        failed: jobCounts.failed ?? 0,
        delayed: jobCounts.delayed ?? 0,
        waitingChildren: jobCounts["waiting-children"] ?? 0,
        prioritized: jobCounts.prioritized ?? 0,
      },
    },
    deadLetters: {
      open,
      replaying,
      replayed,
      dismissed,
      total: open + replaying + replayed + dismissed,
    },
    observedAt: new Date(),
  };
}
