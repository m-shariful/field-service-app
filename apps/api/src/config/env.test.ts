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
});
