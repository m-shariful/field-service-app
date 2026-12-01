import { describe, expect, it } from "vitest";

import { NotificationModel } from "../models/notification";
import {
  processNotificationDelivery,
  type NotificationDeliveryResult,
} from "../services/notification-delivery.service";

const integrationEnabled =
  process.env.RUN_NOTIFICATION_INTEGRATION_TESTS === "true";

describe.skipIf(!integrationEnabled)(
  "notification processing lease recovery integration",
  () => {
    it("recovers an expired processing lease and prevents a stale worker from overwriting the result", async () => {
      const notificationId = crypto.randomUUID();

      await NotificationModel.create({
        id: notificationId,
        userId: "lease-recovery-user",
        type: "JOB_STATUS_CHANGED",
        title: "Job updated",
        body: "Your job status has changed.",
      });

      let releaseFirstDelivery!: (result: NotificationDeliveryResult) => void;

      let notifyFirstDeliveryStarted!: () => void;

      const firstDeliveryStarted = new Promise<void>((resolve) => {
        notifyFirstDeliveryStarted = resolve;
      });

      const firstDeliveryGate = new Promise<NotificationDeliveryResult>(
        (resolve) => {
          releaseFirstDelivery = resolve;
        },
      );

      // Simulate a worker that has claimed the notification
      // but becomes unresponsive while the delivery is running.
      const staleWorkerPromise = processNotificationDelivery(
        notificationId,
        {
          attemptsMade: 0,
          attempts: 3,
        },
        async () => {
          notifyFirstDeliveryStarted();
          return firstDeliveryGate;
        },
        {
          leaseDurationMs: 1_000,
        },
      );

      await firstDeliveryStarted;

      const processing = await NotificationModel.findOne({
        id: notificationId,
      })
        .select(
          "+deliveryStatus +deliveryAttempts +processingLeaseToken +processingLeaseExpiresAt",
        )
        .lean();

      expect(processing?.deliveryStatus).toBe("processing");
      expect(processing?.processingLeaseToken).toBeDefined();

      // Simulate the worker crash: its processing lease expires.
      await NotificationModel.updateOne(
        {
          id: notificationId,
          deliveryStatus: "processing",
        },
        {
          $set: {
            processingLeaseExpiresAt: new Date(Date.now() - 1_000),
          },
        },
      );

      // A replacement worker claims the expired notification.
      const recoveredResult = await processNotificationDelivery(
        notificationId,
        {
          attemptsMade: 1,
          attempts: 3,
        },
        async () => ({
          status: "accepted",
        }),
        {
          leaseDurationMs: 1_000,
        },
      );

      expect(recoveredResult).toBe("accepted");

      // The old worker eventually resumes with a stale lease.
      // It must not overwrite the recovered result.
      releaseFirstDelivery({
        status: "accepted",
      });

      await expect(staleWorkerPromise).rejects.toThrow(
        "NOTIFICATION_PROCESSING_LEASE_LOST",
      );

      const recoveredNotification = await NotificationModel.findOne({
        id: notificationId,
      })
        .select(
          "+deliveryStatus +deliveryAttempts +processingLeaseToken +processingLeaseExpiresAt +lastDeliveryError",
        )
        .lean();

      expect(recoveredNotification?.deliveryStatus).toBe("accepted");
      expect(recoveredNotification?.deliveryAttempts).toBe(2);

      expect(recoveredNotification?.processingLeaseToken).toBeUndefined();

      expect(recoveredNotification?.processingLeaseExpiresAt).toBeUndefined();

      expect(recoveredNotification?.lastDeliveryError).toBeNull();
    }, 15_000);
  },
);
