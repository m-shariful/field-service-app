import { describe, expect, it } from "vitest";

import request from "supertest";
import app from "../app";
import { JobModel } from "../models/job";

// Manual Test
// describe("API test setup", () => {
//   it("runs successfully", () => {
//     expect(true).toBe(true);
//   });
// });

// Real end-point test for GET /api/jobs with supertest
// describe("GET /api/jobs", () => {
//   it("returns a successful response", async () => {
//     const response = await request(app).get("/api/jobs");

//     console.log("Response body:", response.body); // Log the response body for debugging

//     expect(response.status).toBe(200);
//     expect(response.body).toHaveProperty("data");
//     expect(Array.isArray(response.body.data)).toBe(true);
//   });
// });

/**
 * Notice that we're testing the API contract, not implementation details.
 * We're not asserting how's JobModel.find() is called.
 * We're asserting what a client actually cares about: the HTTP response.
 * And this is called integration testing, because we're testing the integration of multiple components
 * where multiple application layers participate (Express, controllers, services, database).
 * This is different from unit testing, where we would test each component in isolation.
 * Integration tests are slower than unit tests, but they give us more confidence that the system works as a whole.
 */

async function createTestUser(name: string, email: string) {
  const response = await request(app).post("/api/auth/register").send({
    name,
    email,
    password: "password123",
  });

  expect(response.status).toBe(201);

  return {
    user: response.body.data.user,
    accesstoken: response.body.data.accessToken,
    refreshToken: response.body.data.refreshToken,
  };
}

describe("GET /api/jobs", () => {
  it("returns an empty job list when no jobs exist", async () => {
    const { accesstoken } = await createTestUser(
      "Test User",
      "job@example.com",
    );

    const response = await request(app)
      .get("/api/jobs")
      .set("Authorization", `Bearer ${accesstoken}`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      data: [],
    });
  });

  it("returns jobs from the database", async () => {
    const { user, accesstoken } = await createTestUser(
      "Test User",
      "job@example.com",
    );
    await JobModel.create({
      id: "job-test-001",
      userId: user.id,
      title: "Test AC Inspection",
      scheduledAt: "2026-09-10T10:00:00+06:00",
      location: "Rajshahi City",
      status: "scheduled",
      priority: "high",
    });

    const response = await request(app)
      .get("/api/jobs")
      .set("Authorization", `Bearer ${accesstoken}`);

    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(1);

    expect(response.body.data[0]).toMatchObject({
      id: "job-test-001",
      title: "Test AC Inspection",
      location: "Rajshahi City",
      status: "scheduled",
      priority: "high",
    });
  });
});

// Test 1
// MongoDB → empty
//        ↓
// GET /jobs → []

// Test 2
// MongoDB → job-test-001
//        ↓
// GET /jobs → [job-test-001]

// Get job by ID
describe("GET /api/jobs/:id", () => {
  it("returns a job when the job exists", async () => {
    const { user, accesstoken } = await createTestUser(
      "Test User",
      "job@example.com",
    );

    await JobModel.create({
      id: "job-test-002",
      userId: user.id,
      title: "Test Job Details",
      scheduledAt: "2026-09-11T10:00:00+06:00",
      location: "Rajshahi City",
      status: "scheduled",
      priority: "medium",
    });

    const response = await request(app)
      .get("/api/jobs/job-test-002")
      .set("Authorization", `Bearer ${accesstoken}`);

    expect(response.status).toBe(200);

    expect(response.body).toMatchObject({
      data: {
        id: "job-test-002",
        title: "Test Job Details",
        location: "Rajshahi City",
        status: "scheduled",
        priority: "medium",
      },
    });
  });

  it("returns 404 when the job does not exist", async () => {
    const { accesstoken } = await createTestUser(
      "Test User",
      "job@example.com",
    );

    const response = await request(app)
      .get("/api/jobs/job-does-not-exist")
      .set("Authorization", `Bearer ${accesstoken}`);

    expect(response.status).toBe(404);

    expect(response.body).toEqual({
      error: {
        code: "JOB_NOT_FOUND",
        message: "Job not found",
      },
    });
  });
});

