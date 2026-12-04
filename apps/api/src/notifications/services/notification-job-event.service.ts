import { JobModel, type JobNotificationEvent } from "../../models/job";
import { createNotificationWithResult } from "./notification.service";

interface JobWithPendingEvents {
  id: string;
  userId: string;
  title: string;
  notificationEvents?: JobNotificationEvent[];
}

export interface JobEventProcessingResult {
  scanned: number;
  processed: number;
  created: number;
}

export async function processPendingJobNotificationEvents(
  batchSize = 100,
): Promise<JobEventProcessingResult> {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 500) {
    throw new Error("INVALID_JOB_EVENT_BATCH_SIZE");
  }

  const jobs = await JobModel.find({
    notificationEvents: {
      $elemMatch: {
        processedAt: null,
      },
    },
  })
    .select("id userId title +notificationEvents")
    .limit(batchSize)
    .lean<JobWithPendingEvents[]>();

  const result: JobEventProcessingResult = {
    scanned: jobs.length,
    processed: 0,
    created: 0,
  };

  for (const job of jobs) {
    const pendingEvents = (job.notificationEvents ?? []).filter(
      (event) => event.processedAt == null,
    );

    for (const event of pendingEvents) {
      let title: string;
      let body: string;

      if (event.type === "JOB_STATUS_CHANGED") {
        title = `Job status updated: ${job.title}`;
        body = `Your job status changed from ${event.fromStatus} to ${event.toStatus}.`;
      } else {
        title = `Job overdue: ${job.title}`;
        body = `This job was scheduled for ${event.scheduledAt} and is still not completed.`;
      }

      const notification = await createNotificationWithResult({
        userId: job.userId,
        type: event.type,
        title,
        body,
        jobId: job.id,
        data: {
          jobId: job.id,
          eventId: event.eventId,
          scheduledAt: event.scheduledAt,
          version: event.version,
          ...(event.fromStatus ? { previousStatus: event.fromStatus } : {}),
          ...(event.toStatus ? { status: event.toStatus } : {}),
        },
        dedupeKey: `job-event:${event.eventId}`,
      });

      if (notification.created) {
        result.created += 1;
      }

      // Acknowledge only after notification creation succeeds.
      // If the process crashes before this update, the dedupe key
      // makes the next attempt safe.
      const acknowledged = await JobModel.updateOne(
        {
          id: job.id,
          notificationEvents: {
            $elemMatch: {
              eventId: event.eventId,
              processedAt: null,
            },
          },
        },
        {
          $set: {
            "notificationEvents.$.processedAt": new Date(),
          },
        },
      );

      result.processed += acknowledged.modifiedCount;
    }
  }

  return result;
}
