import { JobModel, type JobStatus } from "../../models/job";

interface OverdueJob {
  id: string;
  userId: string;
  scheduledAt: string;
  status: JobStatus;
  version: number;
}

function readGracePeriod(): number {
  const raw = process.env.JOB_OVERDUE_GRACE_MINUTES;

  if (raw === undefined || raw.trim() === "") {
    return 30;
  }

  const value = Number(raw);

  if (!Number.isInteger(value) || value < 1) {
    throw new Error("JOB_OVERDUE_GRACE_MINUTES must be a positive integer");
  }

  return value;
}

export async function scheduleOverdueJobEvents(
  options: {
    now?: Date;
    gracePeriodMinutes?: number;
  } = {},
): Promise<{ scanned: number; scheduled: number }> {
  const now = options.now ?? new Date();
  const gracePeriodMinutes = options.gracePeriodMinutes ?? readGracePeriod();

  if (!Number.isInteger(gracePeriodMinutes) || gracePeriodMinutes < 1) {
    throw new Error("INVALID_JOB_OVERDUE_GRACE_PERIOD");
  }

  const cutoff = now.getTime() - gracePeriodMinutes * 60_000;

  // scheduledAt is stored as an ISO string, which may include different
  // timezone offsets. Parse dates in application code instead of relying
  // on lexicographical string comparison.
  const jobs = await JobModel.aggregate<OverdueJob>([
    {
      $match: {
        status: { $in: ["scheduled", "in_progress"] },
        deletedAt: null,
      },
    },
    {
      $addFields: {
        parsedScheduledAt: {
          $dateFromString: {
            dateString: "$scheduledAt",
            onError: null,
            onNull: null,
          },
        },
      },
    },
    {
      $match: {
        parsedScheduledAt: {
          $type: "date",
          $lte: new Date(cutoff),
        },
      },
    },
    {
      $project: {
        id: 1,
        userId: 1,
        scheduledAt: 1,
        status: 1,
        version: 1,
      },
    },
  ]);

  let scheduled = 0;

  for (const job of jobs) {
    const scheduledTime = new Date(job.scheduledAt).getTime();

    if (Number.isNaN(scheduledTime) || scheduledTime > cutoff) {
      continue;
    }

    const eventId = `job-overdue:${job.id}:${job.scheduledAt}`;

    // The conditional update is the atomic eligibility check. If another
    // request has completed/deleted/rescheduled the job first, this will
    // not append an overdue event for the old state.
    const update = await JobModel.updateOne(
      {
        id: job.id,
        scheduledAt: job.scheduledAt,
        status: { $in: ["scheduled", "in_progress"] },
        deletedAt: null,
        "notificationEvents.eventId": { $ne: eventId },
      },
      {
        $push: {
          notificationEvents: {
            eventId,
            type: "JOB_OVERDUE",
            scheduledAt: job.scheduledAt,
            version: job.version,
            occurredAt: now,
            processedAt: null,
          },
        },
      },
    );

    scheduled += update.modifiedCount;
  }

  return {
    scanned: jobs.length,
    scheduled,
  };
}
