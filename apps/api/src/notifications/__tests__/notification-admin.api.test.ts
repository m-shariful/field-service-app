import { afterEach, describe, expect, it, vi } from "vitest";

import request from "supertest";
import app from "../../app";
import { UserModel } from "../../models/user";
import { createAccessToken } from "../../services/auth.service";
import { NotificationDeadLetterModel } from "../models/notification-dead-letter";

async function createTestUser(role: "user" | "admin" = "user") {
  const user = await UserModel.create({
    id: `user-${crypto.randomUUID()}`,
    name: "Test User",
    email: `${crypto.randomUUID()}@example.com`,
    role,
    passwordHash: "test-password-hash",
  });

  const token = createAccessToken({
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
  });

  return { user, token };
}

function authenticatedRequest(token: string) {
  return {
    Authorization: `Bearer ${token}`,
  };
}

afterEach(() => {
  delete app.locals.notificationQueue;
});

describe("Admin Notification API", () => {
  describe("GET /api/admin/notifications/queue", () => {
    it("rejects unauthenticated requests", async () => {
      const response = await request(app).get("/api/admin/notifications/queue");

      expect(response.status).toBe(401);
      expect(response.body.error.code).toBe("UNAUTHORIZED");
    });

    it("rejects authenticated non-admin users", async () => {
      const { token } = await createTestUser("user");

      const response = await request(app)
        .get("/api/admin/notifications/queue")
        .set(authenticatedRequest(token));

      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe("FORBIDDEN");
    });

    it("returns queue and dead-letter statistics for admins", async () => {
      const { token } = await createTestUser("admin");

      app.locals.notificationQueue = {
        name: "notifications",
        getJobCounts: vi.fn().mockResolvedValue({
          wait: 10,
          active: 2,
          completed: 50,
          failed: 3,
          delayed: 4,
          "waiting-children": 2,
          prioritized: 1,
        }),
        isPaused: vi.fn().mockResolvedValue(false),
      };

      await NotificationDeadLetterModel.create([
        {
          jobId: "failed-1",
          queueName: "notifications",
          jobName: "notification.deliver",
          notificationId: "notification-1",
          attemptsMade: 5,
          maxAttempts: 5,
          failedReason: "Delivery failed",
          failedAt: new Date(),
          status: "open",
        },
        {
          jobId: "failed-2",
          queueName: "notifications",
          jobName: "notification.deliver",
          notificationId: "notification-2",
          attemptsMade: 5,
          maxAttempts: 5,
          failedReason: "Delivery failed",
          failedAt: new Date(),
          status: "replayed",
        },
      ]);

      const response = await request(app)
        .get("/api/admin/notifications/queue")
        .set(authenticatedRequest(token));

      expect(response.status).toBe(200);

      expect(response.body.data.queue).toEqual({
        name: "notifications",
        paused: false,
        counts: {
          waiting: 10,
          active: 2,
          completed: 50,
          failed: 3,
          delayed: 4,
          waitingChildren: 2,
          prioritized: 1,
        },
      });

      expect(response.body.data.deadLetters).toEqual({
        open: 1,
        replaying: 0,
        replayed: 1,
        dismissed: 0,
        total: 2,
      });

      expect(response.body.data.observedAt).toBeDefined();
    });

    it("returns service unavailable when the queue is unavailable", async () => {
      const { token } = await createTestUser("admin");

      const response = await request(app)
        .get("/api/admin/notifications/queue")
        .set(authenticatedRequest(token));

      expect(response.status).toBe(503);

      expect(response.body.error.code).toBe("NOTIFICATION_QUEUE_UNAVAILABLE");
    });
  });

  describe("GET /api/admin/notifications/dead-letters", () => {
    it("returns paginated dead-letter records for admins", async () => {
      const { token } = await createTestUser("admin");

      const baseDate = new Date("2026-11-01T00:00:00.000Z");

      await NotificationDeadLetterModel.create([
        {
          jobId: "pagination-1",
          queueName: "notifications",
          jobName: "notification.deliver",
          notificationId: "notification-1",
          attemptsMade: 5,
          maxAttempts: 5,
          failedReason: "Failure 1",
          failedAt: new Date(baseDate.getTime() + 1_000),
          status: "open",
        },
        {
          jobId: "pagination-2",
          queueName: "notifications",
          jobName: "notification.deliver",
          notificationId: "notification-2",
          attemptsMade: 5,
          maxAttempts: 5,
          failedReason: "Failure 2",
          failedAt: new Date(baseDate.getTime() + 2_000),
          status: "dismissed",
        },
        {
          jobId: "pagination-3",
          queueName: "notifications",
          jobName: "notification.deliver",
          notificationId: "notification-3",
          attemptsMade: 5,
          maxAttempts: 5,
          failedReason: "Failure 3",
          failedAt: new Date(baseDate.getTime() + 3_000),
          status: "open",
        },
      ]);

      const response = await request(app)
        .get("/api/admin/notifications/dead-letters?page=1&limit=2")
        .set(authenticatedRequest(token));

      expect(response.status).toBe(200);
      expect(response.body.data.items).toHaveLength(2);

      expect(response.body.data.pagination).toEqual({
        page: 1,
        limit: 2,
        total: 3,
        totalPages: 2,
        hasNextPage: true,
        hasPreviousPage: false,
      });

      expect(response.body.data.items[0].jobId).toBe("pagination-3");
      expect(response.body.data.items[1].jobId).toBe("pagination-2");
    });

    it("filters dead-letter records by status", async () => {
      const { token } = await createTestUser("admin");

      await NotificationDeadLetterModel.create([
        {
          jobId: "status-filter-1",
          queueName: "notifications",
          jobName: "notification.deliver",
          notificationId: "notification-1",
          attemptsMade: 5,
          maxAttempts: 5,
          failedReason: "Failure",
          failedAt: new Date(),
          status: "open",
        },
        {
          jobId: "status-filter-2",
          queueName: "notifications",
          jobName: "notification.deliver",
          notificationId: "notification-2",
          attemptsMade: 5,
          maxAttempts: 5,
          failedReason: "Failure",
          failedAt: new Date(),
          status: "dismissed",
        },
      ]);

      const response = await request(app)
        .get("/api/admin/notifications/dead-letters?status=open")
        .set(authenticatedRequest(token));

      expect(response.status).toBe(200);
      expect(response.body.data.items).toHaveLength(1);
      expect(response.body.data.items[0].jobId).toBe("status-filter-1");
      expect(response.body.data.pagination.total).toBe(1);
    });

    it("rejects a reversed date range", async () => {
      const { token } = await createTestUser("admin");

      const response = await request(app)
        .get(
          "/api/admin/notifications/dead-letters?from=2026-12-02T00:00:00.000Z&to=2026-12-01T00:00:00.000Z",
        )
        .set(authenticatedRequest(token));

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("INVALID_DATE_RANGE");
    });

    it.each([
      ["zero page", "?page=0"],
      ["negative page", "?page=-1"],
      ["zero limit", "?limit=0"],
      ["excessive limit", "?limit=101"],
      ["invalid status", "?status=unknown"],
      ["invalid from date", "?from=not-a-date"],
      ["invalid to date", "?to=not-a-date"],
      // [
      //   "reversed date range",
      //   "?from=2026-12-02T00:00:00.000Z&to=2026-12-01T00:00:00.000Z",
      // ],
      ["repeated page parameter", "?page=1&page=2"],
    ])("rejects %s", async (_description, query) => {
      const { token } = await createTestUser("admin");

      const response = await request(app)
        .get(`/api/admin/notifications/dead-letters${query}`)
        .set(authenticatedRequest(token));

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("INVALID_QUERY_PARAMETER");
    });
  });

  describe("POST /api/admin/notifications/dead-letters/:id/replay", () => {
    it("replays an open dead-letter record for admins", async () => {
      const { user, token } = await createTestUser("admin");

      const deadLetter = await NotificationDeadLetterModel.create({
        jobId: "failed-replay-1",
        queueName: "notifications",
        jobName: "notification.deliver",
        notificationId: "notification-replay-1",
        attemptsMade: 5,
        maxAttempts: 5,
        failedReason: "Delivery failed",
        failedAt: new Date(),
        status: "open",
      });

      app.locals.notificationQueue = {
        add: vi.fn().mockResolvedValue({}),
        getJob: vi.fn().mockResolvedValue(null),
      };

      const response = await request(app)
        .post(`/api/admin/notifications/dead-letters/${deadLetter.id}/replay`)
        .set(authenticatedRequest(token));

      expect(response.status).toBe(200);
      expect(response.body.data).toMatchObject({
        deadLetterId: deadLetter.id,
        replayCount: 1,
      });

      expect(app.locals.notificationQueue.add).toHaveBeenCalledOnce();

      const updated = await NotificationDeadLetterModel.findById(deadLetter.id);

      expect(updated?.status).toBe("replayed");

      expect(updated?.auditHistory).toHaveLength(1);

      expect(updated?.auditHistory[0]).toMatchObject({
        action: "replayed",
        actorId: user.id,
      });

      expect(updated?.auditHistory[0]?.performedAt).toBeInstanceOf(Date);
    });

    it("rejects non-admin users", async () => {
      const { token } = await createTestUser("user");

      const response = await request(app)
        .post("/api/admin/notifications/dead-letters/unknown/replay")
        .set(authenticatedRequest(token));

      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe("FORBIDDEN");
    });

    it("rejects an invalid MongoDB ID", async () => {
      const { token } = await createTestUser("admin");

      const response = await request(app)
        .post("/api/admin/notifications/dead-letters/invalid-id/replay")
        .set(authenticatedRequest(token));

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("INVALID_DEAD_LETTER_ID");
    });
  });

  describe("POST /api/admin/notifications/dead-letters/:id/dismiss", () => {
    it("dismisses an open dead-letter record for admins", async () => {
      const { user, token } = await createTestUser("admin");

      const deadLetter = await NotificationDeadLetterModel.create({
        jobId: "failed-dismiss-1",
        queueName: "notifications",
        jobName: "notification.deliver",
        notificationId: "notification-dismiss-1",
        attemptsMade: 5,
        maxAttempts: 5,
        failedReason: "Delivery failed",
        failedAt: new Date(),
        status: "open",
      });

      const response = await request(app)
        .post(`/api/admin/notifications/dead-letters/${deadLetter.id}/dismiss`)
        .set(authenticatedRequest(token));

      expect(response.status).toBe(200);
      expect(response.body.data).toMatchObject({
        deadLetterId: deadLetter.id,
        status: "dismissed",
      });

      const updated = await NotificationDeadLetterModel.findById(deadLetter.id);

      expect(updated?.status).toBe("dismissed");
      expect(updated?.dismissedAt).toBeInstanceOf(Date);

      expect(updated?.auditHistory).toHaveLength(1);

      expect(updated?.auditHistory[0]).toMatchObject({
        action: "dismissed",
        actorId: user.id,
      });

      expect(updated?.auditHistory[0]?.performedAt).toBeInstanceOf(Date);
    });

    it("rejects dismissing a replayed record", async () => {
      const { token } = await createTestUser("admin");

      const deadLetter = await NotificationDeadLetterModel.create({
        jobId: "failed-dismiss-2",
        queueName: "notifications",
        jobName: "notification.deliver",
        notificationId: "notification-dismiss-2",
        attemptsMade: 5,
        maxAttempts: 5,
        failedReason: "Delivery failed",
        failedAt: new Date(),
        status: "replayed",
      });

      const response = await request(app)
        .post(`/api/admin/notifications/dead-letters/${deadLetter.id}/dismiss`)
        .set(authenticatedRequest(token));

      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe("DEAD_LETTER_NOT_DISMISSIBLE");
    });

    it("returns 404 for a missing dead-letter record", async () => {
      const { token } = await createTestUser("admin");

      const response = await request(app)
        .post(
          "/api/admin/notifications/dead-letters/000000000000000000000000/dismiss",
        )
        .set(authenticatedRequest(token));

      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe("DEAD_LETTER_NOT_FOUND");
    });

    it("rejects an invalid MongoDB ID", async () => {
      const { token } = await createTestUser("admin");

      const response = await request(app)
        .post("/api/admin/notifications/dead-letters/invalid-id/dismiss")
        .set(authenticatedRequest(token));

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("INVALID_DEAD_LETTER_ID");
    });
  });
});