// Create job
describe("POST /api/jobs", () => {
  it("creates a job with valid input", async () => {
    const { accesstoken } = await createTestUser(
      "Test User",
      "job@example.com",
    );
    const response = await request(app)
      .post("/api/jobs")
      .send({
        title: "New AC Installation",
        scheduledAt: "2026-09-15T10:00:00+06:00",
        location: "Rajshahi City",
        priority: "high",
      })
      .set("Authorization", `Bearer ${accesstoken}`);

    expect(response.status).toBe(201);

    expect(response.body.data).toMatchObject({
      title: "New AC Installation",
      scheduledAt: "2026-09-15T10:00:00+06:00",
      location: "Rajshahi City",
      status: "scheduled",
      priority: "high",
    });

    expect(response.body.data.id).toMatch(/^job-\d+$/);

    expect(response.body.data).not.toHaveProperty("userId");
    expect(response.body.data).not.toHaveProperty("notificationEvents");
    expect(response.body.data).not.toHaveProperty("passwordHash");

    const createdJob = await JobModel.findOne({
      title: "New AC Installation",
    }).lean();

    expect(createdJob).not.toBeNull();
    expect(createdJob?.status).toBe("scheduled");
  });

  it("rejects invalid job input", async () => {
    const { accesstoken } = await createTestUser(
      "Test User",
      "job@example.com",
    );
    const response = await request(app)
      .post("/api/jobs")
      .send({
        title: "   ",
        scheduledAt: "not-a-date",
        location: "",
        priority: "critical",
      })
      .set("Authorization", `Bearer ${accesstoken}`);

    expect(response.status).toBe(400);

    expect(response.body).toEqual({
      error: {
        code: "VALIDATION_ERROR",
        message: "Invalid job data",
        details: {
          title: "Title is required",
          location: "Location is required",
          scheduledAt: "Scheduled date and time must be valid",
          priority: "Priority must be low, medium, high, or urgent",
        },
      },
    });
  });

  // Test suite with malformed request-body coverage. This protects the API boundary against clients sending empty, missing, or incorrectly typed payloads.
  it("rejects an empty request body", async () => {
    const { accesstoken } = await createTestUser(
      "Test User",
      "job@example.com",
    );
    const response = await request(app)
      .post("/api/jobs")
      .send({})
      .set("Authorization", `Bearer ${accesstoken}`);

    expect(response.status).toBe(400);

    expect(response.body).toEqual({
      error: {
        code: "VALIDATION_ERROR",
        message: "Invalid job data",
        details: {
          title: "Title is required",
          location: "Location is required",
          scheduledAt: "Scheduled date and time is required",
          priority: "Priority must be low, medium, high, or urgent",
        },
      },
    });
  });

  it("rejects a non-object request body", async () => {
    const { accesstoken } = await createTestUser(
      "Test User",
      "job@example.com",
    );
    const response = await request(app)
      .post("/api/jobs")
      .send([])
      .set("Authorization", `Bearer ${accesstoken}`);

    expect(response.status).toBe(400);

    expect(response.body).toEqual({
      error: {
        code: "VALIDATION_ERROR",
        message: "Invalid job data",
        details: {
          body: "Request body must be an object",
        },
      },
    });
  });

  it("rejects server-controlled fields during job creation", async () => {
    const { accesstoken } = await createTestUser(
      "Mass Assignment User",
      "mass-assignment-create@example.com",
    );

    const response = await request(app)
      .post("/api/jobs")
      .set("Authorization", `Bearer ${accesstoken}`)
      .send({
        title: "Attempted Privilege Assignment",
        scheduledAt: "2026-09-20T10:00:00+06:00",
        location: "Rajshahi",
        priority: "high",
        userId: "another-user-id",
        status: "completed",
        version: 99,
        deletedAt: "2026-09-20T10:00:00.000Z",
        notificationEvents: [],
      });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("VALIDATION_ERROR");
    expect(response.body.error.details).toMatchObject({
      userId: "Unexpected field",
      status: "Unexpected field",
      version: "Unexpected field",
      deletedAt: "Unexpected field",
      notificationEvents: "Unexpected field",
    });

    expect(
      await JobModel.findOne({ title: "Attempted Privilege Assignment" }),
    ).toBeNull();
  });
});

