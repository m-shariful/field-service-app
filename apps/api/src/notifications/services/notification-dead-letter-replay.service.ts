import type {
  NotificationJobData,
  NotificationJobName,
} from "../../queues/notification.queue";

import type { Queue } from "bullmq";
import { randomUUID } from "node:crypto";
import { NOTIFICATION_JOB_NAMES } from "../../queues/queue.constants";
import { NotificationDeadLetterModel } from "../models/notification-dead-letter";

type NotificationQueue = Pick<
  Queue<NotificationJobData, void, NotificationJobName>,
  "add" | "getJob"
>;

const DEFAULT_LEASE_DURATION_MS = 30_000;

export class NotificationDeadLetterReplayError extends Error {
  constructor(
    public readonly code:
      | "DEAD_LETTER_NOT_FOUND"
      | "DEAD_LETTER_NOT_REPLAYABLE"
      | "DEAD_LETTER_REPLAY_UNSUPPORTED"
      | "DEAD_LETTER_REPLAY_IN_PROGRESS",
  ) {
    super(code);
    this.name = "NotificationDeadLetterReplayError";
  }
}

export interface ReplayNotificationDeadLetterOptions {
  now?: () => Date;
  leaseDurationMs?: number;
  actorId?: string;
}

export interface ReplayNotificationDeadLetterResult {
  deadLetterId: string;
  replayedJobId: string;
  replayCount: number;
}

export async function replayNotificationDeadLetter(
  deadLetterId: string,
  queue: NotificationQueue,
  options: ReplayNotificationDeadLetterOptions = {},
): Promise<ReplayNotificationDeadLetterResult> {
  const getNow = options.now ?? (() => new Date());
  const leaseDurationMs = options.leaseDurationMs ?? DEFAULT_LEASE_DURATION_MS;
  const actorId = options.actorId ?? "system";

  if (!Number.isInteger(leaseDurationMs) || leaseDurationMs < 1_000) {
    throw new Error("INVALID_REPLAY_LEASE_DURATION");
  }

  const deadLetter =
    await NotificationDeadLetterModel.findById(deadLetterId).lean();

  if (!deadLetter) {
    throw new NotificationDeadLetterReplayError("DEAD_LETTER_NOT_FOUND");
  }

  if (
    deadLetter.jobName !== NOTIFICATION_JOB_NAMES.DELIVER ||
    !deadLetter.notificationId
  ) {
    throw new NotificationDeadLetterReplayError(
      "DEAD_LETTER_REPLAY_UNSUPPORTED",
    );
  }

  const claimedAt = getNow();

  if (deadLetter.status === "replayed" || deadLetter.status === "dismissed") {
    throw new NotificationDeadLetterReplayError("DEAD_LETTER_NOT_REPLAYABLE");
  }

  if (
    deadLetter.status === "replaying" &&
    (!deadLetter.replayLeaseExpiresAt ||
      deadLetter.replayLeaseExpiresAt.getTime() > claimedAt.getTime())
  ) {
    throw new NotificationDeadLetterReplayError(
      "DEAD_LETTER_REPLAY_IN_PROGRESS",
    );
  }

  const replayLeaseToken = randomUUID();
  const nextReplayCount = deadLetter.replayCount + 1;

  // Stable across lease recovery: a reclaimed attempt reuses the same job ID.
  const replayedJobId =
    deadLetter.replayedJobId ??
    `notification-replay-${deadLetter._id}-${nextReplayCount}`;

  const claimed = await NotificationDeadLetterModel.findOneAndUpdate(
    {
      _id: deadLetter._id,
      $or: [
        { status: "open" },
        {
          status: "replaying",
          replayLeaseExpiresAt: { $lte: claimedAt },
        },
      ],
    },
    {
      $set: {
        status: "replaying",
        replayLeaseToken,
        replayLeaseExpiresAt: new Date(claimedAt.getTime() + leaseDurationMs),
        replayedJobId,
      },
    },
    {
      returnDocument: "after",
    },
  ).lean();

  if (!claimed) {
    throw new NotificationDeadLetterReplayError(
      "DEAD_LETTER_REPLAY_IN_PROGRESS",
    );
  }

  try {
    const existingJob = await queue.getJob(replayedJobId);

    if (existingJob) {
      const state = await existingJob.getState();

      if (state === "failed") {
        // Reuse the retained BullMQ job instead of adding a duplicate.
        await existingJob.retry("failed");
      }

      // Other existing states mean the replay job is already accepted
      // or has already completed.
    } else {
      await queue.add(
        NOTIFICATION_JOB_NAMES.DELIVER,
        {
          notificationId: claimed.notificationId!,
        },
        {
          jobId: replayedJobId,
        },
      );
    }

    const replayedAt = getNow();

    const completed = await NotificationDeadLetterModel.findOneAndUpdate(
      {
        _id: claimed._id,
        status: "replaying",
        replayLeaseToken,
      },
      {
        $set: {
          status: "replayed",
          replayCount: nextReplayCount,
          lastReplayedAt: replayedAt,
          replayedJobId,
        },
        $push: {
          auditHistory: {
            action: "replayed",
            actorId,
            performedAt: replayedAt,
          },
        },
        $unset: {
          replayLeaseToken: 1,
          replayLeaseExpiresAt: 1,
        },
      },
      {
        returnDocument: "after",
      },
    ).lean();

    if (!completed) {
      // Keep the replay lease/job ID for recovery if finalization was interrupted.
      throw new Error("DEAD_LETTER_REPLAY_FINALIZATION_FAILED");
    }

    return {
      deadLetterId: String(claimed._id),
      replayedJobId,
      replayCount: nextReplayCount,
    };
  } catch (error) {
    await NotificationDeadLetterModel.updateOne(
      {
        _id: claimed._id,
        status: "replaying",
        replayLeaseToken,
      },
      {
        $set: {
          status: "open",
        },
        $unset: {
          replayLeaseToken: 1,
          replayLeaseExpiresAt: 1,
        },
      },
    );

    throw error;
  }
}
