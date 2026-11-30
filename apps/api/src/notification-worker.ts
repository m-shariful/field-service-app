import "./bootstrap";
import "./config/dns";

import mongoose from "mongoose";
import { connectToDatabase } from "./config/db";
import { deliverExpoPushNotification } from "./notifications/services/expo-push.service";
import { reconcileFailedNotificationJobs } from "./notifications/services/notification-dead-letter-reconciliation.service";
import { createNotificationQueue } from "./queues/notification.queue";
import { createNotificationQueueEvents } from "./queues/notification.queue-events";
import { NOTIFICATION_JOB_NAMES } from "./queues/queue.constants";
import { createNotificationProcessor } from "./workers/notification.processor";
import { createNotificationWorker } from "./workers/notification.worker";

async function main(): Promise<void> {
  await connectToDatabase();

  const queue = createNotificationQueue();

  const queueEvents = createNotificationQueueEvents();

  await queueEvents.waitUntilReady();

  await queue.waitUntilReady();

  const scheduleReceiptCheck = async (
    notificationId: string,
    checkAttempt: number,
    delay: number,
  ): Promise<void> => {
    await queue.add(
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

  const worker = createNotificationWorker(processor);

  await worker.waitUntilReady();

  let reconciliationInProgress = false;

  const runDeadLetterReconciliation = async (): Promise<void> => {
    if (reconciliationInProgress) {
      return;
    }

    reconciliationInProgress = true;

    try {
      const result = await reconcileFailedNotificationJobs(queue);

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
      console.error(
        JSON.stringify({
          level: "error",
          event: "notification.dead_letter.reconciliation_failed",
          message:
            error instanceof Error
              ? error.message
              : "Unknown reconciliation error",
          occurredAt: new Date().toISOString(),
        }),
      );
    } finally {
      reconciliationInProgress = false;
    }
  };

  // Recover failures that may have been missed while the worker was offline.
  void runDeadLetterReconciliation();

  // Periodically recover failures if the event-based MongoDB write failed.
  const deadLetterReconciliationInterval = setInterval(() => {
    void runDeadLetterReconciliation();
  }, 60_000);

  console.log("[Notification Worker] Ready and listening for jobs.");

  let shutdownPromise: Promise<void> | undefined;

  const shutdown = (): Promise<void> => {
    if (shutdownPromise) {
      return shutdownPromise;
    }

    shutdownPromise = (async () => {
      console.log("[Notification Worker] Shutting down...");

      clearInterval(deadLetterReconciliationInterval);
      await worker.close();
      await queueEvents.close();
      await queue.close();
      await mongoose.disconnect();

      console.log("[Notification Worker] Shutdown complete.");
    })();

    return shutdownPromise;
  };

  const handleSignal = (signal: NodeJS.Signals): void => {
    console.log(`[Notification Worker] Received ${signal}`);

    void shutdown().catch((error) => {
      console.error("[Notification Worker] Shutdown failed:", error);
      process.exitCode = 1;
    });
  };

  process.once("SIGINT", handleSignal);
  process.once("SIGTERM", handleSignal);
}

main().catch(async (error) => {
  console.error("[Notification Worker] Fatal error:", error);

  await mongoose.disconnect().catch(() => undefined);

  process.exitCode = 1;
});
