import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { validateEnvironment } from "./env";

describe("validateEnvironment", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("MONGODB_URI", "mongodb://127.0.0.1:27017/field-service");
    vi.stubEnv("JWT_SECRET", "test-jwt-secret");
    vi.stubEnv("PORT", "");
    vi.stubEnv("REDIS_URL", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("uses development Redis and default API port when omitted", () => {
    const config = validateEnvironment("api");

    expect(config.port).toBe(5000);
    expect(config.redisUrl).toBe("redis://127.0.0.1:6380");
    expect(config.jwtSecret).toBe("test-jwt-secret");
  });

  it.each(["dispatcher", "worker"] as const)(
    "does not require API-only settings for the %s process",
    (role) => {
      const config = validateEnvironment(role);

      expect(config.role).toBe(role);
      expect(config.redisUrl).toBe("redis://127.0.0.1:6380");
      expect(config.port).toBeUndefined();
      expect(config.jwtSecret).toBeUndefined();
    },
  );

  it("rejects a missing MongoDB URI", () => {
    vi.stubEnv("MONGODB_URI", "");

    expect(() => validateEnvironment("api")).toThrow("MONGODB_URI is required");
  });

  it("rejects an invalid MongoDB protocol", () => {
    vi.stubEnv("MONGODB_URI", "https://localhost/database");

    expect(() => validateEnvironment("api")).toThrow(
      "MONGODB_URI must use mongodb:// or mongodb+srv://",
    );
  });

  it("rejects an invalid Redis protocol", () => {
    vi.stubEnv("REDIS_URL", "https://localhost:6380");

    expect(() => validateEnvironment("worker")).toThrow(
      "REDIS_URL must use redis:// or rediss://",
    );
  });

  it("requires an explicit Redis URL in production", () => {
    vi.stubEnv("NODE_ENV", "production");

    expect(() => validateEnvironment("dispatcher")).toThrow(
      "REDIS_URL is required",
    );
  });

  it("rejects an invalid API port", () => {
    vi.stubEnv("PORT", "70000");

    expect(() => validateEnvironment("api")).toThrow(
      "PORT must be an integer between 1 and 65535",
    );
  });

  it("requires a sufficiently strong JWT secret in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("REDIS_URL", "redis://127.0.0.1:6380");
    vi.stubEnv("JWT_SECRET", "too-short");

    expect(() => validateEnvironment("api")).toThrow(
      "JWT_SECRET must be at least 32 bytes in production",
    );
  });

  it("accepts valid production configuration", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("REDIS_URL", "rediss://redis.example.com:6380");
    vi.stubEnv("JWT_SECRET", "a-secure-production-secret-at-least-32-bytes");
    vi.stubEnv("PORT", "5000");

    const config = validateEnvironment("api");

    expect(config.port).toBe(5000);
    expect(config.redisUrl).toBe("rediss://redis.example.com:6380");
  });

  it.each(["15", "0m", "-1h", "abc"])(
    "rejects invalid JWT expiry value: %s",
    (value) => {
      vi.stubEnv("JWT_EXPIRES_IN", value);

      expect(() => validateEnvironment("api")).toThrow(
        "JWT_EXPIRES_IN must be a positive duration with a unit",
      );
    },
  );

  it("rejects an absolute refresh lifetime shorter than idle lifetime", () => {
    vi.stubEnv("REFRESH_TOKEN_IDLE_DAYS", "14");
    vi.stubEnv("REFRESH_TOKEN_ABSOLUTE_DAYS", "7");

    expect(() => validateEnvironment("api")).toThrow(
      "REFRESH_TOKEN_ABSOLUTE_DAYS must be greater than or equal to REFRESH_TOKEN_IDLE_DAYS",
    );
  });

  it("rejects a non-integer dispatcher batch size", () => {
    vi.stubEnv("NOTIFICATION_DISPATCH_BATCH_SIZE", "2.5");

    expect(() => validateEnvironment("dispatcher")).toThrow(
      "NOTIFICATION_DISPATCH_BATCH_SIZE must be a positive integer",
    );
  });

  it("rejects invalid reminder interval ordering at startup", () => {
    vi.stubEnv("JOB_REMINDER_FIRST_MINUTES", "30");
    vi.stubEnv("JOB_REMINDER_SECOND_MINUTES", "60");

    expect(() => validateEnvironment("dispatcher")).toThrow(
      "JOB_REMINDER_FIRST_MINUTES must be greater than JOB_REMINDER_SECOND_MINUTES",
    );
  });

  it("rejects an invalid overdue grace period at startup", () => {
    vi.stubEnv("JOB_OVERDUE_GRACE_MINUTES", "0");

    expect(() => validateEnvironment("dispatcher")).toThrow(
      "JOB_OVERDUE_GRACE_MINUTES must be a positive number",
    );
  });

  it("rejects an invalid Redis database path", () => {
    vi.stubEnv("REDIS_URL", "redis://127.0.0.1/not-a-number");

    expect(() => validateEnvironment("worker")).toThrow(
      "REDIS_URL contains an invalid database number",
    );
  });

  it("accepts valid JWT expiry values with explicit units", () => {
    vi.stubEnv("JWT_EXPIRES_IN", "30m");
    vi.stubEnv("REFRESH_TOKEN_IDLE_DAYS", "7");
    vi.stubEnv("REFRESH_TOKEN_ABSOLUTE_DAYS", "30");

    expect(() => validateEnvironment("api")).not.toThrow();
  });
});
