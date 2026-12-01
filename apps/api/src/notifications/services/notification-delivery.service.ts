import { randomUUID } from "node:crypto";

import { JobModel } from "../../models/job";
import {
  NotificationModel,
  type Notification,
  type NotificationDeliveryStatus,
  type NotificationProviderTicket,
} from "../models/notification";

const PROCESSING_LEASE_DURATION_MS = 45_000;

const TERMINAL_STATUSES: NotificationDeliveryStatus[] = [
  "accepted",
  "delivered",
  "receipt_confirmed",
  "partially_failed",
  "failed",
  "skipped",
];

export interface NotificationDeliveryResult {
  status: "accepted" | "skipped";
  providerTicketIds?: string[];
  providerTickets?: Array<{
    ticketId: string;
    deviceToken: string;
    status: "pending" | "ok" | "error";
    errorCode?: string | null;
    errorMessage?: string | null;
  }>;
}

export interface NotificationDeliveryContext {
  /** Device tokens already accepted by Expo in an earlier attempt. */
  acceptedDeviceTokens: string[];

  /**
   * Persist a successful batch immediately.
   * The write is conditional on the current worker lease.
   */
  checkpoint: (tickets: NotificationProviderTicket[]) => Promise<void>;
}

export type NotificationDeliveryHandler = (
  notification: Pick<
    Notification,
    "id" | "userId" | "title" | "body" | "data" | "type" | "jobId"
  >,
  context: NotificationDeliveryContext,
) => Promise<NotificationDeliveryResult>;

export interface NotificationJobAttempt {
  attemptsMade: number;
  attempts: number;
}

export interface ProcessNotificationOptions {
  now?: () => Date;
  leaseDurationMs?: number;
}

export class NotificationProcessingInProgressError extends Error {
  constructor() {
    super("NOTIFICATION_PROCESSING_IN_PROGRESS");
    this.name = "NotificationProcessingInProgressError";
  }
}

export class PermanentNotificationDeliveryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PermanentNotificationDeliveryError";
  }
}

type ClaimedNotification = Pick<
  Notification,
  "id" | "userId" | "title" | "body" | "data" | "type" | "jobId"
> & {
  processingLeaseToken: string;
  providerTickets: NotificationProviderTicket[];
};

async function claimNotification(
  notificationId: string,
  now: Date,
  leaseDurationMs: number,
): Promise<ClaimedNotification | null> {
  const leaseToken = randomUUID();

  const notification = await NotificationModel.findOneAndUpdate(
    {
      id: notificationId,
      $or: [
        { deliveryStatus: { $in: ["pending", "queued"] } },
        { deliveryStatus: { $exists: false } },
        {
          deliveryStatus: "processing",
          processingLeaseExpiresAt: { $lte: now },
        },
      ],
    },
    {
      $set: {
        deliveryStatus: "processing",
        processingLeaseToken: leaseToken,
        processingLeaseExpiresAt: new Date(now.getTime() + leaseDurationMs),
        lastDeliveryAttemptAt: now,
      },
      $inc: {
        deliveryAttempts: 1,
      },
    },
    {
      returnDocument: "after",
    },
  )
    .select(
      "+deliveryStatus +deliveryAttempts +processingLeaseToken +providerTickets",
    )
    .lean();

  if (!notification) {
    return null;
  }

  return {
    id: notification.id,
    userId: notification.userId,
    title: notification.title,
    body: notification.body,
    data: notification.data,
    type: notification.type,
    processingLeaseToken: notification.processingLeaseToken!,
    jobId: notification.jobId ?? null,
    providerTickets: notification.providerTickets ?? [],
  };
}

async function getExistingStatus(
  notificationId: string,
): Promise<NotificationDeliveryStatus | null> {
  const notification = await NotificationModel.findOne({
    id: notificationId,
  })
    .select("+deliveryStatus +processingLeaseExpiresAt")
    .lean();

  if (!notification) {
    return null;
  }

  if (
    notification.deliveryStatus === "processing" &&
    notification.processingLeaseExpiresAt &&
    notification.processingLeaseExpiresAt > new Date()
  ) {
    throw new NotificationProcessingInProgressError();
  }

  return notification.deliveryStatus ?? null;
}

async function releaseClaim(
  notificationId: string,
  leaseToken: string,
  status: "queued" | "failed",
  errorMessage?: string,
): Promise<void> {
  await NotificationModel.updateOne(
    {
      id: notificationId,
      processingLeaseToken: leaseToken,
      deliveryStatus: "processing",
    },
    {
      $set: {
        deliveryStatus: status,
        lastDeliveryError: errorMessage?.slice(0, 1000) ?? null,
      },
      $unset: {
        processingLeaseToken: 1,
        processingLeaseExpiresAt: 1,
      },
    },
  );
}

