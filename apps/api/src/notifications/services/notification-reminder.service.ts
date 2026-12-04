import { JobModel, type Job } from "../../models/job";
import { createNotificationWithResult } from "./notification.service";

interface ReminderJob extends Pick<
  Job,
  "id" | "userId" | "title" | "scheduledAt" | "location"
> {}

interface ReminderOptions {
  now?: Date;
  firstReminderMinutes?: number;
  secondReminderMinutes?: number;
}

function readReminderMinutes(
  value: string | undefined,
  fallback: number,
  name: string,
): number {
  if (value === undefined || value.trim() === "") {
    return fallback;
  }

  const parsed = Number(value);

  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer`);
  }

  return parsed;
}

export function getReminderIntervals() {
  const firstReminderMinutes = readReminderMinutes(
    process.env.JOB_REMINDER_FIRST_MINUTES,
    1440,
    "JOB_REMINDER_FIRST_MINUTES",
  );

  const secondReminderMinutes = readReminderMinutes(
    process.env.JOB_REMINDER_SECOND_MINUTES,
    60,
    "JOB_REMINDER_SECOND_MINUTES",
  );

  if (firstReminderMinutes <= secondReminderMinutes) {
    throw new Error("FIRST_REMINDER_MUST_BE_GREATER_THAN_SECOND_REMINDER");
  }

  return {
    firstReminderMinutes,
    secondReminderMinutes,
  };
}

export async function scheduleJobReminders(
  options: ReminderOptions = {},
): Promise<{ scanned: number; created: number }> {
  const now = options.now ?? new Date();

  const configuredIntervals =
    options.firstReminderMinutes === undefined ||
    options.secondReminderMinutes === undefined
      ? getReminderIntervals()
      : undefined;

  const firstReminderMinutes =
    options.firstReminderMinutes ?? configuredIntervals!.firstReminderMinutes;

  const secondReminderMinutes =
    options.secondReminderMinutes ?? configuredIntervals!.secondReminderMinutes;

  if (
    !Number.isInteger(firstReminderMinutes) ||
    !Number.isInteger(secondReminderMinutes) ||
    secondReminderMinutes < 1 ||
    firstReminderMinutes <= secondReminderMinutes
  ) {
    throw new Error("INVALID_JOB_REMINDER_INTERVALS");
  }

  const jobs = await JobModel.aggregate<ReminderJob>([
    {
      $match: {
        status: "scheduled",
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
          $gt: now,
          $lte: new Date(now.getTime() + firstReminderMinutes * 60_000),
        },
      },
    },
    {
      $project: {
        id: 1,
        userId: 1,
        title: 1,
        scheduledAt: 1,
        location: 1,
      },
    },
  ]);

  let created = 0;

  for (const job of jobs) {
    const scheduledAt = new Date(job.scheduledAt);
    const remainingMs = scheduledAt.getTime() - now.getTime();

    if (Number.isNaN(scheduledAt.getTime()) || remainingMs <= 0) {
      continue;
    }

    const remainingMinutes = remainingMs / 60_000;

    // Mutually exclusive windows: a job close to its start time gets
    // the second reminder only, never both reminders in the same cycle.
    const reminder =
      remainingMinutes <= secondReminderMinutes
        ? {
            minutes: secondReminderMinutes,
            label: "second-reminder",
            title: "Job starting soon",
            body: `Your job "${job.title}" is approaching its scheduled time.`,
          }
        : remainingMinutes <= firstReminderMinutes
          ? {
              minutes: firstReminderMinutes,
              label: "first-reminder",
              title: "Upcoming job reminder",
              body: `Your job "${job.title}" is scheduled soon.`,
            }
          : null;

    if (!reminder) {
      continue;
    }

    const result = await createNotificationWithResult({
      userId: job.userId,
      type: "JOB_REMINDER",
      title: reminder.title,
      body: reminder.body,
      jobId: job.id,
      data: {
        jobId: job.id,
        scheduledAt: job.scheduledAt,
        reminderMinutes: reminder.minutes,
      },
      dedupeKey: `job-reminder:${job.id}:${job.scheduledAt}:${reminder.label}`,
    });

    if (result.created) {
      created += 1;
    }
  }

  return {
    scanned: jobs.length,
    created,
  };
}