// Update job status
describe("PATCH /api/jobs/:id/status", () => {
  it("moves a scheduled job to in_progress", async () => {
    const { user, accesstoken } = await createTestUser(
      "Test User",
      "job@example.com",
    );
    await JobModel.create({
      id: "job-status-001",
      userId: user.id,
      title: "Start Test Job",
      scheduledAt: "2026-09-20T10:00:00+06:00",
      location: "Rajshahi City",
      status: "scheduled",
      priority: "medium",
    });

    const response = await request(app)
      .patch("/api/jobs/job-status-001/status")
      .send({
        status: "in_progress",
        baseVersion: 1,
      })
      .set("Authorization", `Bearer ${accesstoken}`);

    expect(response.status).toBe(200);

    expect(response.body.data).toMatchObject({
      id: "job-status-001",
      status: "in_progress",
    });

    const updatedJob = await JobModel.findOne({
      id: "job-status-001",
    })
      .select("+notificationEvents")
      .lean();

    expect(updatedJob?.status).toBe("in_progress");
    expect(updatedJob?.version).toBe(2);
    expect(updatedJob?.notificationEvents).toHaveLength(1);
    expect(updatedJob?.notificationEvents?.[0]).toMatchObject({
      type: "JOB_STATUS_CHANGED",
      fromStatus: "scheduled",
      toStatus: "in_progress",
      version: 2,
      processedAt: null,
    });
  });

  it("moves an in_progress job to completed", async () => {
    const { user, accesstoken } = await createTestUser(
      "Test User",
      "job@example.com",
    );
    await JobModel.create({
      id: "job-status-002",
      userId: user.id,
      title: "Complete Test Job",
      scheduledAt: "2026-09-20T11:00:00+06:00",
      location: "Rajshahi City",
      status: "in_progress",
      priority: "high",
    });

    const response = await request(app)
      .patch("/api/jobs/job-status-002/status")
      .send({
        status: "completed",
        baseVersion: 1,
      })
      .set("Authorization", `Bearer ${accesstoken}`);

    expect(response.status).toBe(200);

    expect(response.body.data).toMatchObject({
      id: "job-status-002",
      status: "completed",
    });
  });

  it("rejects an invalid status value", async () => {
    const { accesstoken } = await createTestUser(
      "Test User",
      "job@example.com",
    );
    const response = await request(app)
      .patch("/api/jobs/job-status-003/status")
      .send({
        status: "cancelled",
        baseVersion: 1,
      })
      .set("Authorization", `Bearer ${accesstoken}`);

    expect(response.status).toBe(400);

    expect(response.body).toEqual({
      error: {
        code: "VALIDATION_ERROR",
        message: "Invalid job data",
        details: {
          status: "Status must be scheduled, in_progress, or completed",
        },
      },
    });
  });

  it("rejects an invalid status transition", async () => {
    const { user, accesstoken } = await createTestUser(
      "Test User",
      "job@example.com",
    );
    await JobModel.create({
      id: "job-status-004",
      userId: user.id,
      title: "Invalid Transition Test",
      scheduledAt: "2026-09-20T12:00:00+06:00",
      location: "Rajshahi City",
      status: "scheduled",
      priority: "medium",
    });

    const response = await request(app)
      .patch("/api/jobs/job-status-004/status")
      .send({
        status: "completed",
        baseVersion: 1,
      })
      .set("Authorization", `Bearer ${accesstoken}`);

    expect(response.status).toBe(400);

    expect(response.body).toMatchObject({
      error: {
        code: "INVALID_STATUS_TRANSITION",
      },
    });
  });

  it("returns 404 when updating a nonexistent job", async () => {
    const { accesstoken } = await createTestUser(
      "Test User",
      "job@example.com",
    );
    const response = await request(app)
      .patch("/api/jobs/job-does-not-exist/status")
      .send({
        status: "in_progress",
        baseVersion: 1,
      })
      .set("Authorization", `Bearer ${accesstoken}`);

    expect(response.status).toBe(404);

    expect(response.body).toEqual({
      error: {
        code: "JOB_NOT_FOUND",
        message: "Job not found",
      },
    });
  });

  // stale-version tests
  it("returns 409 when the client submits a stale baseVersion", async () => {
    const { user, accesstoken } = await createTestUser(
      "Stale Version User",
      "stale-version@example.com",
    );

    await JobModel.create({
      id: "job-version-stale-001",
      userId: user.id,
      title: "Stale Version Test",
      scheduledAt: "2026-10-10T10:00:00.000Z",
      location: "Rajshahi",
      status: "scheduled",
      priority: "medium",
    });

    // First update: version 1 -> version 2.
    const firstResponse = await request(app)
      .patch("/api/jobs/job-version-stale-001/status")
      .set("Authorization", `Bearer ${accesstoken}`)
      .send({
        status: "in_progress",
        baseVersion: 1,
      });

    expect(firstResponse.status).toBe(200);
    expect(firstResponse.body.data.version).toBe(2);

    // This request still claims it edited version 1.
    const staleResponse = await request(app)
      .patch("/api/jobs/job-version-stale-001/status")
      .set("Authorization", `Bearer ${accesstoken}`)
      .send({
        status: "completed",
        baseVersion: 1,
      });

    expect(staleResponse.status).toBe(409);

    expect(staleResponse.body).toMatchObject({
      error: {
        code: "JOB_VERSION_CONFLICT",
        details: {
          expectedVersion: "1",
          currentVersion: "2",
        },
      },
    });

    // The rejected request must not overwrite the job.
    const savedJob = await JobModel.findOne({
      id: "job-version-stale-001",
    }).lean();

    expect(savedJob?.status).toBe("in_progress");
    expect(savedJob?.version).toBe(2);
  });

  // malformed-body tests
  it("rejects an empty status request body", async () => {
    const { accesstoken } = await createTestUser(
      "Test User",
      "job@example.com",
    );
    const response = await request(app)
      .patch("/api/jobs/job-status-005/status")
      .send({})
      .set("Authorization", `Bearer ${accesstoken}`);

    expect(response.status).toBe(400);

    expect(response.body).toEqual({
      error: {
        code: "VALIDATION_ERROR",
        message: "Invalid job data",
        details: {
          status: "Status must be scheduled, in_progress, or completed",
          baseVersion: "baseVersion must be a positive integer",
        },
      },
    });
  });

  it("rejects server-controlled fields during status updates", async () => {
    const { user, accesstoken } = await createTestUser(
      "Mass Assignment Update",
      "mass-assignment-update@example.com",
    );

    await JobModel.create({
      id: "job-mass-assignment-update",
      userId: user.id,
      title: "Protected Update",
      scheduledAt: "2026-09-20T10:00:00+06:00",
      location: "Rajshahi",
      status: "scheduled",
      priority: "high",
    });

    const response = await request(app)
      .patch("/api/jobs/job-mass-assignment-update/status")
      .set("Authorization", `Bearer ${accesstoken}`)
      .send({
        status: "in_progress",
        baseVersion: 1,
        userId: "another-user-id",
        version: 99,
        deletedAt: "2026-09-20T10:00:00.000Z",
      });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("VALIDATION_ERROR");
    expect(response.body.error.details).toMatchObject({
      userId: "Unexpected field",
      version: "Unexpected field",
      deletedAt: "Unexpected field",
    });

    const savedJob = await JobModel.findOne({
      id: "job-mass-assignment-update",
    }).lean();

    expect(savedJob?.status).toBe("scheduled");
    expect(savedJob?.version).toBe(1);
  });
});

