import { Job, JobModel, JobPriority, JobStatus } from "../models/job";

import { randomUUID } from "node:crypto";
import type { UserRole } from "../models/user";
import { transitionJobStatus } from "./job-status.service";

export interface JobAccessScope {
  userId: string;
  role: UserRole;
}

function buildJobAccessFilter(scope: JobAccessScope): Record<string, unknown> {
  if (scope.role === "admin") {
    return {};
  }

  return { userId: scope.userId };
}

export class JobVersionConflictError extends Error {
  constructor(
    public readonly expectedVersion: number,
    public readonly currentVersion: number,
  ) {
    super("JOB_VERSION_CONFLICT");
    this.name = "JobVersionConflictError";
  }
}

export class JobDeletedError extends Error {
  constructor() {
    super("JOB_ALREADY_DELETED");
    this.name = "JobDeletedError";
  }
}

export async function getJobs(scope: JobAccessScope): Promise<Job[]> {
  return await JobModel.find({
    ...buildJobAccessFilter(scope),
    deletedAt: null,
  }).lean<Job[]>();
}

export async function getJobById(
  id: string,
  scope: JobAccessScope,
): Promise<Job | undefined> {
  return (
    (await JobModel.findOne({
      id,
      ...buildJobAccessFilter(scope),
      deletedAt: null,
    }).lean<Job>()) || undefined
  );
}

export async function createJob(
  userId: string,
  input: {
    id?: string;
    title: string;
    scheduledAt: string;
    location: string;
    priority: JobPriority;
  },
): Promise<Job> {
  const jobId = input.id ?? `job-${Date.now()}`;

  /**
   * A client-created offline job carries its stable local id.
   *
   * This gives us an additional layer of protection:
   * even if the idempotency record is lost during a crash,
   * retrying the same create request cannot create another
   * copy of the same local mutation.
   */
  if (input.id) {
    const existingJob = await JobModel.findOne({
      id: jobId,
    });

    if (existingJob) {
      if (existingJob.userId !== userId) {
        throw new Error("JOB_ID_ALREADY_EXISTS");
      }

      const sameRequest =
        existingJob.deletedAt === null &&
        existingJob.title === input.title &&
        existingJob.scheduledAt === input.scheduledAt &&
        existingJob.location === input.location &&
        existingJob.priority === input.priority &&
        existingJob.status === "scheduled";

      if (sameRequest) {
        return existingJob.toObject();
      }

      throw new Error("JOB_ID_ALREADY_EXISTS");
    }
  }

  const job = await JobModel.create({
    id: jobId,
    userId,
    title: input.title,
    scheduledAt: input.scheduledAt,
    location: input.location,
    status: "scheduled",
    priority: input.priority,
  });

  return job.toObject();
}

export async function updateJobStatus(
  id: string,
  scope: JobAccessScope,
  newStatus: JobStatus,
  baseVersion: number,
): Promise<Job | undefined> {
  const currentJob = await JobModel.findOne({
    id,
    ...buildJobAccessFilter(scope),
  }).lean<Job>();

  if (!currentJob) {
    return undefined;
  }

  /**
   * A deleted job cannot be updated.
   */
  if (currentJob.deletedAt != null) {
    throw new JobDeletedError();
  }

  /**
   * Step 1: Check the revision the client edited.
   */
  if (currentJob.version !== baseVersion) {
    throw new JobVersionConflictError(baseVersion, currentJob.version);
  }

  /**
   * Repeating the same state while still on the expected
   * revision is a no-op. It does not create a new version.
   */
  if (currentJob.status === newStatus) {
    return currentJob;
  }

  /**
   * Step 2: Enforce the existing business state machine.
   */
  const nextStatus = transitionJobStatus(currentJob.status, newStatus);
  const occurredAt = new Date();

  /**
   * Step 3: Compare-and-set.
   *
   * The update succeeds only if the document still has
   * the version we inspected above.
   *
   * This second check prevents a concurrent request from
   * slipping between our read and write.
   */
  const updatedJob = await JobModel.findOneAndUpdate(
    {
      id,
      ...buildJobAccessFilter(scope),
      version: baseVersion,
      deletedAt: null,
    },
    {
      $set: {
        status: nextStatus,
      },
      $inc: {
        version: 1,
      },
      $push: {
        notificationEvents: {
          eventId: randomUUID(),
          type: "JOB_STATUS_CHANGED",
          fromStatus: currentJob.status,
          toStatus: nextStatus,
          scheduledAt: currentJob.scheduledAt,
          version: baseVersion + 1,
          occurredAt,
          processedAt: null,
        },
      },
    },
    {
      returnDocument: "after", // Mongoose v7+ uses returnDocument instead of "new: true"
      runValidators: true,
    },
  ).lean<Job>();

  if (updatedJob) {
    return updatedJob;
  }

  /**
   * Another writer won the race after our initial read.
   */
  const latestJob = await JobModel.findOne({
    id,
    ...buildJobAccessFilter(scope),
    deletedAt: null,
  }).lean<Job>();

  if (!latestJob) {
    return undefined;
  }

  if (latestJob.deletedAt != null) {
    throw new JobDeletedError();
  }

  throw new JobVersionConflictError(baseVersion, latestJob.version);
}

