import { NotificationModel } from "../models/notification";
import {
  getExpoPushReceipts,
  type ExpoPushReceipt,
} from "./expo-receipt.service";
import { deactivateDeviceToken } from "./notification.service";

const RECEIPT_RETRY_DELAY_MS = 15 * 60 * 1000; // 15 minutes
// const MAX_RECEIPT_CHECK_ATTEMPTS = 8; // 2 hours (8 * 15 minutes)
const MAX_RECEIPT_CHECK_ATTEMPTS = 96; // 24 hours (96 * 15 minutes)

interface ProviderTicket {
  ticketId: string;
  deviceToken: string;
  status: "pending" | "ok" | "error" | "unavailable";
  errorCode?: string | null;
  errorMessage?: string | null;
  receiptCheckedAt?: Date | null;
}

interface ReconcileOptions {
  checkAttempt: number;
  scheduleNextCheck: (
    notificationId: string,
    checkAttempt: number,
    delay: number,
  ) => Promise<void>;
}

export interface ReceiptReconciliationResult {
  status:
    | "receipt_confirmed"
    | "partially_failed"
    | "failed"
    | "pending"
    | "already_processed"
    | "receipt_unavailable";
  checked: number;
  pending: number;
}

function getNotificationStatus(
  tickets: ProviderTicket[],
):
  | "receipt_confirmed"
  | "partially_failed"
  | "failed"
  | "pending"
  | "receipt_unavailable" {
  if (tickets.length === 0) {
    return "pending";
  }

  if (tickets.some((ticket) => ticket.status === "pending")) {
    return "pending";
  }

  const successfulCount = tickets.filter(
    (ticket) => ticket.status === "ok",
  ).length;

  const failedCount = tickets.filter(
    (ticket) => ticket.status === "error",
  ).length;

  const unavailableCount = tickets.filter(
    (ticket) => ticket.status === "unavailable",
  ).length;

  if (successfulCount === tickets.length) {
    return "receipt_confirmed";
  }

  if (successfulCount > 0) {
    return "partially_failed";
  }

  if (unavailableCount > 0 && failedCount === 0) {
    return "receipt_unavailable";
  }

  return "failed";
}

