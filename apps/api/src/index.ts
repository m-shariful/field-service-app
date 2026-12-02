import "./bootstrap";
import "./config/dns";

import Redis from "ioredis";
import mongoose from "mongoose";
import type { Server } from "node:http";
import app from "./app";
import { connectToDatabase } from "./config/db";
import { createNotificationQueue } from "./queues/notification.queue";

const PORT = Number(process.env.PORT) || 5000;
const REDIS_URL = process.env.REDIS_URL?.trim() || "redis://127.0.0.1:6379";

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
  let server: Server | undefined;
  let redis: Redis | undefined;
  let shutdownPromise: Promise<void> | undefined;

  let notificationQueue: ReturnType<typeof createNotificationQueue> | undefined;

  const shutdown = (signal: NodeJS.Signals): Promise<void> => {
    if (shutdownPromise) return shutdownPromise;

    shutdownPromise = (async () => {
      console.info(
        JSON.stringify({
          level: "info",
          event: "api.shutdown_started",
          signal,
          occurredAt: new Date().toISOString(),
        }),
      );

      let shutdownFailed = false;

      if (server) {
        await new Promise<void>((resolve) => {
          server!.close((error) => {
            if (error) {
              shutdownFailed = true;
              logError("api.http_server_close_failed", error);
            }

            resolve();
          });
        });
      }

      if (notificationQueue) {
        try {
          await notificationQueue.close();
        } catch (error) {
          shutdownFailed = true;
          logError("api.notification_queue_close_failed", error);
        }
      }

      if (redis) {
        try {
          if (redis.status === "ready") {
            await redis.quit();
          } else {
            redis.disconnect();
          }
        } catch (error) {
          shutdownFailed = true;
          logError("api.redis_close_failed", error);
          redis.disconnect();
        }
      }

      try {
        await mongoose.disconnect();
      } catch (error) {
        shutdownFailed = true;
        logError("api.mongodb_disconnect_failed", error);
      }

      console.info(
        JSON.stringify({
          level: "info",
          event: "api.shutdown_completed",
          occurredAt: new Date().toISOString(),
        }),
      );

      if (shutdownFailed) {
        process.exitCode = 1;
      }
    })();

    return shutdownPromise;
  };

  try {
    await connectToDatabase();

    redis = new Redis(REDIS_URL, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableReadyCheck: true,
      retryStrategy: (attempt) =>
        attempt >= 3 ? null : Math.min(attempt * 200, 1_000),
    });

    redis.on("error", (error) => {
      logError("api.redis_connection_error", error);
    });

    await redis.connect();
    await redis.ping();

    notificationQueue = createNotificationQueue();
    await notificationQueue.waitUntilReady();
    app.locals.notificationQueue = notificationQueue;

    app.locals.checkRedis = async (): Promise<void> => {
      await redis!.ping();
    };

    await new Promise<void>((resolve, reject) => {
      server = app.listen(PORT, () => {
        console.info(
          JSON.stringify({
            level: "info",
            event: "api.server.ready",
            port: PORT,
            occurredAt: new Date().toISOString(),
          }),
        );

        resolve();
      });

      server.once("error", reject);
    });

    const handleSignal = (signal: NodeJS.Signals): void => {
      console.info(`[API Server] Received ${signal}`);

      void shutdown(signal).catch((error) => {
        logError("api.shutdown_failed", error);
        process.exitCode = 1;
      });
    };

    process.once("SIGINT", handleSignal);
    process.once("SIGTERM", handleSignal);
  } catch (error) {
    logError("api.startup_failed", error);

    if (server) {
      await new Promise<void>((resolve) => {
        server!.close(() => resolve());
      });
    }

    if (notificationQueue) {
      await notificationQueue.close().catch((error) => {
        logError("api.notification_queue_cleanup_failed", error);
      });
    }

    if (redis) {
      redis.disconnect();
    }

    await mongoose.disconnect().catch((disconnectError) => {
      logError("api.startup_database_cleanup_failed", disconnectError);
    });

    process.exitCode = 1;
  }
}

void main();
