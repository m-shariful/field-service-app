import { describe, expect, it } from "vitest";

import express from "express";
import request from "supertest";
import { createRateLimiter } from "./rate-limit";

describe("createRateLimiter", () => {
  it("rejects requests after the configured limit", async () => {
    const app = express();

    // Deliberately disable the test-environment bypass.
    // This allows us to verify the actual rate-limit behavior.
    app.use(createRateLimiter(2, false));

    app.get("/test", (_req, res) => {
      res.status(200).json({ status: "ok" });
    });

    const first = await request(app).get("/test");
    const second = await request(app).get("/test");
    const third = await request(app).get("/test");

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(third.status).toBe(429);
  });
});
