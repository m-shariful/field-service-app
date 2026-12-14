import "./bootstrap";
import "./config/dns";

import {
  getReminderIntervals,
  scheduleJobReminders,
} from "./notifications/services/notification-reminder.service";

import mongoose from "mongoose";
import { connectToDatabase } from "./config/db";
import { validateEnvironment } from "./config/env";
import { processPendingJobNotificationEvents } from "./notifications/services/notification-job-event.service";
import { dispatchPendingNotifications } from "./notifications/services/notification-outbox.service";
import { scheduleOverdueJobEvents } from "./notifications/services/notification-overdue.service";
import { createNotificationQueue } from "./queues/notification.queue";
import { closeResources } from "./utils/close-resources";

const DEFAULT_INTERVAL_MS = 5_000;
const DEFAULT_BATCH_SIZE = 25;

function readPositiveInteger(
  value: string | undefined,
  fallback: number,
  name: string,
): number {
  if (!value) return fallback;

  const parsed = Number(value);

  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer`);
  }

  return parsed;
}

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
  validateEnvironment("dispatcher");

  const intervalMs = readPositiveInteger(
    process.env.NOTIFICATION_DISPATCH_INTERVAL_MS,
    DEFAULT_INTERVAL_MS,
    "NOTIFICATION_DISPATCH_INTERVAL_MS",
  );

  const batchSize = readPositiveInteger(
    process.env.NOTIFICATION_DISPATCH_BATCH_SIZE,
    DEFAULT_BATCH_SIZE,
    "NOTIFICATION_DISPATCH_BATCH_SIZE",
  );

  // Fail fast if reminder configuration is invalid.
  getReminderIntervals();

  let queue: ReturnType<typeof createNotificationQueue> | undefined;

  try {
    await connectToDatabase();

    queue = createNotificationQueue();

    queue.on("error", (error) => {
      logError("notification.dispatcher.queue_error", error);
    });

    await queue.waitUntilReady();

    console.info(
      JSON.stringify({
        level: "info",
        event: "notification.dispatcher.ready",
        intervalMs,
        batchSize,
        occurredAt: new Date().toISOString(),
      }),
    );

    let stopping = false;
    let shutdownPromise: Promise<void> | undefined;
    let wakeDelay: (() => void) | undefined;
    let runLoopPromise: Promise<void>;

    const waitForNextCycle = (): Promise<void> =>
      new Promise((resolve) => {
        const timer = setTimeout(() => {
          wakeDelay = undefined;
          resolve();
        }, intervalMs);

        wakeDelay = () => {
          clearTimeout(timer);
          wakeDelay = undefined;
          resolve();
        };
      });

    const runLoop = async (): Promise<void> => {
      while (!stopping) {
        try {
          const result = await scheduleOverdueJobEvents();

          if (result.scheduled > 0) {
            console.info(
              JSON.stringify({
                level: "info",
                event: "notification.overdue_events.scheduled",
                ...result,
                occurredAt: new Date().toISOString(),
              }),
            );
          }
        } catch (error) {
          logError("notification.overdue_events.scheduling_failed", error);
        }

        try {
          const result = await processPendingJobNotificationEvents();

          if (result.processed > 0) {
            console.info(
              JSON.stringify({
                level: "info",
                event: "notification.job_events.processed",
                ...result,
                occurredAt: new Date().toISOString(),
              }),
            );
          }
        } catch (error) {
          logError("notification.job_events.processing_failed", error);
        }

        // Reminder scheduling must not prevent outbox dispatch.
        try {
          const result = await scheduleJobReminders();

          if (result.created > 0) {
            console.info(
              JSON.stringify({
                level: "info",
                event: "notification.reminders.scheduled",
                ...result,
                occurredAt: new Date().toISOString(),
              }),
            );
          }
        } catch (error) {
          logError("notification.reminders.scheduling_failed", error);
        }

        if (!stopping && queue) {
          try {
            const result = await dispatchPendingNotifications(queue, {
              batchSize,
            });

            if (result.claimed > 0) {
              console.info(
                JSON.stringify({
                  level: "info",
                  event: "notification.outbox.dispatched",
                  ...result,
                  occurredAt: new Date().toISOString(),
                }),
              );
            }
          } catch (error) {
            logError("notification.outbox.dispatch_failed", error);
          }
        }

        if (!stopping) {
          await waitForNextCycle();
        }
      }
    };

    const shutdown = (): Promise<void> => {
      if (shutdownPromise) return shutdownPromise;

      shutdownPromise = (async () => {
        console.info(
          JSON.stringify({
            level: "info",
            event: "notification.dispatcher.shutdown_started",
            occurredAt: new Date().toISOString(),
          }),
        );

        stopping = true;
        wakeDelay?.();

        let shutdownFailed = false;

        // Finish the active dispatch cycle before closing dependencies.
        try {
          await runLoopPromise;
        } catch (error) {
          shutdownFailed = true;
          logError("notification.dispatcher.run_loop_shutdown_failed", error);
        }

        // Always attempt to close every dependency, even if one fails.
        const resourcesClosed = await closeResources(
          [
            {
              name: "notification.dispatcher.queue",
              close: async () => {
                await queue?.close();
              },
            },
            {
              name: "notification.dispatcher.database",
              close: () => mongoose.disconnect(),
            },
          ],
          (name, error) => logError(`${name}_close_failed`, error),
        );

        if (!resourcesClosed) {
          shutdownFailed = true;
        }

        if (shutdownFailed) {
          throw new Error("NOTIFICATION_DISPATCHER_SHUTDOWN_INCOMPLETE");
        }

        console.info(
          JSON.stringify({
            level: "info",
            event: "notification.dispatcher.shutdown_completed",
            occurredAt: new Date().toISOString(),
          }),
        );
      })();

      return shutdownPromise;
    };

    const handleSignal = (signal: NodeJS.Signals): void => {
      console.info(`[Notification Dispatcher] Received ${signal}`);

      void shutdown().catch((error) => {
        logError("notification.dispatcher.shutdown_failed", error);
        process.exitCode = 1;
      });
    };

    runLoopPromise = runLoop();

    process.once("SIGINT", handleSignal);
    process.once("SIGTERM", handleSignal);

    await runLoopPromise;
  } catch (error) {
    logError("notification.dispatcher.fatal_error", error);

    await queue?.close().catch((closeError) => {
      logError("notification.dispatcher.queue_close_failed", closeError);
    });

    await mongoose.disconnect().catch((disconnectError) => {
      logError(
        "notification.dispatcher.database_disconnect_failed",
        disconnectError,
      );
    });

    process.exitCode = 1;
  }
}

void main().catch(async (error) => {
  console.error("[Notification Dispatcher] Fatal error:", error);

  await mongoose.disconnect().catch(() => undefined);

  process.exitCode = 1;
});
