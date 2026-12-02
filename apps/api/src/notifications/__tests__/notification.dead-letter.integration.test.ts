import { Queue, Worker } from "bullmq";
import { afterAll, describe, expect, it } from "vitest";

import { randomUUID } from "node:crypto";
import { getRedisConnectionOptions } from "../../config/redis";
import type { NotificationJobData } from "../../queues/notification.queue";
import { NOTIFICATION_JOB_NAMES } from "../../queues/queue.constants";
import { NotificationDeadLetterModel } from "../models/notification-dead-letter";
import { reconcileFailedNotificationJobs } from "../services/notification-dead-letter-reconciliation.service";

const integrationEnabled =
  process.env.RUN_NOTIFICATION_INTEGRATION_TESTS === "true";

describe.skipIf(!integrationEnabled)(
  "notification dead-letter integration",
  () => {
    const queueName = `notifications.dlq.${randomUUID()}`;

    let queue: Queue<NotificationJobData> | undefined;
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

    it("records a notification job after all BullMQ attempts are exhausted", async () => {
      queue = new Queue<NotificationJobData>(queueName, {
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
      });

      worker = new Worker<NotificationJobData>(
        queueName,
        async () => {
          throw new Error("Permanent notification delivery failure");
        },
        {
          connection: getRedisConnectionOptions("worker"),
          concurrency: 1,
          lockDuration: 10_000,
        },
      );

      await Promise.all([queue.waitUntilReady(), worker.waitUntilReady()]);

      const notificationId = randomUUID();
      const jobId = `dlq-integration-${notificationId}`;

      const terminalFailure = new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error("DLQ integration timed out"));
        }, 20_000);

        worker!.on("failed", (job) => {
          if (job?.id === jobId && job.attemptsMade >= 2) {
            clearTimeout(timeout);
            resolve();
          }
        });

        worker!.on("error", (error) => {
          clearTimeout(timeout);
          reject(error);
        });
      });

      await queue.add(
        NOTIFICATION_JOB_NAMES.DELIVER,
        { notificationId },
        {
          jobId,
          attempts: 2,
          backoff: {
            type: "fixed",
            delay: 100,
          },
        },
      );

      // Wait until BullMQ exhausts both attempts.
      await terminalFailure;

      const failedJob = await queue.getJob(jobId);

      expect(failedJob).toBeDefined();
      expect(await failedJob?.getState()).toBe("failed");
      expect(failedJob?.attemptsMade).toBe(2);

      // Simulate reconciliation after the worker's failure event
      // could not persist the DLQ record.
      const reconciliation = await reconcileFailedNotificationJobs(queue, 10);

      expect(reconciliation).toEqual({
        scanned: 1,
        recorded: 1,
      });

      const deadLetter = await NotificationDeadLetterModel.findOne({
        jobId,
      }).lean();

      expect(deadLetter).not.toBeNull();
      expect(deadLetter).toMatchObject({
        jobId,
        queueName,
        jobName: NOTIFICATION_JOB_NAMES.DELIVER,
        notificationId,
        attemptsMade: 2,
        maxAttempts: 2,
        failedReason: "Permanent notification delivery failure",
        status: "open",
        replayCount: 0,
      });

      // Reconciliation must be idempotent.
      const secondReconciliation = await reconcileFailedNotificationJobs(
        queue,
        10,
      );

      expect(secondReconciliation).toEqual({
        scanned: 1,
        recorded: 1,
      });

      expect(await NotificationDeadLetterModel.countDocuments({ jobId })).toBe(
        1,
      );
    }, 30_000);
  },
);
