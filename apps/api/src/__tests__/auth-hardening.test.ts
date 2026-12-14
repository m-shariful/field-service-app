import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuthUser, AuthenticatedRequest } from "../types/auth";

import express from "express";
import jwt from "jsonwebtoken";
import request from "supertest";
import app from "../app";
import { requireRole } from "../middleware/authorization";
import { UserModel } from "../models/user";
import { createAccessToken } from "../services/auth.service";

const JWT_SECRET = process.env.JWT_SECRET || "test-secret";

function createTestToken(
  payload: Record<string, unknown>,
  options: jwt.SignOptions = {},
) {
  return jwt.sign(payload, JWT_SECRET, options);
}

async function createTestUser(
  id: string,
  role: "user" | "admin" = "user",
): Promise<AuthUser> {
  const user: AuthUser = {
    id,
    name: "Security Test User",
    email: `${id}@example.com`,
    role,
  };

  await UserModel.create(user);

  return user;
}

describe("JWT authentication hardening", () => {
  it("rejects an unsupported JWT algorithm", async () => {
    const user = await createTestUser("jwt-wrong-algorithm");

    const token = jwt.sign({ userId: user.id }, JWT_SECRET, {
      algorithm: "HS384",
    });

    const response = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${token}`);

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("UNAUTHORIZED");
  });

  it("rejects a token without the required userId claim", async () => {
    const token = createTestToken({
      sub: "some-user",
    });

    const response = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${token}`);

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("UNAUTHORIZED");
  });

  it("rejects an expired access token", async () => {
    const user = await createTestUser("jwt-expired");

    const token = createTestToken({ userId: user.id }, { expiresIn: -1 });

    const response = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${token}`);

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("UNAUTHORIZED");
  });

  it("rejects an unsupported authorization scheme", async () => {
    const response = await request(app)
      .get("/api/auth/me")
      .set("Authorization", "Basic invalid-credentials");

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("UNAUTHORIZED");
  });

  it("rejects a valid token belonging to a deleted user", async () => {
    const token = createTestToken({
      userId: "deleted-user",
    });

    const response = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${token}`);

    expect(response.status).toBe(401);
    expect(response.body.error.message).toBe("User no longer exists");
  });

  it("forwards database failures instead of returning 401", async () => {
    const user = await createTestUser("jwt-database-error");
    const token = createAccessToken(user);

    const findOneSpy = UserModel.findOne;

    const spy = (await import("vitest")).vi
      .spyOn(UserModel, "findOne")
      .mockImplementationOnce(() => {
        throw new Error("Database unavailable");
      });

    try {
      const response = await request(app)
        .get("/api/auth/me")
        .set("Authorization", `Bearer ${token}`);

      expect(response.status).toBe(500);
      expect(response.body.error.code).toBe("INTERNAL_SERVER_ERROR");
    } finally {
      spy.mockRestore();
      void findOneSpy;
    }
  });

  it("returns 500 when the database lookup fails", async () => {
    const user = await createTestUser("database-outage-user");
    const token = createAccessToken(user);

    const spy = vi.spyOn(UserModel, "findOne").mockImplementationOnce(() => {
      throw new Error("Database unavailable");
    });

    try {
      const response = await request(app)
        .get("/api/auth/me")
        .set("Authorization", `Bearer ${token}`);

      expect(response.status).toBe(500);
      expect(response.body.error.code).toBe("INTERNAL_SERVER_ERROR");
    } finally {
      spy.mockRestore();
    }
  });
});

describe("Role-based authorization", () => {
  it("rejects unauthenticated access to the admin endpoint", async () => {
    const response = await request(app).get("/api/admin/notifications/queue");

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("UNAUTHORIZED");
  });

  it("prevents a normal user from accessing the admin endpoint", async () => {
    const user = await createTestUser("authorization-normal-user");
    const token = createAccessToken(user);

    const response = await request(app)
      .get("/api/admin/notifications/queue")
      .set("Authorization", `Bearer ${token}`);

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe("FORBIDDEN");
  });

  describe("requireRole middleware", () => {
    let currentUser: AuthUser | undefined;

    const roleTestApp = express();

    roleTestApp.get(
      "/admin",
      (req, _res, next) => {
        if (currentUser) {
          (req as AuthenticatedRequest).user = currentUser;
        }

        next();
      },
      requireRole("admin"),
      (_req, res) => {
        res.status(200).json({ status: "authorized" });
      },
    );

    afterEach(() => {
      currentUser = undefined;
    });

    it("rejects requests without an authenticated user", async () => {
      currentUser = undefined;

      const response = await request(roleTestApp).get("/admin");

      expect(response.status).toBe(401);
    });

    it("rejects users without the admin role", async () => {
      currentUser = {
        id: "normal-user",
        name: "Normal User",
        email: "normal@example.com",
        role: "user",
      };

      const response = await request(roleTestApp).get("/admin");

      expect(response.status).toBe(403);
    });

    it("allows users with the admin role", async () => {
      currentUser = {
        id: "admin-user",
        name: "Admin User",
        email: "admin@example.com",
        role: "admin",
      };

      const response = await request(roleTestApp).get("/admin");

      expect(response.status).toBe(200);
      expect(response.body.status).toBe("authorized");
    });
  });
});
