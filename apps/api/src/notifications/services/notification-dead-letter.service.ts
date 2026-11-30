import { NotificationDeadLetterModel } from "../models/notification-dead-letter";

export interface RecordNotificationDeadLetterInput {
  jobId: string;
  queueName: string;
  jobName: string;
  notificationId?: string | null;
  attemptsMade: number;
  maxAttempts: number;
  failedReason: string;
  failedAt?: Date;
}

export async function recordNotificationDeadLetter(
  input: RecordNotificationDeadLetterInput,
): Promise<void> {
  const failedReason = input.failedReason.trim().slice(0, 2000);

  await NotificationDeadLetterModel.findOneAndUpdate(
    {
      jobId: input.jobId,
    },
    {
      $setOnInsert: {
        jobId: input.jobId,
        queueName: input.queueName,
        jobName: input.jobName,
        notificationId: input.notificationId ?? null,
        attemptsMade: input.attemptsMade,
        maxAttempts: input.maxAttempts,
        failedReason,
        failedAt: input.failedAt ?? new Date(),
        status: "open",
        replayCount: 0,
      },
    },
    {
      upsert: true,
      returnDocument: "after",
      runValidators: true,
      setDefaultsOnInsert: true,
    },
  );
}
