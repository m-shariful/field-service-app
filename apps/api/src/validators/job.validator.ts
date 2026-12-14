import type { JobPriority, JobStatus } from "../models/job";

const JOB_PRIORITIES = ["low", "medium", "high", "urgent"] as const;
const JOB_STATUSES = ["scheduled", "in_progress", "completed"] as const;

interface CreateJobInput {
  id?: string;
  title: string;
  scheduledAt: string;
  location: string;
  priority: JobPriority;
}

interface ValidationResult<T> {
  success: boolean;
  errors: Record<string, string>;
  data?: T;
}

function validateObjectBody(
  input: unknown,
  allowedFields: readonly string[],
): { body?: Record<string, unknown>; errors: Record<string, string> } {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return {
      errors: { body: "Request body must be an object" },
    };
  }

  const body = input as Record<string, unknown>;
  const errors: Record<string, string> = {};

  for (const field of Object.keys(body)) {
    if (!allowedFields.includes(field)) {
      errors[field] = "Unexpected field";
    }
  }

  return { body, errors };
}

export function validateCreateJobInput(
  input: unknown,
): ValidationResult<CreateJobInput> {
  const { body, errors } = validateObjectBody(input, [
    "id",
    "title",
    "scheduledAt",
    "location",
    "priority",
  ]);

  if (!body) {
    return { success: false, errors };
  }

  if (body.id !== undefined) {
    if (typeof body.id !== "string" || !body.id.trim()) {
      errors.id = "Job id must be a non-empty string";
    } else if (body.id.trim().length > 150) {
      errors.id = "Job id must be 150 characters or fewer";
    }
  }

  if (typeof body.title !== "string" || !body.title.trim()) {
    errors.title = "Title is required";
  } else if (body.title.trim().length > 200) {
    errors.title = "Title must be 200 characters or fewer";
  }

  if (typeof body.location !== "string" || !body.location.trim()) {
    errors.location = "Location is required";
  } else if (body.location.trim().length > 300) {
    errors.location = "Location must be 300 characters or fewer";
  }

  if (typeof body.scheduledAt !== "string" || !body.scheduledAt.trim()) {
    errors.scheduledAt = "Scheduled date and time is required";
  } else if (Number.isNaN(Date.parse(body.scheduledAt))) {
    errors.scheduledAt = "Scheduled date and time must be valid";
  }

  if (
    typeof body.priority !== "string" ||
    !JOB_PRIORITIES.includes(body.priority as JobPriority)
  ) {
    errors.priority = "Priority must be low, medium, high, or urgent";
  }

  if (Object.keys(errors).length > 0) {
    return { success: false, errors };
  }

  return {
    success: true,
    errors: {},
    data: {
      ...(typeof body.id === "string" ? { id: body.id.trim() } : {}),
      title: (body.title as string).trim(),
      scheduledAt: body.scheduledAt as string,
      location: (body.location as string).trim(),
      priority: body.priority as JobPriority,
    },
  };
}

interface UpdateJobStatusInput {
  status: JobStatus;
  baseVersion: number;
}

export function validateUpdateJobStatusInput(
  input: unknown,
): ValidationResult<UpdateJobStatusInput> {
  const { body, errors } = validateObjectBody(input, ["status", "baseVersion"]);

  if (!body) {
    return { success: false, errors };
  }

  if (
    typeof body.status !== "string" ||
    !JOB_STATUSES.includes(body.status as JobStatus)
  ) {
    errors.status = "Status must be scheduled, in_progress, or completed";
  }

  if (
    typeof body.baseVersion !== "number" ||
    !Number.isInteger(body.baseVersion) ||
    body.baseVersion < 1
  ) {
    errors.baseVersion = "baseVersion must be a positive integer";
  }

  if (Object.keys(errors).length > 0) {
    return { success: false, errors };
  }

  return {
    success: true,
    errors: {},
    data: {
      status: body.status as JobStatus,
      baseVersion: body.baseVersion as number,
    },
  };
}

export function validateDeleteJobInput(
  input: unknown,
): ValidationResult<{ baseVersion: number }> {
  const { body, errors } = validateObjectBody(input, ["baseVersion"]);

  if (!body) {
    return { success: false, errors };
  }

  if (
    typeof body.baseVersion !== "number" ||
    !Number.isInteger(body.baseVersion) ||
    body.baseVersion < 1
  ) {
    errors.baseVersion = "baseVersion must be a positive integer";
  }

  if (Object.keys(errors).length > 0) {
    return { success: false, errors };
  }

  return {
    success: true,
    errors: {},
    data: {
      baseVersion: body.baseVersion as number,
    },
  };
}
