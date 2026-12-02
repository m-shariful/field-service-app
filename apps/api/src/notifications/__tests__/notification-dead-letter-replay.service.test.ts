import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  NotificationDeadLetterReplayError,
  replayNotificationDeadLetter,
} from "../services/notification-dead-letter-replay.service";

import { NOTIFICATION_JOB_NAMES } from "../../queues/queue.constants";

const mocks = vi.hoisted(() => ({
  findById: vi.fn(),
  findOneAndUpdate: vi.fn(),
  updateOne: vi.fn(),
  queueAdd: vi.fn(),
  queueGetJob: vi.fn(),
}));

vi.mock("../models/notification-dead-letter", () => ({
  NotificationDeadLetterModel: {
    findById: mocks.findById,
    findOneAndUpdate: mocks.findOneAndUpdate,
    updateOne: mocks.updateOne,
  },
}));

function createDeadLetter(overrides: Record<string, unknown> = {}) {
  return {
    _id: "dead-letter-1",
    jobName: NOTIFICATION_JOB_NAMES.DELIVER,
    notificationId: "notification-1",
    status: "open",
    replayCount: 0,
    replayLeaseExpiresAt: null,
    replayedJobId: null,
    ...overrides,
  };
}

function createLeanQuery<T>(value: T) {
  return {
    lean: vi.fn().mockResolvedValue(value),
  };
}

function createQueue() {
  return {
    add: mocks.queueAdd,
    getJob: mocks.queueGetJob,
  };
}

