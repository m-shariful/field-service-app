import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import cors from "cors";
import express from "express";
import helmet from "helmet";
import request from "supertest";
import { errorHandler } from "../middleware/error-handler.js";

const TRUSTED_ORIGIN = "https://trusted.example";
const UNTRUSTED_ORIGIN = "https://untrusted.example";

let app: ReturnType<typeof express>;

beforeAll(() => {
  vi.stubEnv("CORS_ORIGINS", TRUSTED_ORIGIN);

  const allowedOrigins = new Set(
    (process.env.CORS_ORIGINS ?? "")
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
  );

  app = express();

  app.disable("x-powered-by");

  app.use(helmet());

  app.use(
    cors({
      origin(origin, callback) {
        if (!origin) {
          callback(null, true);
          return;
        }

        callback(null, allowedOrigins.has(origin));
      },
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization"],
      maxAge: 600,
    }),
  );

  app.use(express.json({ limit: "1mb" }));

  app.get("/health/live", (_req, res) => {
    res.status(200).json({ status: "ok" });
  });

  // Test endpoint that confirms JSON parsing works.
  app.post("/test/body", (req, res) => {
    res.status(200).json({
      received: true,
      payloadLength: req.body.payload?.length ?? 0,
    });
  });

  app.use(errorHandler);
});

afterAll(() => {
  vi.unstubAllEnvs();
});

describe("HTTP security middleware", () => {
  describe("CORS", () => {
    it("allows a configured origin", async () => {
      const response = await request(app)
        .get("/health/live")
        .set("Origin", TRUSTED_ORIGIN);

      expect(response.status).toBe(200);
      expect(response.headers["access-control-allow-origin"]).toBe(
        TRUSTED_ORIGIN,
      );
    });

    it("does not allow an unconfigured origin", async () => {
      const response = await request(app)
        .get("/health/live")
        .set("Origin", UNTRUSTED_ORIGIN);

      expect(response.status).toBe(200);
      expect(response.headers["access-control-allow-origin"]).toBeUndefined();
    });

    it("accepts requests without an Origin header", async () => {
      const response = await request(app).get("/health/live");

      expect(response.status).toBe(200);
      expect(response.headers["access-control-allow-origin"]).toBeUndefined();
    });
  });

  describe("Helmet security headers", () => {
    it("sets X-Content-Type-Options to nosniff", async () => {
      const response = await request(app).get("/health/live");

      expect(response.headers["x-content-type-options"]).toBe("nosniff");
    });

    it("sets X-Frame-Options to SAMEORIGIN", async () => {
      const response = await request(app).get("/health/live");

      expect(response.headers["x-frame-options"]).toBe("SAMEORIGIN");
    });

    it("does not expose X-Powered-By", async () => {
      const response = await request(app).get("/health/live");

      expect(response.headers["x-powered-by"]).toBeUndefined();
    });
  });

  describe("JSON body limit", () => {
    it("accepts a valid request within the 1 MB limit", async () => {
      const response = await request(app)
        .post("/test/body")
        .send({ payload: "hello" });

      expect(response.status).toBe(200);
      expect(response.body.received).toBe(true);
      expect(response.body.payloadLength).toBe(5);
    });

    it("rejects a request exceeding the 1 MB limit", async () => {
      const response = await request(app)
        .post("/test/body")
        .send({ payload: "x".repeat(1024 * 1024) });

      expect(response.status).toBe(413);
      expect(response.body.error.code).toBe("PAYLOAD_TOO_LARGE");
    });

    it("rejects malformed JSON with status 400", async () => {
      const response = await request(app)
        .post("/test/body")
        .set("Content-Type", "application/json")
        .send('{"payload":');

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("INVALID_JSON");
    });
  });
});
