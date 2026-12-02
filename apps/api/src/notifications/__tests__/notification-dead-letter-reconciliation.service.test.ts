import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Queue } from "bullmq";
import type { NotificationJobData } from "../../queues/notification.queue";
import { reconcileFailedNotificationJobs } from "../services/notification-dead-letter-reconciliation.service";

const mocks = vi.hoisted(() => ({
  recordNotificationDeadLetter: vi.fn(),
}));

vi.mock("../services/notification-dead-letter.service", () => ({
  recordNotificationDeadLetter: mocks.recordNotificationDeadLetter,
}));

function createFailedJob(options: {
  id?: string;
  attemptsMade: number;
  attempts?: number;
  name?: string;
  notificationId?: string;
  failedReason?: string;
}) {
  return {
    id:
      options.id === undefined && "id" in options
        ? undefined
        : (options.id ?? "job-1"),
    name: options.name ?? "notification.deliver",
    data: {
      notificationId: options.notificationId ?? "notification-1",
    },
    attemptsMade: options.attemptsMade,
    opts: {
      attempts: options.attempts ?? 5,
    },
    failedReason: options.failedReason ?? "Redis unavailable",
    finishedOn: 1_800_000_000_000,
  };
}

describe("reconcileFailedNotificationJobs", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.recordNotificationDeadLetter.mockResolvedValue(undefined);
  });

  it("records jobs that exhausted all attempts", async () => {
    const job = createFailedJob({
      attemptsMade: 5,
      attempts: 5,
    });

    const queue = {
      name: "notifications",
      getFailed: vi.fn().mockResolvedValue([job]),
    } as unknown as Queue<NotificationJobData>;

    const result = await reconcileFailedNotificationJobs(queue);

    expect(queue.getFailed).toHaveBeenCalledWith(0, 99);
    expect(mocks.recordNotificationDeadLetter).toHaveBeenCalledWith({
      jobId: "job-1",
      queueName: "notifications",
      jobName: "notification.deliver",
      notificationId: "notification-1",
      attemptsMade: 5,
      maxAttempts: 5,
      failedReason: "Redis unavailable",
      failedAt: new Date(1_800_000_000_000),
    });
    expect(result).toEqual({
      scanned: 1,
      recorded: 1,
    });
  });

  it("does not record jobs that still have retries remaining", async () => {
    const job = createFailedJob({
      attemptsMade: 2,
      attempts: 5,
    });

    const queue = {
      name: "notifications",
      getFailed: vi.fn().mockResolvedValue([job]),
    } as unknown as Queue<NotificationJobData>;

    const result = await reconcileFailedNotificationJobs(queue);

    expect(mocks.recordNotificationDeadLetter).not.toHaveBeenCalled();
    expect(result).toEqual({
      scanned: 1,
      recorded: 0,
    });
  });

  it("records permanent delivery failures before exhausting all attempts", async () => {
    const job = createFailedJob({
      attemptsMade: 1,
      attempts: 5,
      failedReason: "NOTIFICATION_DELIVERY_TERMINAL_FAILURE: notification-1",
    });

    const queue = {
      name: "notifications",
      getFailed: vi.fn().mockResolvedValue([job]),
    } as unknown as Queue<NotificationJobData>;

    const result = await reconcileFailedNotificationJobs(queue);

    expect(mocks.recordNotificationDeadLetter).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: "job-1",
        notificationId: "notification-1",
        attemptsMade: 1,
        maxAttempts: 5,
        failedReason: "NOTIFICATION_DELIVERY_TERMINAL_FAILURE: notification-1",
      }),
    );

    expect(result).toEqual({
      scanned: 1,
      recorded: 1,
    });
  });

  it("skips jobs without an ID", async () => {
    const job = createFailedJob({
      id: undefined,
      attemptsMade: 5,
    });

    const queue = {
      name: "notifications",
      getFailed: vi.fn().mockResolvedValue([job]),
    } as unknown as Queue<NotificationJobData>;

    const result = await reconcileFailedNotificationJobs(queue);

    expect(mocks.recordNotificationDeadLetter).not.toHaveBeenCalled();
    expect(result.recorded).toBe(0);
  });

  it("uses a fallback failure reason when BullMQ has none", async () => {
    const job = {
      ...createFailedJob({ attemptsMade: 5 }),
      failedReason: "",
    };

    const queue = {
      name: "notifications",
      getFailed: vi.fn().mockResolvedValue([job]),
    } as unknown as Queue<NotificationJobData>;

    await reconcileFailedNotificationJobs(queue);

    expect(
      mocks.recordNotificationDeadLetter.mock.calls[0]?.[0].failedReason,
    ).toBe("Unknown BullMQ failure");
  });

  it("propagates queue read errors", async () => {
    const queue = {
      name: "notifications",
      getFailed: vi.fn().mockRejectedValue(new Error("Redis unavailable")),
    } as unknown as Queue<NotificationJobData>;

    await expect(reconcileFailedNotificationJobs(queue)).rejects.toThrow(
      "Redis unavailable",
    );
  });

  it("propagates DLQ persistence errors so the next sweep can retry", async () => {
    const job = createFailedJob({ attemptsMade: 5 });

    mocks.recordNotificationDeadLetter.mockRejectedValueOnce(
      new Error("MongoDB unavailable"),
    );

    const queue = {
      name: "notifications",
      getFailed: vi.fn().mockResolvedValue([job]),
    } as unknown as Queue<NotificationJobData>;

    await expect(reconcileFailedNotificationJobs(queue)).rejects.toThrow(
      "MongoDB unavailable",
    );
  });

  it("supports a custom batch size", async () => {
    const queue = {
      name: "notifications",
      getFailed: vi.fn().mockResolvedValue([]),
    } as unknown as Queue<NotificationJobData>;

    await reconcileFailedNotificationJobs(queue, 25);

    expect(queue.getFailed).toHaveBeenCalledWith(0, 24);
  });

  it("scans multiple pages of failed jobs", async () => {
    const firstPage = Array.from({ length: 2 }, (_, index) =>
      createFailedJob({
        id: `job-${index}`,
        attemptsMade: 5,
      }),
    );

    const secondPage = [
      createFailedJob({
        id: "job-3",
        attemptsMade: 5,
      }),
    ];

    const queue = {
      name: "notifications",
      getFailed: vi
        .fn()
        .mockResolvedValueOnce(firstPage)
        .mockResolvedValueOnce(secondPage),
    } as unknown as Queue<NotificationJobData>;

    const result = await reconcileFailedNotificationJobs(queue, 2);

    expect(queue.getFailed).toHaveBeenNthCalledWith(1, 0, 1);
    expect(queue.getFailed).toHaveBeenNthCalledWith(2, 2, 3);
    expect(result).toEqual({
      scanned: 3,
      recorded: 3,
    });
  });
});
