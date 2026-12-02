import type { Queue } from "bullmq";
import type { NotificationJobData } from "../../queues/notification.queue";
import { recordNotificationDeadLetter } from "./notification-dead-letter.service";

const DEFAULT_BATCH_SIZE = 100;

export async function reconcileFailedNotificationJobs(
  queue: Queue<NotificationJobData>,
  batchSize = DEFAULT_BATCH_SIZE,
): Promise<{ scanned: number; recorded: number }> {
  let scanned = 0;
  let recorded = 0;
  let offset = 0;

  while (true) {
    const failedJobs = await queue.getFailed(offset, offset + batchSize - 1);

    scanned += failedJobs.length;

    for (const job of failedJobs) {
      if (!job.id) {
        continue;
      }

      const maxAttempts = job.opts.attempts ?? 1;

      const isTerminalFailure =
        job.failedReason.startsWith(
          "NOTIFICATION_DELIVERY_TERMINAL_FAILURE:",
        ) || job.attemptsMade >= maxAttempts;

      if (!isTerminalFailure) {
        continue;
      }

      await recordNotificationDeadLetter({
        jobId: job.id,
        queueName: queue.name,
        jobName: job.name,
        notificationId: job.data.notificationId,
        attemptsMade: job.attemptsMade,
        maxAttempts,
        failedReason: job.failedReason || "Unknown BullMQ failure",
        failedAt: job.finishedOn ? new Date(job.finishedOn) : new Date(),
      });

      recorded += 1;
    }

    if (failedJobs.length < batchSize) {
      break;
    }

    offset += batchSize;
  }

  return { scanned, recorded };
}
