import { randomUUID } from "node:crypto";

import { JobModel } from "../../models/job";
import {
  NotificationModel,
  type Notification,
  type NotificationDeliveryStatus,
  type NotificationProviderTicket,
} from "../models/notification";

const PROCESSING_LEASE_DURATION_MS = 45_000;

const DEFAULT_HEARTBEAT_INTERVAL_RATIO = 3;

const TERMINAL_STATUSES: NotificationDeliveryStatus[] = [
  "accepted",
  "delivered",
  "receipt_confirmed",
  "partially_failed",
  "failed",
  "skipped",
  "receipt_unavailable",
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

  /** Aborted when this worker loses its processing lease. */
  signal: AbortSignal;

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
  heartbeatIntervalMs?: number;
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
  errorMessage: string | undefined,
  now: () => Date,
): Promise<void> {
  const result = await NotificationModel.updateOne(
    {
      id: notificationId,
      processingLeaseToken: leaseToken,
      deliveryStatus: "processing",
      processingLeaseExpiresAt: { $gt: now() },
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

  if (result.matchedCount !== 1) {
    throw new Error("NOTIFICATION_PROCESSING_LEASE_LOST");
  }
}

interface ProcessingLeaseHeartbeat {
  signal: AbortSignal;
  stop: () => Promise<void>;
}

function startProcessingLeaseHeartbeat(
  notificationId: string,
  leaseToken: string,
  leaseDurationMs: number,
  heartbeatIntervalMs: number,
  now: () => Date,
): ProcessingLeaseHeartbeat {
  const controller = new AbortController();

  let stopped = false;
  let renewalInFlight: Promise<void> | null = null;

  const renew = async (): Promise<void> => {
    if (stopped || controller.signal.aborted) {
      return;
    }

    try {
      const currentTime = now();

      const result = await NotificationModel.updateOne(
        {
          id: notificationId,
          processingLeaseToken: leaseToken,
          deliveryStatus: "processing",
          processingLeaseExpiresAt: { $gt: currentTime },
        },
        {
          $set: {
            processingLeaseExpiresAt: new Date(
              currentTime.getTime() + leaseDurationMs,
            ),
          },
        },
      );

      if (result.matchedCount !== 1) {
        controller.abort(new Error("NOTIFICATION_PROCESSING_LEASE_LOST"));
      }
    } catch {
      controller.abort(
        new Error("NOTIFICATION_PROCESSING_LEASE_RENEWAL_FAILED"),
      );
    }
  };

  const timer = setInterval(() => {
    if (stopped || controller.signal.aborted || renewalInFlight) {
      return;
    }

    renewalInFlight = renew().finally(() => {
      renewalInFlight = null;
    });
  }, heartbeatIntervalMs);

  return {
    signal: controller.signal,

    stop: async () => {
      stopped = true;
      clearInterval(timer);

      if (renewalInFlight) {
        await renewalInFlight;
      }
    },
  };
}

function getLeaseAbortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error("NOTIFICATION_PROCESSING_LEASE_LOST");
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

  const heartbeatIntervalMs =
    options.heartbeatIntervalMs ??
    Math.floor(leaseDurationMs / DEFAULT_HEARTBEAT_INTERVAL_RATIO);

  if (
    !Number.isInteger(heartbeatIntervalMs) ||
    heartbeatIntervalMs < 100 ||
    heartbeatIntervalMs >= leaseDurationMs
  ) {
    throw new Error("INVALID_PROCESSING_HEARTBEAT_INTERVAL");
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

  const heartbeat = startProcessingLeaseHeartbeat(
    notificationId,
    leaseToken,
    leaseDurationMs,
    heartbeatIntervalMs,
    now,
  );

  try {
    const context: NotificationDeliveryContext = {
      acceptedDeviceTokens,

      signal: heartbeat.signal,

      checkpoint: async (tickets) => {
        if (heartbeat.signal.aborted) {
          throw getLeaseAbortError(heartbeat.signal);
        }

        if (tickets.length === 0) {
          return;
        }

        const ticketIds = tickets.map((ticket) => ticket.ticketId);

        const update = await NotificationModel.updateOne(
          {
            id: notificationId,
            processingLeaseToken: leaseToken,
            deliveryStatus: "processing",
            processingLeaseExpiresAt: {
              $gt: now(),
            },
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

      if (heartbeat.signal.aborted) {
        throw getLeaseAbortError(heartbeat.signal);
      }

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
            processingLeaseExpiresAt: {
              $gt: now(),
            },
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

        if (skipped.matchedCount !== 1) {
          throw new Error("NOTIFICATION_PROCESSING_LEASE_LOST");
        }

        return "skipped";
      }
    }

    if (heartbeat.signal.aborted) {
      throw getLeaseAbortError(heartbeat.signal);
    }

    const result = await deliver(notification, context);

    if (heartbeat.signal.aborted) {
      throw getLeaseAbortError(heartbeat.signal);
    }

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
        processingLeaseExpiresAt: {
          $gt: now(),
        },
      },
      update,
    );

    if (saved.matchedCount !== 1) {
      throw new Error("NOTIFICATION_PROCESSING_LEASE_LOST");
    }

    return result.status;
  } catch (error) {
    // A worker that has lost its lease must not release or modify
    // a notification that may now belong to another worker.
    if (heartbeat.signal.aborted) {
      throw getLeaseAbortError(heartbeat.signal);
    }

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
      now,
    );

    if (failed) {
      return "failed";
    }

    throw error;
  } finally {
    await heartbeat.stop();
  }
}
