import type { Request, Response } from "express";
import type {
  NotificationJobData,
  NotificationJobName,
} from "../../queues/notification.queue";
import { sendError, sendSuccess } from "../../utils/api-response";
import {
  NotificationDeadLetterDismissError,
  dismissNotificationDeadLetter,
} from "../services/notification-dead-letter-dismiss.service";
import {
  NotificationDeadLetterReplayError,
  replayNotificationDeadLetter,
} from "../services/notification-dead-letter-replay.service";

import type { Queue } from "bullmq";
import { isValidObjectId } from "mongoose";
import type { AuthenticatedRequest } from "../../types/auth";
import type { NotificationDeadLetterStatus } from "../models/notification-dead-letter";
import { listNotificationDeadLetters } from "../services/notification-dead-letter-list.service";
import { getNotificationQueueStatistics } from "../services/notification-observability.service";

type NotificationQueue = Pick<
  Queue<NotificationJobData, void, NotificationJobName>,
  "name" | "getJobCounts" | "isPaused"
>;

const DEAD_LETTER_STATUSES: NotificationDeadLetterStatus[] = [
  "open",
  "replaying",
  "replayed",
  "dismissed",
];

function getQueryString(
  query: Request["query"],
  key: string,
): string | undefined {
  const value = query[key];

  return typeof value === "string" ? value : undefined;
}

function hasNonStringQueryValue(
  query: Request["query"],
  keys: string[],
): boolean {
  return keys.some(
    (key) => query[key] !== undefined && typeof query[key] !== "string",
  );
}

export async function getNotificationQueueStatisticsController(
  req: AuthenticatedRequest,
  res: Response,
) {
  const queue = req.app.locals.notificationQueue as
    | NotificationQueue
    | undefined;

  if (!queue) {
    return sendError(
      res,
      "NOTIFICATION_QUEUE_UNAVAILABLE",
      "Notification queue is unavailable",
      503,
    );
  }

  const statistics = await getNotificationQueueStatistics(queue);

  return sendSuccess(res, statistics);
}

export async function listNotificationDeadLettersController(
  req: AuthenticatedRequest,
  res: Response,
) {
  if (
    hasNonStringQueryValue(req.query, ["page", "limit", "status", "from", "to"])
  ) {
    return sendError(
      res,
      "INVALID_QUERY_PARAMETER",
      "Query parameters must be provided only once as strings",
      400,
    );
  }

  const pageValue = getQueryString(req.query, "page");
  const limitValue = getQueryString(req.query, "limit");
  const statusValue = getQueryString(req.query, "status");
  const fromValue = getQueryString(req.query, "from");
  const toValue = getQueryString(req.query, "to");

  const page = pageValue === undefined ? 1 : Number(pageValue);
  const limit = limitValue === undefined ? 20 : Number(limitValue);

  if (!Number.isSafeInteger(page) || page < 1) {
    return sendError(
      res,
      "INVALID_QUERY_PARAMETER",
      "page must be a positive integer",
      400,
    );
  }

  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    return sendError(
      res,
      "INVALID_QUERY_PARAMETER",
      "limit must be an integer between 1 and 100",
      400,
    );
  }

  if (
    statusValue !== undefined &&
    !DEAD_LETTER_STATUSES.includes(statusValue as NotificationDeadLetterStatus)
  ) {
    return sendError(
      res,
      "INVALID_QUERY_PARAMETER",
      "status must be open, replaying, replayed, or dismissed",
      400,
    );
  }

  const from = fromValue === undefined ? undefined : new Date(fromValue);
  const to = toValue === undefined ? undefined : new Date(toValue);

  if (from && Number.isNaN(from.getTime())) {
    return sendError(
      res,
      "INVALID_QUERY_PARAMETER",
      "from must be a valid date",
      400,
    );
  }

  if (to && Number.isNaN(to.getTime())) {
    return sendError(
      res,
      "INVALID_QUERY_PARAMETER",
      "to must be a valid date",
      400,
    );
  }

  if (from && to && from > to) {
    return sendError(
      res,
      "INVALID_DATE_RANGE",
      "from must be earlier than or equal to to",
      400,
    );
  }

  const result = await listNotificationDeadLetters({
    page,
    limit,
    status: statusValue as NotificationDeadLetterStatus | undefined,
    from,
    to,
  });

  return sendSuccess(res, result);
}

export async function replayNotificationDeadLetterController(
  req: AuthenticatedRequest,
  res: Response,
) {
  const queue = req.app.locals.notificationQueue as
    | Pick<
        Queue<NotificationJobData, void, NotificationJobName>,
        "add" | "getJob"
      >
    | undefined;

  try {
    const deadLetterId = req.params.id;

    if (
      typeof deadLetterId !== "string" ||
      !deadLetterId.trim() ||
      !isValidObjectId(deadLetterId)
    ) {
      return sendError(
        res,
        "INVALID_DEAD_LETTER_ID",
        "A valid dead-letter ID is required",
        400,
      );
    }

    if (!queue) {
      return sendError(
        res,
        "NOTIFICATION_QUEUE_UNAVAILABLE",
        "Notification queue is unavailable",
        503,
      );
    }

    const actorId = req.user?.id;

    if (!actorId) {
      return sendError(res, "UNAUTHORIZED", "Authentication is required", 401);
    }

    const result = await replayNotificationDeadLetter(deadLetterId, queue, {
      actorId,
    });

    return sendSuccess(res, result);
  } catch (error) {
    if (error instanceof NotificationDeadLetterReplayError) {
      const statusCode =
        error.code === "DEAD_LETTER_NOT_FOUND"
          ? 404
          : error.code === "DEAD_LETTER_REPLAY_UNSUPPORTED"
            ? 422
            : 409;

      return sendError(
        res,
        error.code,
        "The dead-letter record cannot be replayed",
        statusCode,
      );
    }

    throw error;
  }
}

export async function dismissNotificationDeadLetterController(
  req: AuthenticatedRequest,
  res: Response,
) {
  try {
    const deadLetterId = req.params.id;

    if (
      typeof deadLetterId !== "string" ||
      !deadLetterId.trim() ||
      !isValidObjectId(deadLetterId)
    ) {
      return sendError(
        res,
        "INVALID_DEAD_LETTER_ID",
        "A valid dead-letter ID is required",
        400,
      );
    }

    const actorId = req.user?.id;

    if (!actorId) {
      return sendError(res, "UNAUTHORIZED", "Authentication is required", 401);
    }

    const result = await dismissNotificationDeadLetter(deadLetterId, {
      actorId,
    });

    return sendSuccess(res, result);
  } catch (error) {
    if (error instanceof NotificationDeadLetterDismissError) {
      const statusCode = error.code === "DEAD_LETTER_NOT_FOUND" ? 404 : 409;

      return sendError(
        res,
        error.code,
        "The dead-letter record cannot be dismissed",
        statusCode,
      );
    }

    throw error;
  }
}
