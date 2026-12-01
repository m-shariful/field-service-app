import { Queue, Worker } from "bullmq";
import { afterAll, describe, expect, it } from "vitest";
import type {
  NotificationJobData,
  NotificationJobName,
} from "../../queues/notification.queue";

import { randomUUID } from "node:crypto";
import { getRedisConnectionOptions } from "../../config/redis";
import { createNotificationProcessor } from "../../workers/notification.processor";
import { NotificationModel } from "../models/notification";
import { dispatchPendingNotifications } from "../services/notification-outbox.service";

const integrationEnabled = process.env.RUN_REDIS_INTEGRATION_TESTS === "true";

describe.skipIf(!integrationEnabled)("notification retry integration", () => {
  const queueName = `notifications.retry.${randomUUID()}`;

  let queue: Queue<NotificationJobData, void, NotificationJobName> | undefined;
  let worker: Worker<NotificationJobData> | undefined;

  afterAll(async () => {
    if (worker) {
      await worker.close();
    }

    if (queue) {
      await queue.obliterate({ force: true });
      await queue.close();
    }
  });

  it("retries a transient delivery failure and eventually accepts the notification", async () => {
    queue = new Queue<NotificationJobData, void, NotificationJobName>(
      queueName,
      {
        connection: getRedisConnectionOptions("producer"),
        defaultJobOptions: {
          attempts: 2,
          backoff: {
            type: "fixed",
            delay: 100,
          },
          removeOnComplete: false,
          removeOnFail: false,
        },
      },
    );

    let deliveryAttempts = 0;

    const deliver = async () => {
      deliveryAttempts += 1;

      if (deliveryAttempts === 1) {
        throw new Error("Temporary Expo gateway failure");
      }

      return {
        status: "accepted" as const,
      };
    };

    const processor = createNotificationProcessor(
      deliver,
      async () => undefined,
    );

    worker = new Worker<NotificationJobData>(queueName, processor, {
      connection: getRedisConnectionOptions("worker"),
      concurrency: 1,
      lockDuration: 10_000,
    });

    await Promise.all([queue.waitUntilReady(), worker.waitUntilReady()]);

    const notificationId = randomUUID();

    await NotificationModel.create({
      id: notificationId,
      userId: "retry-integration-user",
      type: "JOB_STATUS_CHANGED",
      title: "Job updated",
      body: "Your job status has changed.",
    });

    const completion = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error("Notification retry timed out"));
      }, 20_000);

      worker!.on("completed", (job) => {
        if (job.data.notificationId === notificationId) {
          clearTimeout(timeout);
          resolve();
        }
      });

      worker!.on("error", (error) => {
        clearTimeout(timeout);
        reject(error);
      });
    });

    const dispatchResult = await dispatchPendingNotifications(queue, {
      batchSize: 1,
    });

    expect(dispatchResult).toEqual({
      claimed: 1,
      queued: 1,
    });

    await completion;

    const stored = await NotificationModel.findOne({
      id: notificationId,
    })
      .select(
        "+deliveryStatus +deliveryAttempts +processingLeaseToken +processingLeaseExpiresAt +lastDeliveryError",
      )
      .lean();

    expect(deliveryAttempts).toBe(2);

    expect(stored?.deliveryStatus).toBe("accepted");
    expect(stored?.deliveryAttempts).toBe(2);

    expect(stored?.processingLeaseToken).toBeUndefined();
    expect(stored?.processingLeaseExpiresAt).toBeUndefined();

    expect(stored?.lastDeliveryError).toBeNull();

    const job = await queue.getJob(`notification-${notificationId}`);

    expect(job).toBeDefined();
    expect(await job?.getState()).toBe("completed");
    expect(job?.attemptsMade).toBe(2);
  }, 30_000);
});
