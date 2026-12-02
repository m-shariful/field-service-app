import { Queue, Worker } from "bullmq";
import { afterAll, describe, expect, it } from "vitest";
import type {
  NotificationJobData,
  NotificationJobName,
} from "../../queues/notification.queue";
import {
  NotificationDeadLetterDismissError,
  dismissNotificationDeadLetter,
} from "../services/notification-dead-letter-dismiss.service";
import {
  NotificationDeadLetterReplayError,
  replayNotificationDeadLetter,
} from "../services/notification-dead-letter-replay.service";

import { randomUUID } from "node:crypto";
import { getRedisConnectionOptions } from "../../config/redis";
import { NOTIFICATION_JOB_NAMES } from "../../queues/queue.constants";
import { NotificationDeadLetterModel } from "../models/notification-dead-letter";

const integrationEnabled =
  process.env.RUN_NOTIFICATION_INTEGRATION_TESTS === "true";

describe.skipIf(!integrationEnabled)(
  "notification dead-letter replay integration",
  () => {
    const queueName = `notifications.replay.${randomUUID()}`;

    let queue:
      | Queue<NotificationJobData, void, NotificationJobName>
      | undefined;

    afterAll(async () => {
      if (queue) {
        await queue.obliterate({ force: true });
        await queue.close();
      }
    });

    async function createDeadLetter(overrides: Record<string, unknown> = {}) {
      return NotificationDeadLetterModel.create({
        jobId: `failed-${randomUUID()}`,
        queueName,
        jobName: NOTIFICATION_JOB_NAMES.DELIVER,
        notificationId: randomUUID(),
        attemptsMade: 5,
        maxAttempts: 5,
        failedReason: "Expo delivery failed",
        failedAt: new Date(),
        status: "open",
        replayCount: 0,
        ...overrides,
      });
    }

    async function createQueue() {
      queue = new Queue<NotificationJobData, void, NotificationJobName>(
        queueName,
        {
          connection: getRedisConnectionOptions("producer"),
          defaultJobOptions: {
            removeOnComplete: false,
            removeOnFail: false,
          },
        },
      );

      await queue.waitUntilReady();

      return queue;
    }

    async function waitForJobState(
      targetQueue: Queue<NotificationJobData, void, NotificationJobName>,
      jobId: string,
      expectedState: string,
      timeoutMs = 10_000,
    ) {
      const startedAt = Date.now();

      while (Date.now() - startedAt < timeoutMs) {
        const job = await targetQueue.getJob(jobId);
        const state = await job?.getState();

        if (state === expectedState) {
          return job;
        }

        await new Promise((resolve) => setTimeout(resolve, 50));
      }

      const job = await targetQueue.getJob(jobId);
      const actualState = await job?.getState();

      throw new Error(
        `Job ${jobId} did not reach ${expectedState}. Actual state: ${actualState}`,
      );
    }

    it("replays an open dead letter and persists its replay state", async () => {
      const notificationQueue = await createQueue();
      const deadLetter = await createDeadLetter();

      const result = await replayNotificationDeadLetter(
        String(deadLetter._id),
        notificationQueue,
      );

      expect(result.replayCount).toBe(1);

      const stored = await NotificationDeadLetterModel.findById(
        deadLetter._id,
      ).lean();

      expect(stored?.status).toBe("replayed");
      expect(stored?.replayCount).toBe(1);
      expect(stored?.replayedJobId).toBe(result.replayedJobId);
      expect(stored?.lastReplayedAt).toBeInstanceOf(Date);
      expect(stored?.replayLeaseToken).toBeUndefined();

      const job = await notificationQueue.getJob(result.replayedJobId);

      expect(job).toBeDefined();
      expect(job?.name).toBe(NOTIFICATION_JOB_NAMES.DELIVER);
      expect(job?.data.notificationId).toBe(deadLetter.notificationId);
      expect(await job?.getState()).toBe("waiting");
    });

    it("allows only one concurrent replay to claim a dead letter", async () => {
      const notificationQueue = await createQueue();
      const deadLetter = await createDeadLetter();

      const results = await Promise.allSettled([
        replayNotificationDeadLetter(String(deadLetter._id), notificationQueue),
        replayNotificationDeadLetter(String(deadLetter._id), notificationQueue),
      ]);

      const successful = results.filter(
        (result) => result.status === "fulfilled",
      );

      const rejected = results.filter((result) => result.status === "rejected");

      expect(successful).toHaveLength(1);
      expect(rejected).toHaveLength(1);

      const rejection = rejected[0];

      expect(rejection?.status).toBe("rejected");

      if (rejection?.status === "rejected") {
        expect(rejection.reason).toBeInstanceOf(
          NotificationDeadLetterReplayError,
        );

        expect(rejection.reason.code).toBe("DEAD_LETTER_REPLAY_IN_PROGRESS");
      }

      const stored = await NotificationDeadLetterModel.findById(
        deadLetter._id,
      ).lean();

      expect(stored?.status).toBe("replayed");
      expect(stored?.replayCount).toBe(1);

      const jobs = await notificationQueue.getJobs([
        "waiting",
        "active",
        "completed",
        "failed",
        "delayed",
      ]);

      expect(
        jobs.filter(
          (job) => job.data.notificationId === deadLetter.notificationId,
        ),
      ).toHaveLength(1);
    });

    it("allows only one concurrent replay or dismiss operation", async () => {
      const notificationQueue = await createQueue();
      const deadLetter = await createDeadLetter();

      const [replayResult, dismissResult] = await Promise.allSettled([
        replayNotificationDeadLetter(String(deadLetter._id), notificationQueue),
        dismissNotificationDeadLetter(String(deadLetter._id)),
      ]);

      const successfulOperations = [replayResult, dismissResult].filter(
        (result) => result.status === "fulfilled",
      );

      const rejectedOperations = [replayResult, dismissResult].filter(
        (result) => result.status === "rejected",
      );

      // Exactly one operation must win.
      expect(successfulOperations).toHaveLength(1);
      expect(rejectedOperations).toHaveLength(1);

      const stored = await NotificationDeadLetterModel.findById(
        deadLetter._id,
      ).lean();

      expect(stored).toBeDefined();
      expect(["replayed", "dismissed"]).toContain(stored?.status);

      // Only the winning operation may write an audit entry.
      expect(stored?.auditHistory).toHaveLength(1);

      if (stored?.status === "replayed") {
        expect(replayResult.status).toBe("fulfilled");
        expect(dismissResult.status).toBe("rejected");

        if (dismissResult.status === "rejected") {
          expect(dismissResult.reason).toBeInstanceOf(
            NotificationDeadLetterDismissError,
          );

          expect(dismissResult.reason.code).toBe("DEAD_LETTER_NOT_DISMISSIBLE");
        }

        expect(stored.auditHistory[0]?.action).toBe("replayed");
        expect(stored.replayCount).toBe(1);

        if (replayResult.status === "fulfilled") {
          const replayedJob = await notificationQueue.getJob(
            replayResult.value.replayedJobId,
          );

          expect(replayedJob).toBeDefined();
          expect(replayedJob?.data.notificationId).toBe(
            deadLetter.notificationId,
          );
        }
      } else {
        expect(stored?.status).toBe("dismissed");
        expect(dismissResult.status).toBe("fulfilled");
        expect(replayResult.status).toBe("rejected");

        expect(stored?.auditHistory[0]?.action).toBe("dismissed");
        expect(stored?.dismissedAt).toBeInstanceOf(Date);

        if (replayResult.status === "rejected") {
          expect(replayResult.reason).toBeInstanceOf(
            NotificationDeadLetterReplayError,
          );

          expect([
            "DEAD_LETTER_NOT_REPLAYABLE",
            "DEAD_LETTER_REPLAY_IN_PROGRESS",
          ]).toContain(replayResult.reason.code);
        }

        expect(stored?.replayCount).toBe(0);

        const jobs = await notificationQueue.getJobs([
          "waiting",
          "active",
          "completed",
          "failed",
          "delayed",
        ]);

        expect(
          jobs.filter(
            (job) => job.data.notificationId === deadLetter.notificationId,
          ),
        ).toHaveLength(0);
      }
    });

    it("recovers an expired replay lease using the existing job ID", async () => {
      const notificationQueue = await createQueue();

      const existingJobId = `notification-replay-${randomUUID()}-1`;

      const deadLetter = await createDeadLetter({
        status: "replaying",
        replayLeaseToken: randomUUID(),
        replayLeaseExpiresAt: new Date(Date.now() - 5_000),
        replayedJobId: existingJobId,
      });

      const result = await replayNotificationDeadLetter(
        String(deadLetter._id),
        notificationQueue,
      );

      expect(result.replayedJobId).toBe(existingJobId);
      expect(result.replayCount).toBe(1);

      const stored = await NotificationDeadLetterModel.findById(
        deadLetter._id,
      ).lean();

      expect(stored?.status).toBe("replayed");
      expect(stored?.replayCount).toBe(1);

      const job = await notificationQueue.getJob(existingJobId);

      expect(job).toBeDefined();
      expect(await job?.getState()).toBe("waiting");
    });

    it("retries an existing failed BullMQ job instead of creating a duplicate", async () => {
      const isolatedQueueName = `notifications.replay.retry.${randomUUID()}`;

      const retryQueue = new Queue<
        NotificationJobData,
        void,
        NotificationJobName
      >(isolatedQueueName, {
        connection: getRedisConnectionOptions("producer"),
        defaultJobOptions: {
          removeOnComplete: false,
          removeOnFail: false,
        },
      });

      let worker:
        | Worker<NotificationJobData, void, NotificationJobName>
        | undefined;

      try {
        await retryQueue.waitUntilReady();

        const deadLetter = await createDeadLetter({
          queueName: isolatedQueueName,
        });

        const replayedJobId = `notification-replay-${deadLetter._id}-1`;

        await retryQueue.add(
          NOTIFICATION_JOB_NAMES.DELIVER,
          {
            notificationId: deadLetter.notificationId!,
          },
          {
            jobId: replayedJobId,
            attempts: 1,
            removeOnComplete: false,
            removeOnFail: false,
          },
        );

        let processingAttempts = 0;

        worker = new Worker<NotificationJobData, void, NotificationJobName>(
          isolatedQueueName,
          async () => {
            processingAttempts += 1;

            console.log("PROCESSOR EXECUTION:", processingAttempts);

            if (processingAttempts === 1) {
              throw new Error("Simulated temporary delivery failure");
            }
          },
          {
            connection: getRedisConnectionOptions("worker"),
            concurrency: 1,
          },
        );

        await worker.waitUntilReady();

        const failedJob = await waitForJobState(
          retryQueue,
          replayedJobId,
          "failed",
        );

        expect(failedJob).toBeDefined();
        expect(processingAttempts).toBe(1);

        const result = await replayNotificationDeadLetter(
          String(deadLetter._id),
          retryQueue,
        );

        expect(result).toEqual({
          deadLetterId: String(deadLetter._id),
          replayedJobId,
          replayCount: 1,
        });

        const completedJob = await waitForJobState(
          retryQueue,
          replayedJobId,
          "completed",
        );

        expect(completedJob).toBeDefined();
        expect(processingAttempts).toBe(2);

        expect(await completedJob?.getState()).toBe("completed");

        const jobs = await retryQueue.getJobs([
          "waiting",
          "active",
          "completed",
          "failed",
          "delayed",
        ]);

        expect(jobs.filter((job) => job.id === replayedJobId)).toHaveLength(1);

        const stored = await NotificationDeadLetterModel.findById(
          deadLetter._id,
        ).lean();

        expect(stored?.status).toBe("replayed");
        expect(stored?.replayCount).toBe(1);
        expect(stored?.replayedJobId).toBe(replayedJobId);
      } finally {
        if (worker) {
          await worker.close();
        }

        await retryQueue.obliterate({ force: true });
        await retryQueue.close();
      }
    }, 20_000);
  },
);
