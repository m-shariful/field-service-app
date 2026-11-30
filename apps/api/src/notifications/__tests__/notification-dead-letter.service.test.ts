import { beforeEach, describe, expect, it, vi } from "vitest";

import { recordNotificationDeadLetter } from "../services/notification-dead-letter.service";

const mocks = vi.hoisted(() => ({
  findOneAndUpdate: vi.fn(),
}));

vi.mock("../models/notification-dead-letter", () => ({
  NotificationDeadLetterModel: {
    findOneAndUpdate: mocks.findOneAndUpdate,
  },
}));

describe("notification dead-letter service", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.findOneAndUpdate.mockResolvedValue({});
  });

  it("persists terminal failure metadata using an idempotent upsert", async () => {
    const failedAt = new Date();

    await recordNotificationDeadLetter({
      jobId: "job-1",
      queueName: "notifications",
      jobName: "notification.deliver",
      notificationId: "notification-1",
      attemptsMade: 5,
      maxAttempts: 5,
      failedReason: "Redis unavailable",
      failedAt,
    });

    expect(mocks.findOneAndUpdate).toHaveBeenCalledWith(
      { jobId: "job-1" },
      {
        $setOnInsert: {
          jobId: "job-1",
          queueName: "notifications",
          jobName: "notification.deliver",
          notificationId: "notification-1",
          attemptsMade: 5,
          maxAttempts: 5,
          failedReason: "Redis unavailable",
          failedAt,
          status: "open",
          replayCount: 0,
        },
      },
      {
        upsert: true,
        returnDocument: "after",
        runValidators: true,
        setDefaultsOnInsert: true,
      },
    );
  });

  it("truncates excessively long failure reasons", async () => {
    const failedReason = "x".repeat(3000);

    await recordNotificationDeadLetter({
      jobId: "job-2",
      queueName: "notifications",
      jobName: "notification.deliver",
      attemptsMade: 5,
      maxAttempts: 5,
      failedReason,
    });

    const update = mocks.findOneAndUpdate.mock.calls[0]?.[1];

    expect(update?.$setOnInsert.failedReason).toHaveLength(2000);
  });

  it("normalizes missing notification IDs", async () => {
    await recordNotificationDeadLetter({
      jobId: "job-3",
      queueName: "notifications",
      jobName: "notification.receipt-check",
      attemptsMade: 5,
      maxAttempts: 5,
      failedReason: "Receipt service unavailable",
    });

    const update = mocks.findOneAndUpdate.mock.calls[0]?.[1];

    expect(update?.$setOnInsert.notificationId).toBeNull();
  });

  it("propagates persistence errors", async () => {
    mocks.findOneAndUpdate.mockRejectedValueOnce(
      new Error("MongoDB unavailable"),
    );

    await expect(
      recordNotificationDeadLetter({
        jobId: "job-4",
        queueName: "notifications",
        jobName: "notification.deliver",
        attemptsMade: 5,
        maxAttempts: 5,
        failedReason: "Worker failure",
      }),
    ).rejects.toThrow("MongoDB unavailable");
  });
});
