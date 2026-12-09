import "./bootstrap";
import "./config/dns";

import mongoose from "mongoose";
import { connectToDatabase } from "./config/db";
import { validateEnvironment } from "./config/env";
import { deliverExpoPushNotification } from "./notifications/services/expo-push.service";
import { reconcileFailedNotificationJobs } from "./notifications/services/notification-dead-letter-reconciliation.service";
import { createNotificationQueue } from "./queues/notification.queue";
import { createNotificationQueueEvents } from "./queues/notification.queue-events";
import { NOTIFICATION_JOB_NAMES } from "./queues/queue.constants";
import { createNotificationProcessor } from "./workers/notification.processor";
import { createNotificationWorker } from "./workers/notification.worker";

function logError(event: string, error: unknown): void {
  console.error(
    JSON.stringify({
      level: "error",
      event,
      message: error instanceof Error ? error.message : "Unknown error",
      occurredAt: new Date().toISOString(),
    }),
  );
}

async function main(): Promise<void> {
  let queue: ReturnType<typeof createNotificationQueue> | undefined;
  let queueEvents: ReturnType<typeof createNotificationQueueEvents> | undefined;
  let worker: ReturnType<typeof createNotificationWorker> | undefined;

  let deadLetterReconciliationInterval:
    | ReturnType<typeof setInterval>
    | undefined;

  let reconciliationPromise: Promise<void> | undefined;
  let stopping = false;
  let shutdownPromise: Promise<void> | undefined;

  const runDeadLetterReconciliation = (): Promise<void> => {
    if (stopping) return Promise.resolve();

    if (reconciliationPromise) {
      return reconciliationPromise;
    }

    const task = (async () => {
      try {
        const result = await reconcileFailedNotificationJobs(queue!);

        if (result.recorded > 0) {
          console.info(
            JSON.stringify({
              level: "info",
              event: "notification.dead_letter.reconciliation_completed",
              ...result,
              occurredAt: new Date().toISOString(),
            }),
          );
        }
      } catch (error) {
        logError("notification.dead_letter.reconciliation_failed", error);
      }
    })();

    reconciliationPromise = task;

    void task.finally(() => {
      if (reconciliationPromise === task) {
        reconciliationPromise = undefined;
      }
    });

    return task;
  };

  const shutdown = (): Promise<void> => {
    if (shutdownPromise) return shutdownPromise;

    stopping = true;

    shutdownPromise = (async () => {
      console.info("[Notification Worker] Shutting down...");

      if (deadLetterReconciliationInterval) {
        clearInterval(deadLetterReconciliationInterval);
      }

      // Do not disconnect MongoDB while reconciliation is still using it.
      await reconciliationPromise;

      let shutdownFailed = false;

      const closeResource = async (
        name: string,
        close: () => Promise<unknown>,
      ): Promise<void> => {
        try {
          await close();
        } catch (error) {
          shutdownFailed = true;
          logError(`notification.worker.${name}_close_failed`, error);
        }
      };

      // Worker.close() waits for active jobs to finish.
      if (worker) {
        await closeResource("worker", () => worker!.close());
      }

      if (queueEvents) {
        await closeResource("queue_events", () => queueEvents!.close());
      }

      if (queue) {
        await closeResource("queue", () => queue!.close());
      }

      await closeResource("database", () => mongoose.disconnect());

      if (shutdownFailed) {
        throw new Error("NOTIFICATION_WORKER_SHUTDOWN_INCOMPLETE");
      }

      console.info("[Notification Worker] Shutdown complete.");
    })();

    return shutdownPromise;
  };

  try {
    validateEnvironment("worker");

    await connectToDatabase();

    queue = createNotificationQueue();
    queueEvents = createNotificationQueueEvents();

    queue.on("error", (error) => {
      logError("notification.worker.queue_error", error);
    });

    await Promise.all([queue.waitUntilReady(), queueEvents.waitUntilReady()]);

    const scheduleReceiptCheck = async (
      notificationId: string,
      checkAttempt: number,
      delay: number,
    ): Promise<void> => {
      await queue!.add(
        NOTIFICATION_JOB_NAMES.RECEIPT_CHECK,
        {
          notificationId,
          checkAttempt,
        },
        {
          jobId: `notification-receipt-${notificationId}-${checkAttempt}`,
          delay,
        },
      );
    };

    const processor = createNotificationProcessor(
      deliverExpoPushNotification,
      scheduleReceiptCheck,
    );

    worker = createNotificationWorker(processor);

    await worker.waitUntilReady();

    // Recover failures that may have been missed while offline.
    void runDeadLetterReconciliation();

    deadLetterReconciliationInterval = setInterval(() => {
      void runDeadLetterReconciliation();
    }, 60_000);

    console.info(
      JSON.stringify({
        level: "info",
        event: "notification.worker.ready",
        occurredAt: new Date().toISOString(),
      }),
    );

    const handleSignal = (signal: NodeJS.Signals): void => {
      console.info(`[Notification Worker] Received ${signal}`);

      void shutdown().catch((error) => {
        logError("notification.worker.shutdown_failed", error);
        process.exitCode = 1;
      });
    };

    process.once("SIGINT", handleSignal);
    process.once("SIGTERM", handleSignal);
  } catch (error) {
    logError("notification.worker.startup_failed", error);

    try {
      await shutdown();
    } catch (shutdownError) {
      logError("notification.worker.startup_cleanup_failed", shutdownError);
    }

    process.exitCode = 1;
  }
}

void main().catch(async (error) => {
  console.error("[Notification Worker] Fatal error:", error);

  await mongoose.disconnect().catch(() => undefined);

  process.exitCode = 1;
});
