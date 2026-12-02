import { NotificationDeadLetterModel } from "../models/notification-dead-letter";

export class NotificationDeadLetterDismissError extends Error {
  constructor(
    public readonly code:
      | "DEAD_LETTER_NOT_FOUND"
      | "DEAD_LETTER_NOT_DISMISSIBLE",
  ) {
    super(code);
    this.name = "NotificationDeadLetterDismissError";
  }
}

export interface DismissNotificationDeadLetterOptions {
  now?: () => Date;
  actorId?: string;
}

export interface DismissNotificationDeadLetterResult {
  deadLetterId: string;
  status: "dismissed";
  dismissedAt: Date;
}

export async function dismissNotificationDeadLetter(
  deadLetterId: string,
  options: DismissNotificationDeadLetterOptions = {},
): Promise<DismissNotificationDeadLetterResult> {
  const now = (options.now ?? (() => new Date()))();
  const actorId = options.actorId ?? "system";

  const dismissed = await NotificationDeadLetterModel.findOneAndUpdate(
    {
      _id: deadLetterId,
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
          actorId,
          performedAt: now,
        },
      },
    },
    {
      returnDocument: "after",
    },
  ).lean();

  if (!dismissed) {
    const existing = await NotificationDeadLetterModel.exists({
      _id: deadLetterId,
    });

    if (!existing) {
      throw new NotificationDeadLetterDismissError("DEAD_LETTER_NOT_FOUND");
    }

    throw new NotificationDeadLetterDismissError("DEAD_LETTER_NOT_DISMISSIBLE");
  }

  return {
    deadLetterId: String(dismissed._id),
    status: "dismissed",
    dismissedAt: dismissed.dismissedAt ?? now,
  };
}
