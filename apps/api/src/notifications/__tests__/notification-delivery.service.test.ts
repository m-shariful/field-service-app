import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  NotificationProcessingInProgressError,
  PermanentNotificationDeliveryError,
  processNotificationDelivery,
} from "../services/notification-delivery.service";

import { randomUUID } from "node:crypto";
import { JobModel } from "../../models/job";
import { NotificationModel } from "../models/notification";

async function createQueuedNotification() {
  const jobId = randomUUID();
  const scheduledAt = new Date(Date.now() + 60_000).toISOString();

  await JobModel.create({
    id: jobId,
    userId: "user-1",
    title: "Test job",
    scheduledAt,
    location: "Test location",
    status: "scheduled",
    priority: "medium",
  });

  return NotificationModel.create({
    id: randomUUID(),
    userId: "user-1",
    type: "JOB_REMINDER",
    title: "Job reminder",
    body: "Your job is scheduled.",
    jobId,
    data: {
      jobId,
      scheduledAt,
    },
    deliveryStatus: "queued",
  });
}

const job = {
  attemptsMade: 0,
  attempts: 5,
};

describe("notification delivery lifecycle", () => {
  beforeAll(async () => {
    await NotificationModel.init();
  });

  it("accepts a notification and stores provider ticket IDs", async () => {
    const notification = await createQueuedNotification();

    const deliver = vi.fn().mockResolvedValue({
      status: "accepted",
      providerTicketIds: ["ticket-1"],
    });

    const result = await processNotificationDelivery(
      notification.id,
      job,
      deliver,
    );

    expect(result).toBe("accepted");
    expect(deliver).toHaveBeenCalledOnce();

    const stored = await NotificationModel.findOne({
      id: notification.id,
    })
      .select(
        "+deliveryStatus +deliveryAttempts +acceptedAt +providerTicketIds",
      )
      .lean();

    expect(stored?.deliveryStatus).toBe("accepted");
    expect(stored?.deliveryAttempts).toBe(1);
    expect(stored?.providerTicketIds).toEqual(["ticket-1"]);
    expect(stored?.acceptedAt).toBeInstanceOf(Date);
  });

  it("requeues a retryable failure", async () => {
    const notification = await createQueuedNotification();

    const deliver = vi
      .fn()
      .mockRejectedValue(new Error("Temporary provider failure"));

    await expect(
      processNotificationDelivery(notification.id, job, deliver),
    ).rejects.toThrow("Temporary provider failure");

    const stored = await NotificationModel.findOne({
      id: notification.id,
    })
      .select("+deliveryStatus +processingLeaseToken")
      .lean();

    expect(stored?.deliveryStatus).toBe("queued");
    expect(stored?.processingLeaseToken).toBeUndefined();
  });

  it("marks the notification failed after the final attempt", async () => {
    const notification = await createQueuedNotification();

    const deliver = vi
      .fn()
      .mockRejectedValue(new Error("Provider unavailable"));

    const result = await processNotificationDelivery(
      notification.id,
      {
        attemptsMade: 4,
        attempts: 5,
      },
      deliver,
    );

    expect(result).toBe("failed");

    const stored = await NotificationModel.findOne({
      id: notification.id,
    })
      .select("+deliveryStatus +lastDeliveryError")
      .lean();

    expect(stored?.deliveryStatus).toBe("failed");
    expect(stored?.lastDeliveryError).toBe("Provider unavailable");
  });

  it("does not retry permanent delivery failures", async () => {
    const notification = await createQueuedNotification();

    const deliver = vi
      .fn()
      .mockRejectedValue(
        new PermanentNotificationDeliveryError("Invalid payload"),
      );

    const result = await processNotificationDelivery(
      notification.id,
      job,
      deliver,
    );

    expect(result).toBe("failed");
    expect(deliver).toHaveBeenCalledOnce();
  });

  it("does not send an already accepted notification again", async () => {
    const notification = await createQueuedNotification();

    const deliver = vi.fn().mockResolvedValue({
      status: "accepted",
      providerTicketIds: ["ticket-1"],
    });

    await processNotificationDelivery(notification.id, job, deliver);

    const duplicateResult = await processNotificationDelivery(
      notification.id,
      job,
      deliver,
    );

    expect(duplicateResult).toBe("already_processed");
    expect(deliver).toHaveBeenCalledOnce();
  });

  it("does not allow a second worker to claim an active notification", async () => {
    const notification = await createQueuedNotification();

    let releaseDelivery!: () => void;

    const deliver = vi.fn(
      () =>
        new Promise<{
          status: "accepted";
          providerTicketIds: string[];
        }>((resolve) => {
          releaseDelivery = () =>
            resolve({
              status: "accepted",
              providerTicketIds: ["ticket-1"],
            });
        }),
    );

    const firstWorker = processNotificationDelivery(
      notification.id,
      job,
      deliver,
    );

    await vi.waitFor(async () => {
      const stored = await NotificationModel.findOne({
        id: notification.id,
      })
        .select("+deliveryStatus")
        .lean();

      expect(stored?.deliveryStatus).toBe("processing");
    });

    await expect(
      processNotificationDelivery(notification.id, job, deliver),
    ).rejects.toBeInstanceOf(NotificationProcessingInProgressError);

    releaseDelivery();
    await firstWorker;

    expect(deliver).toHaveBeenCalledOnce();
  });

  it("renews the processing lease while delivery is still running", async () => {
    const notification = await createQueuedNotification();

    let releaseDelivery!: () => void;

    const deliver = vi.fn(
      (_notification, _context) =>
        new Promise<{
          status: "accepted";
          providerTicketIds: string[];
        }>((resolve) => {
          releaseDelivery = () =>
            resolve({
              status: "accepted",
              providerTicketIds: ["ticket-heartbeat"],
            });
        }),
    );

    const firstWorker = processNotificationDelivery(
      notification.id,
      job,
      deliver,
      {
        leaseDurationMs: 1_500,
        heartbeatIntervalMs: 200,
      },
    );

    try {
      await vi.waitFor(async () => {
        expect(deliver).toHaveBeenCalledOnce();
        expect(releaseDelivery).toBeTypeOf("function");
      });

      const initial = await NotificationModel.findOne({
        id: notification.id,
      })
        .select("+processingLeaseExpiresAt")
        .lean();

      const initialExpiry = initial?.processingLeaseExpiresAt?.getTime();

      expect(initialExpiry).toBeDefined();

      // Keep delivery running beyond the original lease duration.
      await new Promise((resolve) => setTimeout(resolve, 1_800));

      const renewed = await NotificationModel.findOne({
        id: notification.id,
      })
        .select("+deliveryStatus +processingLeaseExpiresAt")
        .lean();

      expect(renewed?.deliveryStatus).toBe("processing");
      expect(renewed?.processingLeaseExpiresAt?.getTime()).toBeGreaterThan(
        initialExpiry!,
      );
      expect(renewed?.processingLeaseExpiresAt?.getTime()).toBeGreaterThan(
        Date.now(),
      );

      await expect(
        processNotificationDelivery(notification.id, job, deliver),
      ).rejects.toBeInstanceOf(NotificationProcessingInProgressError);
    } finally {
      releaseDelivery?.();
      await firstWorker;
    }
  });

  it("aborts delivery when another worker takes over the processing lease", async () => {
    const notification = await createQueuedNotification();

    let deliveryStarted!: () => void;

    const started = new Promise<void>((resolve) => {
      deliveryStarted = resolve;
    });

    const deliver = vi.fn(
      (_notification, context) =>
        new Promise<{
          status: "accepted";
          providerTicketIds: string[];
        }>((_resolve, reject) => {
          deliveryStarted();

          context.signal.addEventListener(
            "abort",
            () => {
              reject(context.signal.reason);
            },
            { once: true },
          );
        }),
    );

    const firstWorker = processNotificationDelivery(
      notification.id,
      job,
      deliver,
      {
        leaseDurationMs: 2_000,
        heartbeatIntervalMs: 200,
      },
    );

    await started;

    // Simulate another worker taking ownership of the notification.
    await NotificationModel.updateOne(
      {
        id: notification.id,
      },
      {
        $set: {
          processingLeaseToken: "replacement-worker-token",
          processingLeaseExpiresAt: new Date(Date.now() + 30_000),
        },
      },
    );

    await expect(firstWorker).rejects.toThrow(
      "NOTIFICATION_PROCESSING_LEASE_LOST",
    );

    const stored = await NotificationModel.findOne({
      id: notification.id,
    })
      .select("+deliveryStatus +processingLeaseToken +processingLeaseExpiresAt")
      .lean();

    // The old worker must not release or overwrite the replacement lease.
    expect(stored?.deliveryStatus).toBe("processing");
    expect(stored?.processingLeaseToken).toBe("replacement-worker-token");
    expect(stored?.processingLeaseExpiresAt?.getTime()).toBeGreaterThan(
      Date.now(),
    );
  });

  it("recovers an expired processing lease", async () => {
    const notification = await createQueuedNotification();

    await NotificationModel.updateOne(
      { id: notification.id },
      {
        $set: {
          deliveryStatus: "processing",
          processingLeaseToken: "expired-token",
          processingLeaseExpiresAt: new Date(Date.now() - 60_000),
        },
      },
    );

    const deliver = vi.fn().mockResolvedValue({
      status: "accepted",
      providerTicketIds: ["ticket-recovered"],
    });

    const result = await processNotificationDelivery(
      notification.id,
      job,
      deliver,
    );

    expect(result).toBe("accepted");
    expect(deliver).toHaveBeenCalledOnce();
  });

  it("preserves accepted batch checkpoints and exposes them on retry", async () => {
    const notification = await createQueuedNotification();

    const acceptedTicket = {
      ticketId: "ticket-checkpoint-1",
      deviceToken: "ExpoPushToken[device-1]",
      status: "pending" as const,
    };

    const deliver = vi
      .fn()
      .mockImplementationOnce(async (_notification, context) => {
        await context.checkpoint([acceptedTicket]);
        throw new Error("Temporary failure on the next batch");
      })
      .mockImplementationOnce(async (_notification, context) => {
        expect(context.acceptedDeviceTokens).toContain(
          "ExpoPushToken[device-1]",
        );

        return { status: "accepted" as const };
      });

    await expect(
      processNotificationDelivery(notification.id, job, deliver),
    ).rejects.toThrow("Temporary failure on the next batch");

    const afterFirstAttempt = await NotificationModel.findOne({
      id: notification.id,
    })
      .select("+deliveryStatus +providerTickets +providerTicketIds")
      .lean();

    expect(afterFirstAttempt?.deliveryStatus).toBe("queued");
    expect(afterFirstAttempt?.providerTickets).toHaveLength(1);
    expect(afterFirstAttempt?.providerTicketIds).toContain(
      "ticket-checkpoint-1",
    );

    const retryResult = await processNotificationDelivery(
      notification.id,
      job,
      deliver,
    );

    expect(retryResult).toBe("accepted");
    expect(deliver).toHaveBeenCalledTimes(2);

    const afterRetry = await NotificationModel.findOne({
      id: notification.id,
    })
      .select("+deliveryStatus +providerTickets +providerTicketIds")
      .lean();

    expect(afterRetry?.deliveryStatus).toBe("accepted");
    expect(afterRetry?.providerTickets).toHaveLength(1);
    expect(afterRetry?.providerTicketIds).toEqual(["ticket-checkpoint-1"]);
  });

  it("skips a reminder when its job has already been completed", async () => {
    const jobId = randomUUID();
    const scheduledAt = new Date(Date.now() + 60_000).toISOString();

    await JobModel.create({
      id: jobId,
      userId: "user-1",
      title: "Completed job",
      scheduledAt,
      location: "Test location",
      status: "completed",
      priority: "medium",
    });

    const notification = await NotificationModel.create({
      id: randomUUID(),
      userId: "user-1",
      type: "JOB_REMINDER",
      title: "Job reminder",
      body: "Your job is scheduled.",
      jobId,
      data: { jobId, scheduledAt },
      deliveryStatus: "queued",
    });

    const deliver = vi.fn();

    const result = await processNotificationDelivery(
      notification.id,
      job,
      deliver,
    );

    expect(result).toBe("skipped");
    expect(deliver).not.toHaveBeenCalled();

    const stored = await NotificationModel.findOne({
      id: notification.id,
    })
      .select("+deliveryStatus")
      .lean();

    expect(stored?.deliveryStatus).toBe("skipped");
  });

  it("skips a reminder when the job schedule has changed", async () => {
    const jobId = randomUUID();
    const originalScheduledAt = new Date(Date.now() + 60_000).toISOString();

    await JobModel.create({
      id: jobId,
      userId: "user-1",
      title: "Rescheduled job",
      scheduledAt: new Date(Date.now() + 120_000).toISOString(),
      location: "Test location",
      status: "scheduled",
      priority: "medium",
    });

    const notification = await NotificationModel.create({
      id: randomUUID(),
      userId: "user-1",
      type: "JOB_REMINDER",
      title: "Job reminder",
      body: "Your job is scheduled.",
      jobId,
      data: {
        jobId,
        scheduledAt: originalScheduledAt,
      },
      deliveryStatus: "queued",
    });

    const deliver = vi.fn();

    const result = await processNotificationDelivery(
      notification.id,
      job,
      deliver,
    );

    expect(result).toBe("skipped");
    expect(deliver).not.toHaveBeenCalled();
  });

  it("fails closed when processing lease renewal fails", async () => {
    const notification = await createQueuedNotification();

    const updateSpy = vi
      .spyOn(NotificationModel, "updateOne")
      .mockRejectedValue(new Error("MongoDB renewal unavailable"));

    const deliver = vi.fn(
      (_notification, context) =>
        new Promise<{
          status: "accepted";
          providerTicketIds: string[];
        }>((_resolve, reject) => {
          context.signal.addEventListener(
            "abort",
            () => reject(context.signal.reason),
            { once: true },
          );
        }),
    );

    try {
      const delivery = processNotificationDelivery(
        notification.id,
        job,
        deliver,
        {
          leaseDurationMs: 1_500,
          heartbeatIntervalMs: 200,
        },
      );

      await vi.waitFor(() => {
        expect(deliver).toHaveBeenCalledOnce();
      });

      await expect(delivery).rejects.toThrow(
        "NOTIFICATION_PROCESSING_LEASE_RENEWAL_FAILED",
      );

      expect(updateSpy).toHaveBeenCalled();
    } finally {
      updateSpy.mockRestore();
    }

    const stored = await NotificationModel.findOne({
      id: notification.id,
    })
      .select("+deliveryStatus +processingLeaseToken")
      .lean();

    // Failed renewal must not allow the old worker to release its lease.
    expect(stored?.deliveryStatus).toBe("processing");
    expect(stored?.processingLeaseToken).toBeDefined();
  });

  it("does not retry a notification when its receipt becomes unavailable", async () => {
    const notification = await createQueuedNotification();

    await NotificationModel.updateOne(
      { id: notification.id },
      { $set: { deliveryStatus: "receipt_unavailable" } },
    );

    const deliver = vi.fn();

    const result = await processNotificationDelivery(
      notification.id,
      job,
      deliver,
    );

    expect(result).toBe("already_processed");
    expect(deliver).not.toHaveBeenCalled();
  });
});
