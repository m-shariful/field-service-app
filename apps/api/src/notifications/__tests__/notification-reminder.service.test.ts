import { beforeAll, describe, expect, it } from "vitest";

import { randomUUID } from "node:crypto";
import { JobModel } from "../../models/job";
import { NotificationModel } from "../models/notification";
import { scheduleJobReminders } from "../services/notification-reminder.service";

const FIRST_REMINDER_MINUTES = 60;
const SECOND_REMINDER_MINUTES = 10;

const now = new Date("2030-01-01T10:00:00.000Z");

async function createScheduledJob(scheduledAt: string) {
  const jobId = randomUUID();

  const job = await JobModel.create({
    id: jobId,
    userId: "user-1",
    title: "Test field-service job",
    scheduledAt,
    location: "Test location",
    status: "scheduled",
    priority: "medium",
  });

  return job;
}

async function runScheduler() {
  return scheduleJobReminders({
    now,
    firstReminderMinutes: FIRST_REMINDER_MINUTES,
    secondReminderMinutes: SECOND_REMINDER_MINUTES,
  });
}

describe("job reminder scheduler", () => {
  beforeAll(async () => {
    await JobModel.init();
    await NotificationModel.init();
  });

  it("does not create duplicate reminders when the scheduler runs repeatedly", async () => {
    const scheduledAt = new Date(now.getTime() + 30 * 60_000).toISOString();

    const job = await createScheduledJob(scheduledAt);

    const firstRun = await runScheduler();
    const secondRun = await runScheduler();

    expect(firstRun).toEqual({
      scanned: 1,
      created: 1,
    });

    expect(secondRun).toEqual({
      scanned: 1,
      created: 0,
    });

    const reminders = await NotificationModel.find({
      userId: job.userId,
      jobId: job.id,
      type: "JOB_REMINDER",
    }).lean();

    expect(reminders).toHaveLength(1);
    expect(reminders[0]?.data?.scheduledAt).toBe(scheduledAt);
  });

  it("creates only one reminder when scheduler executions run concurrently", async () => {
    const scheduledAt = new Date(now.getTime() + 30 * 60_000).toISOString();

    const job = await createScheduledJob(scheduledAt);

    const results = await Promise.all([runScheduler(), runScheduler()]);

    const totalCreated = results.reduce(
      (total, result) => total + result.created,
      0,
    );

    expect(results.every((result) => result.scanned === 1)).toBe(true);
    expect(totalCreated).toBe(1);

    const reminders = await NotificationModel.find({
      userId: job.userId,
      jobId: job.id,
      type: "JOB_REMINDER",
    }).lean();

    expect(reminders).toHaveLength(1);
  });

  it("creates a new reminder when a job is rescheduled", async () => {
    const originalScheduledAt = new Date(
      now.getTime() + 45 * 60_000,
    ).toISOString();

    const job = await createScheduledJob(originalScheduledAt);

    const firstRun = await runScheduler();

    expect(firstRun.created).toBe(1);

    const originalReminder = await NotificationModel.findOne({
      userId: job.userId,
      jobId: job.id,
      type: "JOB_REMINDER",
    }).lean();

    expect(originalReminder?.data?.scheduledAt).toBe(originalScheduledAt);

    const updatedScheduledAt = new Date(
      now.getTime() + 30 * 60_000,
    ).toISOString();

    await JobModel.updateOne(
      { id: job.id },
      {
        $set: {
          scheduledAt: updatedScheduledAt,
        },
      },
    );

    const secondRun = await runScheduler();

    expect(secondRun.created).toBe(1);

    const reminders = await NotificationModel.find({
      userId: job.userId,
      jobId: job.id,
      type: "JOB_REMINDER",
    }).lean();

    expect(reminders).toHaveLength(2);

    const scheduledTimes = reminders.map(
      (reminder) => reminder.data?.scheduledAt,
    );

    expect(scheduledTimes).toContain(originalScheduledAt);
    expect(scheduledTimes).toContain(updatedScheduledAt);

    expect(new Set(reminders.map((reminder) => reminder.dedupeKey)).size).toBe(
      2,
    );
  });

  it("creates only the one-hour reminder when a job is five minutes away", async () => {
    const scheduledAt = new Date(now.getTime() + 5 * 60_000).toISOString();

    const job = await createScheduledJob(scheduledAt);

    const result = await runScheduler();

    expect(result.created).toBe(1);

    const reminders = await NotificationModel.find({
      userId: job.userId,
      jobId: job.id,
      type: "JOB_REMINDER",
    }).lean();

    expect(reminders).toHaveLength(1);
    expect(reminders[0]?.data?.reminderMinutes).toBe(SECOND_REMINDER_MINUTES);
    expect(reminders[0]?.dedupeKey).toContain("second-reminder");
  });
});
