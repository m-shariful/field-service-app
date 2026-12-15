import { beforeAll, describe, expect, it } from "vitest";

import { NotificationDeadLetterModel } from "../models/notification-dead-letter";

describe("NotificationDeadLetterModel", () => {
  beforeAll(async () => {
    await NotificationDeadLetterModel.init();
  });

  const createPayload = (jobId: string) => ({
    jobId,
    queueName: "notifications",
    jobName: "notification.deliver",
    notificationId: "notification-1",
    attemptsMade: 5,
    maxAttempts: 5,
    failedReason: "Redis connection unavailable",
    failedAt: new Date(),
  });

  it("creates an open dead-letter record by default", async () => {
    const record = await NotificationDeadLetterModel.create(
      createPayload("job-1"),
    );

    expect(record.status).toBe("open");
    expect(record.replayCount).toBe(0);
    expect(record.lastReplayedAt).toBeNull();
    expect(record.replayedJobId).toBeNull();
    expect(record.dismissedAt).toBeNull();
    expect(record.createdAt).toBeInstanceOf(Date);
  });

  it("prevents duplicate records for the same BullMQ job", async () => {
    const payload = createPayload("job-duplicate");

    await NotificationDeadLetterModel.create(payload);

    await expect(
      NotificationDeadLetterModel.create(payload),
    ).rejects.toMatchObject({
      code: 11000,
    });
  });

  it("rejects invalid status values", async () => {
    const record = new NotificationDeadLetterModel({
      ...createPayload("job-invalid-status"),
      status: "pending",
    });

    await expect(record.validate()).rejects.toThrow();
  });

  it("rejects invalid retry metadata", async () => {
    const record = new NotificationDeadLetterModel({
      ...createPayload("job-invalid-attempts"),
      attemptsMade: -1,
    });

    await expect(record.validate()).rejects.toThrow();
  });

  it("requires essential failure metadata", async () => {
    const record = new NotificationDeadLetterModel({
      jobId: "job-missing-fields",
    });

    await expect(record.validate()).rejects.toThrow();
  });

  it("supports replay metadata", async () => {
    const record = await NotificationDeadLetterModel.create({
      ...createPayload("job-replayed"),
      status: "replayed",
      replayCount: 1,
      lastReplayedAt: new Date(),
      replayedJobId: "job-replay-1",
    });

    expect(record.status).toBe("replayed");
    expect(record.replayCount).toBe(1);
    expect(record.replayedJobId).toBe("job-replay-1");
  });

  it("defines indexes for filtered and unfiltered dead-letter pagination", () => {
    const indexes = NotificationDeadLetterModel.schema.indexes();

    expect(indexes).toEqual(
      expect.arrayContaining([
        [
          { failedAt: -1, _id: -1 },
          expect.objectContaining({
            name: "dead_letter_failed_at_cursor",
          }),
        ],
        [
          { status: 1, failedAt: -1, _id: -1 },
          expect.objectContaining({
            name: "dead_letter_status_failed_at_cursor",
          }),
        ],
      ]),
    );
  });
});
