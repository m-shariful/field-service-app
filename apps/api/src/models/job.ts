import { Schema, model } from "mongoose";

export type JobStatus = "scheduled" | "in_progress" | "completed";
export type JobPriority = "low" | "medium" | "high" | "urgent";

export type JobNotificationEventType = "JOB_STATUS_CHANGED" | "JOB_OVERDUE";

export interface JobNotificationEvent {
  eventId: string;
  type: JobNotificationEventType;
  fromStatus?: JobStatus;
  toStatus?: JobStatus;
  scheduledAt: string;
  version: number;
  occurredAt: Date;
  processedAt: Date | null;
}

export interface Job {
  id: string;
  userId: string;
  title: string;
  scheduledAt: string;
  location: string;
  status: JobStatus;
  priority: JobPriority;

  /**
   * Optimistic concurrency version.
   *
   * Starts at 1 and increments whenever a successful
   * state-changing update is committed.
   */
  version: number;

  deletedAt?: Date | null;

  // Internal durable notification outbox. Never expose in API responses.
  notificationEvents?: JobNotificationEvent[];
}

const jobNotificationEventSchema = new Schema<JobNotificationEvent>(
  {
    eventId: { type: String, required: true },
    type: {
      type: String,
      enum: ["JOB_STATUS_CHANGED", "JOB_OVERDUE"],
      required: true,
    },
    fromStatus: {
      type: String,
      enum: ["scheduled", "in_progress", "completed"],
    },
    toStatus: {
      type: String,
      enum: ["scheduled", "in_progress", "completed"],
    },
    scheduledAt: { type: String, required: true },
    version: { type: Number, required: true },
    occurredAt: { type: Date, required: true },
    processedAt: { type: Date, default: null },
  },
  { _id: false },
);

const jobSchema = new Schema<Job>(
  {
    id: {
      type: String,
      required: true,
      unique: true,
    },

    // userId establishes ownership between a job and its creator.
    userId: {
      type: String,
      required: true,
      // index: true,
    },
    title: {
      type: String,
      required: true,
    },
    scheduledAt: {
      type: String,
      required: true,
    },
    location: {
      type: String,
      required: true,
    },
    status: {
      type: String,
      enum: ["scheduled", "in_progress", "completed"],
      required: true,
    },
    priority: {
      type: String,
      enum: ["low", "medium", "high", "urgent"],
      required: true,
    },
    version: {
      type: Number,
      required: true,
      default: 1,
      min: 1,
    },
    deletedAt: {
      type: Date,
      default: null,
    },
    notificationEvents: {
      type: [jobNotificationEventSchema],
      default: [],
      select: false,
    },
  },
  {
    timestamps: true,

    // We use our explicit `version` field instead of __v.
    versionKey: false,
  },
);

// User job listing and soft-delete filtering.
jobSchema.index({ userId: 1, deletedAt: 1 });

// Incremental offline sync pagination.
jobSchema.index({ userId: 1, updatedAt: 1, id: 1 });

jobSchema.index({ status: 1, deletedAt: 1 });

export const JobModel = model<Job>("Job", jobSchema);
