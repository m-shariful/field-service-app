import { UnrecoverableError, Worker, type Processor } from "bullmq";

import { getRedisConnectionOptions } from "../config/redis";
import { recordNotificationDeadLetter } from "../notifications/services/notification-dead-letter.service";
import type { NotificationJobData } from "../queues/notification.queue";
import { QUEUE_NAMES } from "../queues/queue.constants";

export function createNotificationWorker(
  processor: Processor<NotificationJobData>,
): Worker<NotificationJobData> {
  const worker = new Worker<NotificationJobData>(
    QUEUE_NAMES.NOTIFICATIONS,
    processor,
    {
      connection: getRedisConnectionOptions("worker"),
      concurrency: 5,
      limiter: {
        max: 10,
        duration: 1_000,
      },
      lockDuration: 60_000,
    },
  );

  worker.on("completed", (job) => {
    console.info(
      JSON.stringify({
        level: "info",
        event: "notification.job.completed",
        jobId: job.id,
        jobName: job.name,
        notificationId: job.data.notificationId,
        attemptsMade: job.attemptsMade,
        occurredAt: new Date().toISOString(),
      }),
    );
  });

  worker.on("failed", (job, error) => {
    const maxAttempts = job?.opts.attempts ?? 1;
    const attemptsMade = job?.attemptsMade ?? 0;
    const isTerminalFailure =
      error instanceof UnrecoverableError ||
      job?.data.terminalFailure === true ||
      attemptsMade >= maxAttempts;

    console.error(
      JSON.stringify({
        level: "error",
        event: "notification.job.failed",
        jobId: job?.id,
        jobName: job?.name,
        notificationId: job?.data.notificationId,
        attemptsMade,
        maxAttempts,
        willRetry: !isTerminalFailure,
        message: error.message,
        occurredAt: new Date().toISOString(),
      }),
    );

    if (!job?.id || !isTerminalFailure) {
      return;
    }

    void recordNotificationDeadLetter({
      jobId: job.id,
      queueName: QUEUE_NAMES.NOTIFICATIONS,
      jobName: job.name,
      notificationId: job.data.notificationId,
      attemptsMade,
      maxAttempts,
      failedReason: error.message,
      failedAt: new Date(),
    })
      .then(() => {
        console.info(
          JSON.stringify({
            level: "info",
            event: "notification.dead_letter.recorded",
            jobId: job.id,
            notificationId: job.data.notificationId,
            occurredAt: new Date().toISOString(),
          }),
        );
      })
      .catch((persistError: unknown) => {
        console.error(
          JSON.stringify({
            level: "error",
            event: "notification.dead_letter.persistence_failed",
            jobId: job.id,
            notificationId: job.data.notificationId,
            message:
              persistError instanceof Error
                ? persistError.message
                : "Unknown DLQ persistence error",
            occurredAt: new Date().toISOString(),
          }),
        );
      });
  });

  worker.on("error", (error) => {
    console.error(
      JSON.stringify({
        level: "error",
        event: "notification.worker.error",
        message: error.message,
        occurredAt: new Date().toISOString(),
      }),
    );
  });

  return worker;
}
