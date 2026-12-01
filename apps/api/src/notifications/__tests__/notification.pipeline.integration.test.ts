import { Queue, Worker } from "bullmq";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type {
  NotificationJobData,
  NotificationJobName,
} from "../../queues/notification.queue";

import { randomUUID } from "node:crypto";
import { getRedisConnectionOptions } from "../../config/redis";
import { createNotificationProcessor } from "../../workers/notification.processor";
import { NotificationModel } from "../models/notification";
import type { NotificationDeliveryHandler } from "../services/notification-delivery.service";
import { dispatchPendingNotifications } from "../services/notification-outbox.service";

const integrationEnabled = process.env.RUN_REDIS_INTEGRATION_TESTS === "true";

describe.skipIf(!integrationEnabled)(
  "notification pipeline integration",
  () => {
    const queueName = `notifications.integration.${randomUUID()}`;

    let queue: Queue<NotificationJobData, void, NotificationJobName>;

    let worker: Worker<NotificationJobData, void, NotificationJobName>;

    beforeAll(async () => {
      queue = new Queue<NotificationJobData, void, NotificationJobName>(
        queueName,
        {
          connection: getRedisConnectionOptions("producer"),
          defaultJobOptions: {
            attempts: 1,
            removeOnComplete: false,
            removeOnFail: false,
          },
        },
      );

      const deliver: NotificationDeliveryHandler = async (
        notification,
        context,
      ) => {
        await context.checkpoint([
          {
            ticketId: `integration-ticket-${notification.id}`,
            deviceToken: "ExponentPushToken[integration-test]",
            status: "pending",
          },
        ]);

        return {
          status: "accepted",
        };
      };

      const processor = createNotificationProcessor(
        deliver,
        async () => undefined,
      );

      worker = new Worker<NotificationJobData, void, NotificationJobName>(
        queueName,
        processor,
        {
          connection: getRedisConnectionOptions("worker"),
          concurrency: 1,
        },
      );

      await Promise.all([queue.waitUntilReady(), worker.waitUntilReady()]);
    }, 15_000);

    afterAll(async () => {
      if (worker) {
        await worker.close();
      }

      if (queue) {
        await queue.obliterate({ force: true });
        await queue.close();
      }
    }, 15_000);

    it("dispatches, processes and persists a notification exactly once", async () => {
      const notificationId = randomUUID();

      await NotificationModel.create({
        id: notificationId,
        userId: "integration-user",
        type: "JOB_STATUS_CHANGED",
        title: "Job updated",
        body: "Your job status has changed.",
      });

      const completed = new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error("NOTIFICATION_PIPELINE_TIMEOUT"));
        }, 15_000);

        worker.once("completed", (job) => {
          if (job.data.notificationId === notificationId) {
            clearTimeout(timeout);
            resolve();
          }
        });

        worker.once("error", (error) => {
          clearTimeout(timeout);
          reject(error);
        });
      });

      // Step 1: Dispatch MongoDB outbox record to real BullMQ.
      const dispatchResult = await dispatchPendingNotifications(queue, {
        batchSize: 1,
      });

      expect(dispatchResult).toEqual({
        claimed: 1,
        queued: 1,
      });

      // Step 2: Wait for the real BullMQ worker to process it.
      await completed;

      // Step 3: Verify persisted delivery state and provider ticket.
      const stored = await NotificationModel.findOne({
        id: notificationId,
      })
        .select("+deliveryStatus +deliveryAttempts +providerTickets")
        .lean();

      expect(stored).not.toBeNull();
      expect(stored?.deliveryStatus).toBe("accepted");
      expect(stored?.deliveryAttempts).toBe(1);
      expect(stored?.providerTickets).toHaveLength(1);

      expect(stored?.providerTickets?.[0]).toMatchObject({
        ticketId: `integration-ticket-${notificationId}`,
        deviceToken: "ExponentPushToken[integration-test]",
        status: "pending",
      });

      // Step 4: A second dispatch must not enqueue it again.
      const secondDispatch = await dispatchPendingNotifications(queue, {
        batchSize: 1,
      });

      expect(secondDispatch).toEqual({
        claimed: 0,
        queued: 0,
      });

      // Step 5: Verify the original BullMQ job completed.
      const job = await queue.getJob(`notification-${notificationId}`);

      expect(job).not.toBeNull();
      expect(await job?.getState()).toBe("completed");
    }, 20_000);
  },
);
