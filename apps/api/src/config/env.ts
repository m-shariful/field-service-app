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
}

export function validateEnvironment(role: ProcessRole): EnvironmentConfig {
  const isProduction = process.env.NODE_ENV === "production";

  const mongodbUri = requiredString("MONGODB_URI");

  const redisUrl =
    process.env.REDIS_URL?.trim() ||
    (isProduction ? requiredString("REDIS_URL") : "redis://127.0.0.1:6380");

  validateMongoUri(mongodbUri);
  validateRedisUrl(redisUrl);

  const corsOrigins = (process.env.CORS_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

  for (const origin of corsOrigins) {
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

  const config: EnvironmentConfig = {
    role,
    mongodbUri,
    redisUrl,
    corsOrigins,
  };

  if (role === "api") {
    const rawPort = process.env.PORT?.trim() || "5000";
    const port = Number(rawPort);

    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error("PORT must be an integer between 1 and 65535");
    }

    const jwtSecret = requiredString("JWT_SECRET");

    if (isProduction && Buffer.byteLength(jwtSecret, "utf8") < 32) {
      throw new Error("JWT_SECRET must be at least 32 bytes in production");
    }

    config.port = port;
    config.jwtSecret = jwtSecret;
  }

  return config;
}