export async function reconcileNotificationReceipts(
  notificationId: string,
  options: ReconcileOptions,
): Promise<ReceiptReconciliationResult> {
  // const notification = await NotificationModel.findById(notificationId);
  const notification = await NotificationModel.findOne({
    id: notificationId,
  })
    .select("+deliveryStatus +providerTickets +userId")
    .exec();

  if (!notification) {
    throw new Error(`Notification ${notificationId} was not found.`);
  }

  const tickets = notification.providerTickets as ProviderTicket[];

  const pendingTickets = tickets.filter(
    (ticket) => ticket.status === "pending",
  );

  if (pendingTickets.length === 0) {
    return {
      status: "already_processed",
      checked: 0,
      pending: 0,
    };
  }

  const ticketIds = pendingTickets.map((ticket) => ticket.ticketId);

  const receipts = await getExpoPushReceipts(ticketIds);

  let checked = 0;

  for (const ticket of pendingTickets) {
    const receipt: ExpoPushReceipt | undefined = receipts[ticket.ticketId];

    // Expo has not generated this receipt yet.
    // Keep the ticket pending and check again later.
    if (!receipt) {
      continue;
    }

    const receiptCheckedAt = new Date();

    if (receipt.status === "ok") {
      await NotificationModel.updateOne(
        {
          id: notificationId,
          "providerTickets.ticketId": ticket.ticketId,
          "providerTickets.status": "pending",
        },
        {
          $set: {
            "providerTickets.$.status": "ok",
            "providerTickets.$.receiptCheckedAt": receiptCheckedAt,
            "providerTickets.$.errorCode": null,
            "providerTickets.$.errorMessage": null,
          },
        },
      );

      checked += 1;
      continue;
    }

    const errorCode = receipt.details?.error ?? "EXPO_RECEIPT_ERROR";

    await NotificationModel.updateOne(
      {
        id: notificationId,
        "providerTickets.ticketId": ticket.ticketId,
        "providerTickets.status": "pending",
      },
      {
        $set: {
          "providerTickets.$.status": "error",
          "providerTickets.$.receiptCheckedAt": receiptCheckedAt,
          "providerTickets.$.errorCode": errorCode,
          "providerTickets.$.errorMessage":
            receipt.message ?? "Expo reported a receipt error.",
        },
      },
    );

    if (errorCode === "DeviceNotRegistered") {
      await deactivateDeviceToken(
        notification.userId.toString(),
        ticket.deviceToken,
      );
    }

    checked += 1;
  }

  // Reload to derive the final status from persisted ticket states.
  // const updatedNotification = await NotificationModel.findById(notificationId);
  const updatedNotification = await NotificationModel.findOne({
    id: notificationId,
  })
    .select("+deliveryStatus +providerTickets")
    .exec();

  if (!updatedNotification) {
    throw new Error(
      `Notification ${notificationId} disappeared during reconciliation.`,
    );
  }

  const updatedTickets =
    updatedNotification.providerTickets as ProviderTicket[];

  const pendingCount = updatedTickets.filter(
    (ticket) => ticket.status === "pending",
  ).length;

  const finalStatus = getNotificationStatus(updatedTickets);

  if (finalStatus !== "pending") {
    await NotificationModel.updateOne(
      {
        id: notificationId,
        deliveryStatus: "accepted",
      },
      {
        $set: {
          deliveryStatus: finalStatus,
        },
      },
    );

    // } else if (
    //   pendingCount > 0 &&
    //   options.checkAttempt < MAX_RECEIPT_CHECK_ATTEMPTS
    // ) {
    //   await options.scheduleNextCheck(
    //     notificationId,
    //     options.checkAttempt + 1,
    //     RECEIPT_RETRY_DELAY_MS,
    //   );
    // }
  } else if (pendingCount > 0) {
    const nextAttempt = options.checkAttempt + 1;

    if (nextAttempt < MAX_RECEIPT_CHECK_ATTEMPTS) {
      await options.scheduleNextCheck(
        notificationId,
        nextAttempt,
        RECEIPT_RETRY_DELAY_MS,
      );
    } else {
      const receiptCheckedAt = new Date();

      await NotificationModel.updateOne(
        {
          id: notificationId,
        },
        {
          $set: {
            "providerTickets.$[ticket].status": "unavailable",
            "providerTickets.$[ticket].receiptCheckedAt": receiptCheckedAt,
            "providerTickets.$[ticket].errorCode": "EXPO_RECEIPT_UNAVAILABLE",
            "providerTickets.$[ticket].errorMessage":
              "Expo receipt was not available within the reconciliation window.",
          },
        },
        {
          arrayFilters: [
            {
              "ticket.status": "pending",
            },
          ],
        },
      );

      const finalStatus = getNotificationStatus(
        updatedTickets.map((ticket) =>
          ticket.status === "pending"
            ? {
                ...ticket,
                status: "unavailable" as const,
                errorCode: "EXPO_RECEIPT_UNAVAILABLE",
                errorMessage:
                  "Expo receipt was not available within the reconciliation window.",
                receiptCheckedAt,
              }
            : ticket,
        ),
      );

      if (notification.deliveryStatus === "accepted") {
        await NotificationModel.updateOne(
          {
            id: notificationId,
            deliveryStatus: "accepted",
          },
          {
            $set: {
              deliveryStatus: finalStatus,
            },
          },
        );
      }

      return {
        status: finalStatus,
        checked,
        pending: 0,
      };
    }
  }

  return {
    status: finalStatus,
    checked,
    pending: pendingCount,
  };
}