describe("replayNotificationDeadLetter", () => {
  const now = new Date("2026-12-02T10:00:00.000Z");

  beforeEach(() => {
    vi.resetAllMocks();

    mocks.queueAdd.mockResolvedValue({});
    mocks.queueGetJob.mockResolvedValue(null);
    mocks.updateOne.mockResolvedValue({ modifiedCount: 1 });

    mocks.findById.mockReturnValue(createLeanQuery(createDeadLetter()));

    mocks.findOneAndUpdate.mockReturnValue(
      createLeanQuery({
        ...createDeadLetter(),
        replayCount: 0,
      }),
    );
  });

  it("claims an open record and queues a new delivery job", async () => {
    const result = await replayNotificationDeadLetter(
      "dead-letter-1",
      createQueue() as never,
      { now: () => now },
    );

    expect(mocks.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: "dead-letter-1",
        $or: expect.arrayContaining([
          { status: "open" },
          expect.objectContaining({ status: "replaying" }),
        ]),
      }),
      expect.objectContaining({
        $set: expect.objectContaining({
          status: "replaying",
        }),
      }),
      { returnDocument: "after" },
    );

    expect(mocks.queueAdd).toHaveBeenCalledWith(
      NOTIFICATION_JOB_NAMES.DELIVER,
      { notificationId: "notification-1" },
      expect.objectContaining({
        jobId: expect.stringMatching(/^notification-replay-dead-letter-1-1$/),
      }),
    );

    expect(result).toEqual({
      deadLetterId: "dead-letter-1",
      replayedJobId: expect.any(String),
      replayCount: 1,
    });
  });

  it("records the admin audit event atomically when replay is finalized", async () => {
    const actorId = "admin-123";

    await replayNotificationDeadLetter(
      "dead-letter-1",
      createQueue() as never,
      {
        now: () => now,
        actorId,
      },
    );

    expect(mocks.findOneAndUpdate).toHaveBeenCalledTimes(2);

    expect(mocks.findOneAndUpdate).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        _id: "dead-letter-1",
        status: "replaying",
        replayLeaseToken: expect.any(String),
      }),
      expect.objectContaining({
        $set: expect.objectContaining({
          status: "replayed",
          replayCount: 1,
          lastReplayedAt: now,
        }),
        $push: {
          auditHistory: {
            action: "replayed",
            actorId,
            performedAt: now,
          },
        },
        $unset: {
          replayLeaseToken: 1,
          replayLeaseExpiresAt: 1,
        },
      }),
      {
        returnDocument: "after",
      },
    );
  });

  it("retries an existing failed BullMQ job instead of adding a duplicate", async () => {
    const retry = vi.fn().mockResolvedValue(undefined);

    const existingJob = {
      getState: vi.fn().mockResolvedValue("failed"),
      retry,
    };

    mocks.queueGetJob.mockResolvedValue(existingJob);

    const queue = createQueue();

    const result = await replayNotificationDeadLetter(
      "dead-letter-1",
      queue as never,
      { now: () => now },
    );

    expect(mocks.queueGetJob).toHaveBeenCalledWith(
      "notification-replay-dead-letter-1-1",
    );

    expect(existingJob.getState).toHaveBeenCalled();

    expect(retry).toHaveBeenCalledWith("failed");

    expect(mocks.queueAdd).not.toHaveBeenCalled();

    expect(result).toEqual({
      deadLetterId: "dead-letter-1",
      replayedJobId: "notification-replay-dead-letter-1-1",
      replayCount: 1,
    });
  });

  it("rejects a missing dead-letter record", async () => {
    mocks.findById.mockReturnValue(createLeanQuery(null));

    await expect(
      replayNotificationDeadLetter("missing", createQueue() as never),
    ).rejects.toMatchObject({
      code: "DEAD_LETTER_NOT_FOUND",
    });

    expect(mocks.queueAdd).not.toHaveBeenCalled();
  });

  it("rejects records that have already been replayed", async () => {
    mocks.findById.mockReturnValue(
      createLeanQuery(createDeadLetter({ status: "replayed" })),
    );

    await expect(
      replayNotificationDeadLetter("dead-letter-1", createQueue() as never),
    ).rejects.toMatchObject({
      code: "DEAD_LETTER_NOT_REPLAYABLE",
    });

    expect(mocks.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it("rejects dismissed records", async () => {
    mocks.findById.mockReturnValue(
      createLeanQuery(createDeadLetter({ status: "dismissed" })),
    );

    await expect(
      replayNotificationDeadLetter("dead-letter-1", createQueue() as never),
    ).rejects.toMatchObject({
      code: "DEAD_LETTER_NOT_REPLAYABLE",
    });
  });

  it("rejects unsupported receipt-check jobs", async () => {
    mocks.findById.mockReturnValue(
      createLeanQuery(
        createDeadLetter({
          jobName: NOTIFICATION_JOB_NAMES.RECEIPT_CHECK,
        }),
      ),
    );

    await expect(
      replayNotificationDeadLetter("dead-letter-1", createQueue() as never),
    ).rejects.toMatchObject({
      code: "DEAD_LETTER_REPLAY_UNSUPPORTED",
    });

    expect(mocks.queueAdd).not.toHaveBeenCalled();
  });

  it("rejects a replay whose lease is still active", async () => {
    mocks.findById.mockReturnValue(
      createLeanQuery(
        createDeadLetter({
          status: "replaying",
          replayLeaseExpiresAt: new Date(now.getTime() + 10_000),
        }),
      ),
    );

    await expect(
      replayNotificationDeadLetter("dead-letter-1", createQueue() as never, {
        now: () => now,
      }),
    ).rejects.toMatchObject({
      code: "DEAD_LETTER_REPLAY_IN_PROGRESS",
    });

    expect(mocks.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it("reclaims an expired replay lease using the same job ID", async () => {
    const existingJobId = "notification-replay-dead-letter-1-1";

    mocks.findById.mockReturnValue(
      createLeanQuery(
        createDeadLetter({
          status: "replaying",
          replayLeaseExpiresAt: new Date(now.getTime() - 1_000),
          replayedJobId: existingJobId,
        }),
      ),
    );

    await replayNotificationDeadLetter(
      "dead-letter-1",
      createQueue() as never,
      { now: () => now },
    );

    expect(mocks.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: "dead-letter-1",
      }),
      expect.objectContaining({
        $set: expect.objectContaining({
          replayedJobId: existingJobId,
        }),
      }),
      { returnDocument: "after" },
    );

    expect(mocks.queueAdd).toHaveBeenCalledWith(
      NOTIFICATION_JOB_NAMES.DELIVER,
      { notificationId: "notification-1" },
      { jobId: existingJobId },
    );
  });

  it("restores open status when queue enqueue fails", async () => {
    mocks.queueAdd.mockRejectedValueOnce(new Error("Redis unavailable"));

    await expect(
      replayNotificationDeadLetter("dead-letter-1", createQueue() as never, {
        now: () => now,
      }),
    ).rejects.toThrow("Redis unavailable");

    expect(mocks.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: "dead-letter-1",
        status: "replaying",
      }),
      {
        $set: { status: "open" },
        $unset: {
          replayLeaseToken: 1,
          replayLeaseExpiresAt: 1,
        },
      },
    );
  });

  it("does not enqueue when another request wins the atomic claim", async () => {
    mocks.findOneAndUpdate.mockReturnValue(createLeanQuery(null));

    await expect(
      replayNotificationDeadLetter("dead-letter-1", createQueue() as never, {
        now: () => now,
      }),
    ).rejects.toBeInstanceOf(NotificationDeadLetterReplayError);

    expect(mocks.queueAdd).not.toHaveBeenCalled();
  });

  it("rejects an invalid lease duration", async () => {
    await expect(
      replayNotificationDeadLetter("dead-letter-1", createQueue() as never, {
        leaseDurationMs: 500,
      }),
    ).rejects.toThrow("INVALID_REPLAY_LEASE_DURATION");
  });
});
