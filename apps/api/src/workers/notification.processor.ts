import { UnrecoverableError, type Job } from "bullmq";

import { NotificationModel } from "../notifications/models/notification";
import {
  processNotificationDelivery,
  type NotificationDeliveryHandler,
} from "../notifications/services/notification-delivery.service";
import { reconcileNotificationReceipts } from "../notifications/services/notification-receipt.service";
import type { NotificationJobData } from "../queues/notification.queue";
import { NOTIFICATION_JOB_NAMES } from "../queues/queue.constants";

export type ScheduleReceiptCheck = (
  notificationId: string,
  checkAttempt: number,
  delay: number,
) => Promise<void>;

const INITIAL_RECEIPT_CHECK_DELAY_MS = 15 * 60 * 1000;

export function createNotificationProcessor(
  deliver: NotificationDeliveryHandler,
  scheduleReceiptCheck: ScheduleReceiptCheck,
) {
  return async (job: Job<NotificationJobData>): Promise<void> => {
    const { notificationId } = job.data;

    if (job.name === NOTIFICATION_JOB_NAMES.DELIVER) {
      const result = await processNotificationDelivery(
        notificationId,
        {
          attemptsMade: job.attemptsMade,
          attempts: job.opts.attempts ?? 1,
        },
        deliver,
      );

      console.log(`[Notification Processor] ${notificationId}: ${result}`);

      if (
        result === "failed" ||
        result === "accepted" ||
        result === "already_processed"
      ) {
        const notification = await NotificationModel.findOne({
          id: notificationId,
        })
          .select("+deliveryStatus providerTickets")
          .lean();

        const hasPendingTickets =
          notification?.providerTickets?.some(
            (ticket) => ticket.status === "pending",
          ) ?? false;

        const expectedStatus = result === "failed" ? "failed" : "accepted";

        if (
          notification?.deliveryStatus === expectedStatus &&
          hasPendingTickets
        ) {
          await scheduleReceiptCheck(
            notificationId,
            0,
            INITIAL_RECEIPT_CHECK_DELAY_MS,
          );
        }
      }

      if (result === "failed") {
        throw new UnrecoverableError(
          `NOTIFICATION_DELIVERY_TERMINAL_FAILURE: ${notificationId}`,
        );
      }

      return;
    }

    if (job.name === NOTIFICATION_JOB_NAMES.RECEIPT_CHECK) {
      const result = await reconcileNotificationReceipts(notificationId, {
        checkAttempt: job.data.checkAttempt ?? 0,
        scheduleNextCheck: scheduleReceiptCheck,
      });

      console.log(
        `[Notification Receipt Processor] ${notificationId}:`,
        result,
      );

      return;
    }

    throw new Error(`UNSUPPORTED_NOTIFICATION_JOB: ${job.name}`);
  };
}
