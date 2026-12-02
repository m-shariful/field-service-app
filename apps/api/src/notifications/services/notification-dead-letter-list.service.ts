import {
  NotificationDeadLetterModel,
  type NotificationDeadLetter,
  type NotificationDeadLetterStatus,
} from "../models/notification-dead-letter";

export interface ListNotificationDeadLettersInput {
  page: number;
  limit: number;
  status?: NotificationDeadLetterStatus;
  from?: Date;
  to?: Date;
}

export interface NotificationDeadLetterListResult {
  items: NotificationDeadLetter[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasNextPage: boolean;
    hasPreviousPage: boolean;
  };
}

export async function listNotificationDeadLetters(
  input: ListNotificationDeadLettersInput,
): Promise<NotificationDeadLetterListResult> {
  const filter: {
    status?: NotificationDeadLetterStatus;
    failedAt?: {
      $gte?: Date;
      $lte?: Date;
    };
  } = {};

  if (input.status) {
    filter.status = input.status;
  }

  if (input.from || input.to) {
    filter.failedAt = {
      ...(input.from ? { $gte: input.from } : {}),
      ...(input.to ? { $lte: input.to } : {}),
    };
  }

  const skip = (input.page - 1) * input.limit;

  const [items, total] = await Promise.all([
    NotificationDeadLetterModel.find(filter)
      .select(
        "jobId queueName jobName notificationId attemptsMade maxAttempts failedReason failedAt status replayCount lastReplayedAt replayedJobId dismissedAt auditHistory createdAt updatedAt",
      )
      .sort({ failedAt: -1, _id: -1 })
      .skip(skip)
      .limit(input.limit)
      .lean()
      .exec(),
    NotificationDeadLetterModel.countDocuments(filter),
  ]);

  const totalPages = Math.ceil(total / input.limit);

  return {
    items,
    pagination: {
      page: input.page,
      limit: input.limit,
      total,
      totalPages,
      hasNextPage: input.page < totalPages,
      hasPreviousPage: input.page > 1 && total > 0,
    },
  };
}
