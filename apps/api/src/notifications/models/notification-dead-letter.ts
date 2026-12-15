import { Schema, model } from "mongoose";

export type NotificationDeadLetterStatus =
  | "open"
  | "replaying"
  | "replayed"
  | "dismissed";

export interface NotificationDeadLetterAuditEntry {
  action: "replayed" | "dismissed";
  actorId: string;
  performedAt: Date;
}

export interface NotificationDeadLetter {
  jobId: string;
  queueName: string;
  jobName: string;
  notificationId?: string | null;

  attemptsMade: number;
  maxAttempts: number;
  failedReason: string;
  failedAt: Date;

  status: NotificationDeadLetterStatus;

  replayCount: number;

  replayLeaseToken?: string | null;
  replayLeaseExpiresAt?: Date | null;

  lastReplayedAt?: Date | null;
  replayedJobId?: string | null;
  dismissedAt?: Date | null;

  auditHistory: NotificationDeadLetterAuditEntry[];

  createdAt: Date;
  updatedAt: Date;
}

const notificationDeadLetterSchema = new Schema<NotificationDeadLetter>(
  {
    jobId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },

    queueName: {
      type: String,
      required: true,
      trim: true,
    },

    jobName: {
      type: String,
      required: true,
      trim: true,
    },

    notificationId: {
      type: String,
      default: null,
    },

    attemptsMade: {
      type: Number,
      required: true,
      min: 0,
    },

    maxAttempts: {
      type: Number,
      required: true,
      min: 1,
    },

    failedReason: {
      type: String,
      required: true,
      trim: true,
      maxlength: 2000,
    },

    failedAt: {
      type: Date,
      required: true,
    },

    status: {
      type: String,
      enum: ["open", "replaying", "replayed", "dismissed"],
      default: "open",
      required: true,
    },

    replayCount: {
      type: Number,
      default: 0,
      min: 0,
      required: true,
    },

    replayLeaseToken: {
      type: String,
      default: null,
      select: false,
    },

    replayLeaseExpiresAt: {
      type: Date,
      default: null,
    },

    lastReplayedAt: {
      type: Date,
      default: null,
    },

    replayedJobId: {
      type: String,
      default: null,
    },

    dismissedAt: {
      type: Date,
      default: null,
    },

    auditHistory: {
      type: [
        {
          _id: false,
          action: {
            type: String,
            enum: ["replayed", "dismissed"],
            required: true,
          },
          actorId: {
            type: String,
            required: true,
          },
          performedAt: {
            type: Date,
            required: true,
          },
        },
      ],
      default: [],
    },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

// Supports unfiltered dead-letter listing and cursor-compatible sorting.
notificationDeadLetterSchema.index(
  {
    failedAt: -1,
    _id: -1,
  },
  {
    name: "dead_letter_failed_at_cursor",
  },
);

// Supports status-filtered listing with stable pagination.
notificationDeadLetterSchema.index(
  {
    status: 1,
    failedAt: -1,
    _id: -1,
  },
  {
    name: "dead_letter_status_failed_at_cursor",
  },
);

export const NotificationDeadLetterModel = model<NotificationDeadLetter>(
  "NotificationDeadLetter",
  notificationDeadLetterSchema,
);