describe("DELETE /api/jobs/:id input validation", () => {
  it("rejects unexpected fields in delete requests", async () => {
    const { user, accesstoken } = await createTestUser(
      "Mass Assignment Delete",
      "mass-assignment-delete@example.com",
    );

    await JobModel.create({
      id: "job-mass-assignment-delete",
      userId: user.id,
      title: "Protected Delete",
      scheduledAt: "2026-09-20T10:00:00+06:00",
      location: "Rajshahi",
      status: "scheduled",
      priority: "high",
    });

    const response = await request(app)
      .delete("/api/jobs/job-mass-assignment-delete")
      .set("Authorization", `Bearer ${accesstoken}`)
      .send({
        baseVersion: 1,
        userId: "another-user-id",
        deletedAt: "2026-09-20T10:00:00.000Z",
      });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("VALIDATION_ERROR");
    expect(response.body.error.details).toMatchObject({
      userId: "Unexpected field",
      deletedAt: "Unexpected field",
    });

    const savedJob = await JobModel.findOne({
      id: "job-mass-assignment-delete",
    }).lean();

    expect(savedJob?.deletedAt).toBeFalsy();
    expect(savedJob?.version).toBe(1);
  });
});

describe("Job ownership and tenant isolation", () => {
  it("does not allow one user to access another user's job", async () => {
    const owner = await createTestUser("Owner", "owner@example.com");
    const otherUser = await createTestUser("Other User", "other@example.com");

    await JobModel.create({
      id: "job-owned-by-owner",
      userId: owner.user.id,
      title: "Private Job",
      scheduledAt: "2026-09-20T10:00:00+06:00",
      location: "Rajshahi City",
      status: "scheduled",
      priority: "high",
    });

    const response = await request(app)
      .get("/api/jobs/job-owned-by-owner")
      .set("Authorization", `Bearer ${otherUser.accesstoken}`);

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe("JOB_NOT_FOUND");
  });

  it("only returns the authenticated user's jobs", async () => {
    const owner = await createTestUser("Owner", "list-owner@example.com");
    const otherUser = await createTestUser(
      "Other User",
      "list-other@example.com",
    );

    await JobModel.create([
      {
        id: "job-list-owner",
        userId: owner.user.id,
        title: "Owner's Job",
        scheduledAt: "2026-09-20T10:00:00+06:00",
        location: "Rajshahi",
        status: "scheduled",
        priority: "high",
      },
      {
        id: "job-list-other",
        userId: otherUser.user.id,
        title: "Other User's Job",
        scheduledAt: "2026-09-21T10:00:00+06:00",
        location: "Dhaka",
        status: "scheduled",
        priority: "medium",
      },
    ]);

    const response = await request(app)
      .get("/api/jobs")
      .set("Authorization", `Bearer ${owner.accesstoken}`);

    expect(response.status).toBe(200);
    expect(response.body.data.map((job: { id: string }) => job.id)).toContain(
      "job-list-owner",
    );
    expect(
      response.body.data.map((job: { id: string }) => job.id),
    ).not.toContain("job-list-other");
  });

  it("does not allow another user to update a job's status", async () => {
    const owner = await createTestUser(
      "Update Owner",
      "update-owner@example.com",
    );
    const otherUser = await createTestUser(
      "Update Other",
      "update-other@example.com",
    );

    await JobModel.create({
      id: "job-protected-update",
      userId: owner.user.id,
      title: "Protected Job",
      scheduledAt: "2026-09-20T10:00:00+06:00",
      location: "Rajshahi",
      status: "scheduled",
      priority: "high",
    });

    const response = await request(app)
      .patch("/api/jobs/job-protected-update/status")
      .set("Authorization", `Bearer ${otherUser.accesstoken}`)
      .send({
        status: "in_progress",
        baseVersion: 1,
      });

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe("JOB_NOT_FOUND");

    const storedJob = await JobModel.findOne({
      id: "job-protected-update",
    }).lean();

    expect(storedJob?.status).toBe("scheduled");
    expect(storedJob?.version).toBe(1);
  });

  it("does not allow another user to delete a job", async () => {
    const owner = await createTestUser(
      "Delete Owner",
      "delete-owner@example.com",
    );
    const otherUser = await createTestUser(
      "Delete Other",
      "delete-other@example.com",
    );

    await JobModel.create({
      id: "job-protected-delete",
      userId: owner.user.id,
      title: "Protected Delete Job",
      scheduledAt: "2026-09-20T10:00:00+06:00",
      location: "Rajshahi",
      status: "scheduled",
      priority: "high",
    });

    const response = await request(app)
      .delete("/api/jobs/job-protected-delete")
      .set("Authorization", `Bearer ${otherUser.accesstoken}`)
      .send({ baseVersion: 1 });

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe("JOB_NOT_FOUND");

    const storedJob = await JobModel.findOne({
      id: "job-protected-delete",
    }).lean();

    expect(storedJob?.deletedAt).toBeFalsy();
    expect(storedJob?.version).toBe(1);
  });

  it("only returns the authenticated user's jobs during incremental sync", async () => {
    const owner = await createTestUser("Sync Owner", "sync-owner@example.com");
    const otherUser = await createTestUser(
      "Sync Other",
      "sync-other@example.com",
    );

    await JobModel.create([
      {
        id: "job-sync-owner",
        userId: owner.user.id,
        title: "Owner Sync Job",
        scheduledAt: "2026-09-20T10:00:00+06:00",
        location: "Rajshahi",
        status: "scheduled",
        priority: "high",
      },
      {
        id: "job-sync-other",
        userId: otherUser.user.id,
        title: "Other Sync Job",
        scheduledAt: "2026-09-21T10:00:00+06:00",
        location: "Dhaka",
        status: "scheduled",
        priority: "medium",
      },
    ]);

    const response = await request(app)
      .get("/api/jobs/sync")
      .set("Authorization", `Bearer ${owner.accesstoken}`);

    expect(response.status).toBe(200);

    const syncedJobIds = response.body.data.items.map(
      (job: { id: string }) => job.id,
    );

    expect(syncedJobIds).toContain("job-sync-owner");
    expect(syncedJobIds).not.toContain("job-sync-other");
  });
});

describe("Job authentication", () => {
  it("rejects unauthenticated job list requests", async () => {
    const response = await request(app).get("/api/jobs");

    expect(response.status).toBe(401);

    expect(response.body).toEqual({
      error: {
        code: "UNAUTHORIZED",
        message: "Authentication required",
      },
    });
  });

  it("rejects unauthenticated job creation", async () => {
    const response = await request(app).post("/api/jobs").send({
      title: "Unauthorized Job",
      scheduledAt: "2026-09-20T10:00:00+06:00",
      location: "Rajshahi City",
      priority: "medium",
    });

    expect(response.status).toBe(401);

    expect(response.body).toEqual({
      error: {
        code: "UNAUTHORIZED",
        message: "Authentication required",
      },
    });
  });
});
