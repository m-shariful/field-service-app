import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  NotificationDeadLetterDismissError,
  dismissNotificationDeadLetter,
} from "../services/notification-dead-letter-dismiss.service";

const mocks = vi.hoisted(() => ({
  findOneAndUpdate: vi.fn(),
  exists: vi.fn(),
}));

vi.mock("../models/notification-dead-letter", () => ({
  NotificationDeadLetterModel: {
    findOneAndUpdate: mocks.findOneAndUpdate,
    exists: mocks.exists,
  },
}));

function createLeanQuery<T>(value: T) {
  return {
    lean: vi.fn().mockResolvedValue(value),
  };
}

describe("dismissNotificationDeadLetter", () => {
  const now = new Date("2026-12-02T10:00:00.000Z");

  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("dismisses an open record and atomically records the audit event", async () => {
    const dismissedRecord = {
      _id: "dead-letter-1",
      dismissedAt: now,
      status: "dismissed",
    };

    mocks.findOneAndUpdate.mockReturnValue(createLeanQuery(dismissedRecord));

    const result = await dismissNotificationDeadLetter("dead-letter-1", {
      now: () => now,
      actorId: "admin-123",
    });

    expect(mocks.findOneAndUpdate).toHaveBeenCalledWith(
      {
        _id: "dead-letter-1",
        status: "open",
      },
      {
        $set: {
          status: "dismissed",
          dismissedAt: now,
        },
        $push: {
          auditHistory: {
            action: "dismissed",
            actorId: "admin-123",
            performedAt: now,
          },
        },
      },
      {
        returnDocument: "after",
      },
    );

    expect(result).toEqual({
      deadLetterId: "dead-letter-1",
      status: "dismissed",
      dismissedAt: now,
    });

    expect(mocks.exists).not.toHaveBeenCalled();
  });

  it("uses system as the default actor when no actor ID is provided", async () => {
    mocks.findOneAndUpdate.mockReturnValue(
      createLeanQuery({
        _id: "dead-letter-1",
        dismissedAt: now,
        status: "dismissed",
      }),
    );

    await dismissNotificationDeadLetter("dead-letter-1", {
      now: () => now,
    });

    expect(mocks.findOneAndUpdate).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({
        $push: {
          auditHistory: {
            action: "dismissed",
            actorId: "system",
            performedAt: now,
          },
        },
      }),
      expect.any(Object),
    );
  });

  it("throws when the dead-letter record does not exist", async () => {
    mocks.findOneAndUpdate.mockReturnValue(createLeanQuery(null));
    mocks.exists.mockResolvedValue(null);

    await expect(
      dismissNotificationDeadLetter("missing-record"),
    ).rejects.toBeInstanceOf(NotificationDeadLetterDismissError);

    await expect(
      dismissNotificationDeadLetter("missing-record"),
    ).rejects.toMatchObject({
      code: "DEAD_LETTER_NOT_FOUND",
    });
  });

  it("rejects records that are not open", async () => {
    mocks.findOneAndUpdate.mockReturnValue(createLeanQuery(null));
    mocks.exists.mockResolvedValue({
      _id: "dead-letter-1",
    });

    await expect(
      dismissNotificationDeadLetter("dead-letter-1"),
    ).rejects.toMatchObject({
      code: "DEAD_LETTER_NOT_DISMISSIBLE",
    });
  });
});
