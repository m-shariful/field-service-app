import { beforeAll, describe, expect, it } from "vitest";

import { randomUUID } from "node:crypto";
import { JobModel } from "../../models/job";
import { NotificationModel } from "../models/notification";
import { processPendingJobNotificationEvents } from "../services/notification-job-event.service";
import { scheduleOverdueJobEvents } from "../services/notification-overdue.service";

describe("job notification events", () => {
  beforeAll(async () => {
    await JobModel.init();
    await NotificationModel.init();
  });

  it("creates one notification for a pending status-change event", async () => {
    const jobId = randomUUID();

    await JobModel.create({
      id: jobId,
      userId: "event-test-user",
      title: "AC inspection",
      scheduledAt: "2030-01-01T10:00:00.000Z",
      location: "Test location",
      status: "in_progress",
      priority: "medium",
      version: 2,
      notificationEvents: [
        {
          eventId: randomUUID(),
          type: "JOB_STATUS_CHANGED",
          fromStatus: "scheduled",
          toStatus: "in_progress",
          scheduledAt: "2030-01-01T10:00:00.000Z",
          version: 2,
          occurredAt: new Date(),
          processedAt: null,
        },
      ],
    });

    const first = await processPendingJobNotificationEvents();
    const second = await processPendingJobNotificationEvents();

    expect(first.processed).toBe(1);
    expect(first.created).toBe(1);
    expect(second.processed).toBe(0);
    expect(second.created).toBe(0);

    const notifications = await NotificationModel.find({
      jobId,
      type: "JOB_STATUS_CHANGED",
    }).lean();

    expect(notifications).toHaveLength(1);
    expect(notifications[0]?.data).toMatchObject({
      jobId,
      previousStatus: "scheduled",
      status: "in_progress",
    });
  });

  it("does not create an overdue event before the grace period expires", async () => {
    const now = new Date("2030-01-01T12:00:00.000Z");

    await JobModel.create({
      id: randomUUID(),
      userId: "overdue-test-user",
      title: "Not overdue yet",
      scheduledAt: "2030-01-01T11:45:00.000Z",
      location: "Test location",
      status: "scheduled",
      priority: "medium",
    });

    const result = await scheduleOverdueJobEvents({
      now,
      gracePeriodMinutes: 30,
    });

    expect(result.scheduled).toBe(0);
  });

  it("creates an overdue event once after the grace period expires", async () => {
    const now = new Date("2030-01-01T12:00:00.000Z");
    const jobId = randomUUID();

    await JobModel.create({
      id: jobId,
      userId: "overdue-test-user",
      title: "Overdue maintenance",
      scheduledAt: "2030-01-01T11:00:00.000Z",
      location: "Test location",
      status: "scheduled",
      priority: "high",
    });

    const first = await scheduleOverdueJobEvents({
      now,
      gracePeriodMinutes: 30,
    });

    const second = await scheduleOverdueJobEvents({
      now,
      gracePeriodMinutes: 30,
    });

    expect(first.scheduled).toBe(1);
    expect(second.scheduled).toBe(0);

    const processing = await processPendingJobNotificationEvents();

    expect(processing.created).toBe(1);

    const notifications = await NotificationModel.find({
      jobId,
      type: "JOB_OVERDUE",
    }).lean();

    expect(notifications).toHaveLength(1);
  });

  it("does not create overdue events for completed jobs", async () => {
    await JobModel.create({
      id: randomUUID(),
      userId: "overdue-test-user",
      title: "Completed maintenance",
      scheduledAt: "2030-01-01T10:00:00.000Z",
      location: "Test location",
      status: "completed",
      priority: "medium",
    });

    const result = await scheduleOverdueJobEvents({
      now: new Date("2030-01-01T12:00:00.000Z"),
      gracePeriodMinutes: 30,
    });

    expect(result.scheduled).toBe(0);
  });
});
