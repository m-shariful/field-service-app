import {
  IdempotencyInProgressError,
  IdempotencyKeyReuseError,
  executeIdempotently,
} from "../services/idempotency.service";
import {
  JobDeletedError,
  JobVersionConflictError,
  createJob,
  deleteJob,
  getJobById,
  getJobs,
  updateJobStatus,
} from "../services/job.service";
import { sendError, sendSuccess } from "../utils/api-response";
import {
  validateCreateJobInput,
  validateDeleteJobInput,
  validateUpdateJobStatusInput,
} from "../validators/job.validator";

import type { Response } from "express";
import { pullJobChanges } from "../services/job-sync.service";
import type { AuthenticatedRequest } from "../types/auth";
import { serializeJobResponse } from "../utils/response-serializers";
import { decodeJobSyncCursor } from "../utils/sync-cursor";

function getAuthenticatedUserId(req: AuthenticatedRequest): string | undefined {
  return req.user?.id;
}

function getIdempotencyKey(req: AuthenticatedRequest): string | undefined {
  const value = req.header("Idempotency-Key");

  return value?.trim() || undefined;
}

function handleIdempotencyError(
  res: Response,
  error: unknown,
): Response | null {
  if (error instanceof IdempotencyKeyReuseError) {
    return sendError(
      res,
      "IDEMPOTENCY_KEY_REUSED",
      "The same idempotency key was used with different request data",
      409,
    );
  }

  if (error instanceof IdempotencyInProgressError) {
    return sendError(
      res,
      "IDEMPOTENCY_REQUEST_IN_PROGRESS",
      "The same mutation is currently being processed",
      409,
    );
  }

  return null;
}

export async function listJobs(req: AuthenticatedRequest, res: Response) {
  const userId = getAuthenticatedUserId(req);

  if (!userId) {
    return sendError(res, "UNAUTHORIZED", "Authentication required", 401);
  }

  const accessScope = {
    userId,
    role: req.user!.role,
  };

  return sendSuccess(
    res,
    (await getJobs(accessScope)).map(serializeJobResponse),
  );
}

export async function getJob(req: AuthenticatedRequest, res: Response) {
  const userId = getAuthenticatedUserId(req);

  if (!userId) {
    return sendError(res, "UNAUTHORIZED", "Authentication required", 401);
  }

  const { id } = req.params;

  if (typeof id !== "string") {
    return sendError(res, "INVALID_JOB_ID", "Invalid job id", 400);
  }

  const accessScope = {
    userId,
    role: req.user!.role,
  };

  const job = await getJobById(id, accessScope);

  if (!job) {
    return sendError(res, "JOB_NOT_FOUND", "Job not found", 404);
  }

  return sendSuccess(res, serializeJobResponse(job));
}

export async function createJobController(
  req: AuthenticatedRequest,
  res: Response,
) {
  const userId = getAuthenticatedUserId(req);

  if (!userId) {
    return sendError(res, "UNAUTHORIZED", "Authentication required", 401);
  }

  const validation = validateCreateJobInput(req.body);

  if (!validation.success || !validation.data) {
    return sendError(
      res,
      "VALIDATION_ERROR",
      "Invalid job data",
      400,
      validation.errors,
    );
  }

  try {
    const result = await executeIdempotently({
      userId,
      key: getIdempotencyKey(req),
      scope: "jobs:create",
      requestPayload: validation.data,

      execute: async () => {
        const job = await createJob(userId, validation.data!);

        return {
          statusCode: 201,
          body: {
            data: serializeJobResponse(job),
          },
        };
      },
    });

    return res.status(result.statusCode).json(result.body);
  } catch (error) {
    const idempotencyResponse = handleIdempotencyError(res, error);

    if (idempotencyResponse) {
      return idempotencyResponse;
    }

    if (error instanceof Error && error.message === "JOB_ID_ALREADY_EXISTS") {
      return sendError(
        res,
        "JOB_ID_ALREADY_EXISTS",
        "The supplied job id is already in use",
        409,
      );
    }

    throw error;
  }
}