export async function deleteJob(
  id: string,
  scope: JobAccessScope,
  baseVersion: number,
): Promise<Job | undefined> {
  const currentJob = await JobModel.findOne({
    id,
    ...buildJobAccessFilter(scope),
  }).lean<Job>();

  if (!currentJob) {
    return undefined;
  }

  // Deleting a tombstone again is a successful no-op.
  if (currentJob.deletedAt != null) {
    return currentJob;
  }

  if (currentJob.version !== baseVersion) {
    throw new JobVersionConflictError(baseVersion, currentJob.version);
  }

  const deletedJob = await JobModel.findOneAndUpdate(
    {
      id,
      ...buildJobAccessFilter(scope),
      version: baseVersion,
      deletedAt: null,
    },
    {
      $set: {
        deletedAt: new Date(),
      },
      $inc: {
        version: 1,
      },
    },
    {
      returnDocument: "after", // Mongoose v7+ uses returnDocument instead of "new: true"
      runValidators: true,
    },
  ).lean<Job>();

  if (deletedJob) {
    return deletedJob;
  }

  // Another request may have changed or deleted this job
  // after our first read.
  const latestJob = await JobModel.findOne({
    id,
    ...buildJobAccessFilter(scope),
  }).lean<Job>();

  if (!latestJob) {
    return undefined;
  }

  if (latestJob.deletedAt != null) {
    return latestJob;
  }

  throw new JobVersionConflictError(baseVersion, latestJob.version);
}

// export async function updateJobStatus(
//   id: string,
//   userId: string,
//   newStatus: JobStatus,
// ): Promise<Job | undefined> {
//   const job = await getJobById(id, userId);

//   if (!job) {
//     return undefined;
//   }

//   /**
//    * Setting the same state twice is intentionally idempotent.
//    *
//    * This is important when the mobile app retries a mutation
//    * after the server processed it but the response was lost.
//    */
//   if (job.status === newStatus) {
//     return job;
//   }

//   const nextStatus = transitionJobStatus(job.status, newStatus);

//   const updatedJob = await JobModel.findOneAndUpdate(
//     {
//       id,
//       userId,
//     },
//     {
//       $set: {
//         status: nextStatus,
//       },
//     },
//     {
//       new: true,
//     },
//   ).lean<Job>();

//   return updatedJob || undefined;
// }

/**
 * STATIC DATA
 */

// import type { Job, JobStatus } from "../models/job";

// import { transitionJobStatus } from "./job-status.service";

// const jobs: Job[] = [
//   {
//     id: "job-001",
//     title: "AC Unit Inspection",
//     scheduledAt: "2026-08-24T10:00:00+06:00",
//     location: "Mohammadpur, Rajshahi",
//     status: "scheduled",
//     priority: "high",
//   },
//   {
//     id: "job-002",
//     title: "Electrical Maintenance",
//     scheduledAt: "2026-08-24T14:30:00+06:00",
//     location: "Rajshahi City",
//     status: "in_progress",
//     priority: "normal",
//   },
//   {
//     id: "job-003",
//     title: "Generator Service",
//     scheduledAt: "2026-08-25T09:00:00+06:00",
//     location: "Boalia, Rajshahi",
//     status: "completed",
//     priority: "low",
//   },
// ];

// export function getJobs(): Job[] {
//   return jobs;
// }

// export function getJobById(id: string): Job | undefined {
//   return jobs.find((job) => job.id === id);
// }

// export function updateJobStatus(
//   id: string,
//   newStatus: JobStatus,
// ): Job | undefined {
//   const job = getJobById(id);

//   if (!job) {
//     throw new Error("Job not found");
//   }

//   // We're deliberately allowing the service to mutate the in-memory job.
//   job.status = transitionJobStatus(job.status, newStatus); // This is currently our temporary in-memory persistence.

//   return job;
// }

// Later, when MongoDB/PostgreSQL is introduced, this updateJobStatus function will become something like:

// find job
//    ↓
// validate transition
//    ↓
// database update
//    ↓
// return updated job

// The business rule itself remains separate.
