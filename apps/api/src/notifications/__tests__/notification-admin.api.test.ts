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
  });
});