export async function updateJobStatusController(
  req: AuthenticatedRequest,
  res: Response,
) {
  const userId = getAuthenticatedUserId(req);

  if (!userId) {
    return sendError(res, "UNAUTHORIZED", "Authentication required", 401);
  }

  const { id } = req.params;

  if (typeof id !== "string") {
    return sendError(res, "INVALID_JOB_ID", "Invalid job id", 400);
  }

  const validation = validateUpdateJobStatusInput(req.body);

  if (!validation.success || !validation.data) {
    return sendError(
      res,
      "VALIDATION_ERROR",
      "Invalid job data",
      400,
      validation.errors,
    );
  }

  try {
    const result = await executeIdempotently({
      userId,
      key: getIdempotencyKey(req),
      scope: `jobs:update-status:${id}`,
      requestPayload: validation.data,

      execute: async () => {
        let job: Awaited<ReturnType<typeof updateJobStatus>>;

        try {
          const { status, baseVersion } = validation.data!;
          const accessScope = {
            userId,
            role: req.user!.role,
          };

          job = await updateJobStatus(id, accessScope, status, baseVersion);
        } catch (error) {
          if (error instanceof JobDeletedError) {
            return {
              statusCode: 409,
              body: {
                error: {
                  code: "JOB_ALREADY_DELETED",
                  message: "This job has already been deleted.",
                },
              },
            };
          }

          if (error instanceof JobVersionConflictError) {
            return {
              statusCode: 409,
              body: {
                error: {
                  code: "JOB_VERSION_CONFLICT",
                  message:
                    "This job was changed on the server. Refresh and resolve the conflict before retrying.",
                  details: {
                    expectedVersion: String(error.expectedVersion),
                    currentVersion: String(error.currentVersion),
                  },
                },
              },
            };
          }

          return {
            statusCode: 400,
            body: {
              error: {
                code: "INVALID_STATUS_TRANSITION",
                message:
                  error instanceof Error
                    ? error.message
                    : "Invalid job status transition",
              },
            },
          };
        }

        if (!job) {
          return {
            statusCode: 404,
            body: {
              error: {
                code: "JOB_NOT_FOUND",
                message: "Job not found",
              },
            },
          };
        }

        return {
          statusCode: 200,
          body: {
            data: serializeJobResponse(job),
          },
        };
      },
    });

    return res.status(result.statusCode).json(result.body);
  } catch (error) {
    const idempotencyResponse = handleIdempotencyError(res, error);

    if (idempotencyResponse) {
      return idempotencyResponse;
    }

    throw error;
  }
}

export async function syncJobs(req: AuthenticatedRequest, res: Response) {
  const userId = getAuthenticatedUserId(req);

  if (!userId) {
    return sendError(res, "UNAUTHORIZED", "Authentication required", 401);
  }

  const rawCursor = req.query.cursor;

  let cursor: string | undefined;

  if (typeof rawCursor === "string") {
    cursor = rawCursor;
  } else if (rawCursor !== undefined) {
    return sendError(res, "INVALID_SYNC_CURSOR", "Invalid sync cursor", 400);
  }

  let limit: number | undefined;

  const rawLimit = req.query.limit;

  if (rawLimit !== undefined) {
    if (typeof rawLimit !== "string") {
      return sendError(res, "INVALID_SYNC_LIMIT", "Invalid sync limit", 400);
    }

    const parsedLimit = Number(rawLimit);

    if (
      !Number.isInteger(parsedLimit) ||
      parsedLimit < 1 ||
      parsedLimit > 100
    ) {
      return sendError(
        res,
        "INVALID_SYNC_LIMIT",
        "Sync limit must be between 1 and 100",
        400,
      );
    }

    limit = parsedLimit;
  }

  try {
    /**
     * Decode here as well so malformed cursors fail
     * at the HTTP boundary rather than becoming
     * database query errors.
     */
    if (cursor) {
      decodeJobSyncCursor(cursor);
    }

    const result = await pullJobChanges(userId, {
      cursor,
      limit,
    });

    return sendSuccess(res, result);
  } catch (error) {
    if (error instanceof Error && error.message === "INVALID_SYNC_CURSOR") {
      return sendError(res, "INVALID_SYNC_CURSOR", "Invalid sync cursor", 400);
    }

    throw error;
  }
}

export async function deleteJobController(
  req: AuthenticatedRequest,
  res: Response,
) {
  const userId = getAuthenticatedUserId(req);

  if (!userId) {
    return sendError(res, "UNAUTHORIZED", "Authentication required", 401);
  }

  const { id } = req.params;

  if (typeof id !== "string") {
    return sendError(res, "INVALID_JOB_ID", "Invalid job id", 400);
  }

  const validation = validateDeleteJobInput(req.body);

  if (!validation.success || !validation.data) {
    return sendError(
      res,
      "VALIDATION_ERROR",
      "Invalid delete request",
      400,
      validation.errors,
    );
  }

  try {
    const result = await executeIdempotently({
      userId,
      key: getIdempotencyKey(req),
      scope: `jobs:delete:${id}`,
      requestPayload: validation.data,

      execute: async () => {
        try {
          const accessScope = {
            userId,
            role: req.user!.role,
          };
          const job = await deleteJob(
            id,
            accessScope,
            validation.data!.baseVersion,
          );

          if (!job) {
            return {
              statusCode: 404,
              body: {
                error: {
                  code: "JOB_NOT_FOUND",
                  message: "Job not found",
                },
              },
            };
          }

          return {
            statusCode: 200,
            body: {
              data: serializeJobResponse(job),
            },
          };
        } catch (error) {
          if (error instanceof JobVersionConflictError) {
            return {
              statusCode: 409,
              body: {
                error: {
                  code: "JOB_VERSION_CONFLICT",
                  message:
                    "This job was changed on the server. Refresh before deleting it.",
                  details: {
                    expectedVersion: String(error.expectedVersion),
                    currentVersion: String(error.currentVersion),
                  },
                },
              },
            };
          }

          throw error;
        }
      },
    });

    return res.status(result.statusCode).json(result.body);
  } catch (error) {
    const idempotencyResponse = handleIdempotencyError(res, error);

    if (idempotencyResponse) {
      return idempotencyResponse;
    }

    throw error;
  }
}