export async function processNotificationDelivery(
  notificationId: string,
  job: NotificationJobAttempt,
  deliver: NotificationDeliveryHandler,
  options: ProcessNotificationOptions = {},
): Promise<"accepted" | "skipped" | "failed" | "already_processed"> {
  const now = options.now ?? (() => new Date());
  const leaseDurationMs =
    options.leaseDurationMs ?? PROCESSING_LEASE_DURATION_MS;

  if (!Number.isInteger(leaseDurationMs) || leaseDurationMs < 1_000) {
    throw new Error("INVALID_PROCESSING_LEASE_DURATION");
  }

  const notification = await claimNotification(
    notificationId,
    now(),
    leaseDurationMs,
  );

  if (!notification) {
    const status = await getExistingStatus(notificationId);

    if (!status) {
      return "already_processed";
    }

    if (TERMINAL_STATUSES.includes(status)) {
      return "already_processed";
    }

    throw new NotificationProcessingInProgressError();
  }

  const leaseToken = notification.processingLeaseToken;

  const acceptedDeviceTokens = [
    ...new Set(
      notification.providerTickets.map((ticket) => ticket.deviceToken),
    ),
  ];

  const context: NotificationDeliveryContext = {
    acceptedDeviceTokens,

    checkpoint: async (tickets) => {
      if (tickets.length === 0) {
        return;
      }

      const ticketIds = tickets.map((ticket) => ticket.ticketId);

      const update = await NotificationModel.updateOne(
        {
          id: notificationId,
          processingLeaseToken: leaseToken,
          deliveryStatus: "processing",
        },
        {
          $addToSet: {
            providerTickets: { $each: tickets },
            providerTicketIds: { $each: ticketIds },
          },
        },
      );

      if (update.matchedCount !== 1) {
        throw new Error("NOTIFICATION_PROCESSING_LEASE_LOST");
      }

      for (const ticket of tickets) {
        if (!acceptedDeviceTokens.includes(ticket.deviceToken)) {
          acceptedDeviceTokens.push(ticket.deviceToken);
        }
      }
    },
  };

  try {
    // A reminder is valid only while its job remains scheduled
    // for the exact date/time that generated this notification.
    if (notification.type === "JOB_REMINDER") {
      const expectedScheduledAt = notification.data?.scheduledAt;

      const currentJob = notification.jobId
        ? await JobModel.findOne({
            id: notification.jobId,
            userId: notification.userId,
          })
            .select("status scheduledAt deletedAt")
            .lean()
        : null;

      const isStillEligible =
        currentJob !== null &&
        currentJob.status === "scheduled" &&
        currentJob.deletedAt == null &&
        typeof expectedScheduledAt === "string" &&
        currentJob.scheduledAt === expectedScheduledAt;

      if (!isStillEligible) {
        const skipped = await NotificationModel.updateOne(
          {
            id: notificationId,
            processingLeaseToken: leaseToken,
            deliveryStatus: "processing",
          },
          {
            $set: {
              deliveryStatus: "skipped",
              lastDeliveryError: "JOB_NO_LONGER_ELIGIBLE_FOR_REMINDER",
            },
            $unset: {
              processingLeaseToken: 1,
              processingLeaseExpiresAt: 1,
            },
          },
        );

        if (skipped.modifiedCount !== 1) {
          throw new Error("NOTIFICATION_PROCESSING_LEASE_LOST");
        }

        return "skipped";
      }
    }

    const result = await deliver(notification, context);

    const update: Record<string, unknown> = {
      $set: {
        deliveryStatus: result.status,
        acceptedAt: result.status === "accepted" ? now() : null,
        lastDeliveryError: null,
      },
      $unset: {
        processingLeaseToken: 1,
        processingLeaseExpiresAt: 1,
      },
    };

    // Preserve incremental checkpoints and support other delivery handlers.
    if (result.providerTickets?.length) {
      update.$addToSet = {
        providerTickets: { $each: result.providerTickets },
        providerTicketIds: {
          $each: result.providerTickets.map((ticket) => ticket.ticketId),
        },
      };
    } else if (result.providerTicketIds?.length) {
      update.$addToSet = {
        providerTicketIds: { $each: result.providerTicketIds },
      };
    }

    const saved = await NotificationModel.updateOne(
      {
        id: notificationId,
        processingLeaseToken: leaseToken,
        deliveryStatus: "processing",
      },
      update,
    );

    if (saved.modifiedCount !== 1) {
      throw new Error("NOTIFICATION_PROCESSING_LEASE_LOST");
    }

    return result.status;
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "UNKNOWN_DELIVERY_ERROR";

    const permanent = error instanceof PermanentNotificationDeliveryError;
    const finalAttempt = job.attemptsMade + 1 >= job.attempts;
    const failed = permanent || finalAttempt;

    await releaseClaim(
      notificationId,
      leaseToken,
      failed ? "failed" : "queued",
      message,
    );

    if (failed) {
      return "failed";
    }

    throw error;
  }
}
