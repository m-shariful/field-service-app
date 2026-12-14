export type ProcessRole = "api" | "dispatcher" | "worker";

interface EnvironmentConfig {
  role: ProcessRole;
  port?: number;
  mongodbUri: string;
  redisUrl: string;
  jwtSecret?: string;
  corsOrigins: string[];
}

function requiredString(name: string): string {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error(`${name} is required`);
  }

  return value;
}

function positiveNumber(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();

  if (!raw) return fallback;

  const value = Number(raw);

  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive number`);
  }

  return value;
}

function positiveInteger(name: string, fallback: number): number {
  const value = positiveNumber(name, fallback);

  if (!Number.isInteger(value)) {
    throw new Error(`${name} must be a positive integer`);
  }

  return value;
}

function validateMongoUri(value: string): void {
  let url: URL;

  try {
    url = new URL(value);
  } catch {
    throw new Error("MONGODB_URI must be a valid URL");
  }

  if (!["mongodb:", "mongodb+srv:"].includes(url.protocol)) {
    throw new Error("MONGODB_URI must use mongodb:// or mongodb+srv://");
  }
}

function validateRedisUrl(value: string): void {
  let url: URL;

  try {
    url = new URL(value);
  } catch {
    throw new Error("REDIS_URL must be a valid URL");
  }

  if (!["redis:", "rediss:"].includes(url.protocol)) {
    throw new Error("REDIS_URL must use redis:// or rediss://");
  }

  if (url.port && Number(url.port) > 65535) {
    throw new Error("REDIS_URL contains an invalid port");
  }

  if (url.pathname.length > 1) {
    const database = Number(url.pathname.slice(1));

    if (!Number.isInteger(database) || database < 0) {
      throw new Error("REDIS_URL contains an invalid database number");
    }
  }
}

function validateCorsOrigins(): string[] {
  const origins = (process.env.CORS_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

  for (const origin of origins) {
    let url: URL;

    try {
      url = new URL(origin);
    } catch {
      throw new Error(`Invalid CORS origin: ${origin}`);
    }

    if (!["http:", "https:"].includes(url.protocol) || url.origin !== origin) {
      throw new Error(`Invalid CORS origin: ${origin}`);
    }
  }

  return origins;
}

function validateApiSettings(isProduction: boolean): {
  port: number;
  jwtSecret: string;
} {
  const rawPort = process.env.PORT?.trim() || "5000";
  const port = Number(rawPort);

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535");
  }

  const jwtSecret = requiredString("JWT_SECRET");

  if (isProduction && Buffer.byteLength(jwtSecret, "utf8") < 32) {
    throw new Error("JWT_SECRET must be at least 32 bytes in production");
  }

  const jwtExpiresIn = process.env.JWT_EXPIRES_IN?.trim() || "15m";

  // Require explicit units to avoid jsonwebtoken interpreting
  // a bare numeric string as milliseconds.
  if (!/^[1-9]\d*(ms|s|m|h|d|w|y)$/.test(jwtExpiresIn)) {
    throw new Error(
      "JWT_EXPIRES_IN must be a positive duration with a unit (e.g. 15m, 1h, 7d)",
    );
  }

  const idleDays = positiveNumber("REFRESH_TOKEN_IDLE_DAYS", 7);
  const absoluteDays = positiveNumber("REFRESH_TOKEN_ABSOLUTE_DAYS", 30);

  if (absoluteDays < idleDays) {
    throw new Error(
      "REFRESH_TOKEN_ABSOLUTE_DAYS must be greater than or equal to REFRESH_TOKEN_IDLE_DAYS",
    );
  }

  return { port, jwtSecret };
}

function validateDispatcherSettings(): void {
  positiveInteger("NOTIFICATION_DISPATCH_INTERVAL_MS", 5000);
  positiveInteger("NOTIFICATION_DISPATCH_BATCH_SIZE", 25);

  const firstReminder = positiveInteger("JOB_REMINDER_FIRST_MINUTES", 1440);
  const secondReminder = positiveInteger("JOB_REMINDER_SECOND_MINUTES", 60);

  if (firstReminder <= secondReminder) {
    throw new Error(
      "JOB_REMINDER_FIRST_MINUTES must be greater than JOB_REMINDER_SECOND_MINUTES",
    );
  }

  positiveInteger("JOB_OVERDUE_GRACE_MINUTES", 30);
}

export function validateEnvironment(role: ProcessRole): EnvironmentConfig {
  const isProduction = process.env.NODE_ENV === "production";

  const mongodbUri = requiredString("MONGODB_URI");

  const redisUrl =
    process.env.REDIS_URL?.trim() ||
    (isProduction ? requiredString("REDIS_URL") : "redis://127.0.0.1:6380");

  validateMongoUri(mongodbUri);
  validateRedisUrl(redisUrl);

  const corsOrigins = validateCorsOrigins();

  const config: EnvironmentConfig = {
    role,
    mongodbUri,
    redisUrl,
    corsOrigins,
  };

  if (role === "api") {
    const apiSettings = validateApiSettings(isProduction);

    config.port = apiSettings.port;
    config.jwtSecret = apiSettings.jwtSecret;
  }

  if (role === "dispatcher") {
    validateDispatcherSettings();
  }

  return config;
}
