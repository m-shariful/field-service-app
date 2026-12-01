import { afterEach, describe, expect, it } from "vitest";

import request from "supertest";
import app from "../app";

describe("health endpoints", () => {
  afterEach(() => {
    delete app.locals.checkRedis;
  });

  it("returns 200 when the API is alive", async () => {
    const response = await request(app).get("/health/live");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      status: "ok",
      service: "field-service-api",
    });
  });

  it("preserves the existing health endpoint", async () => {
    const response = await request(app).get("/health");

    expect(response.status).toBe(200);
    expect(response.body.status).toBe("ok");
  });

  it("returns ready when MongoDB and Redis are available", async () => {
    app.locals.checkRedis = async () => undefined;

    const response = await request(app).get("/health/ready");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      status: "ready",
      dependencies: {
        mongodb: "connected",
        redis: "connected",
      },
    });
  });

  it("returns 503 when Redis is unavailable", async () => {
    app.locals.checkRedis = async () => {
      throw new Error("Redis unavailable");
    };

    const response = await request(app).get("/health/ready");

    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      status: "not_ready",
      dependencies: {
        mongodb: "connected",
        redis: "disconnected",
      },
    });
  });

  it("fails readiness when no Redis health check is configured", async () => {
    const response = await request(app).get("/health/ready");

    expect(response.status).toBe(503);
    expect(response.body.status).toBe("not_ready");
  });
});
