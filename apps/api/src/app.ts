import cors from "cors";
import express from "express";
import helmet from "helmet";
import mongoose from "mongoose";
import { setupSwagger } from "./config/swagger";
import { errorHandler } from "./middleware/error-handler";
import { createRateLimiter } from "./middleware/rate-limit";
import notificationRoutes from "./notifications/routes/notification.routes";
import adminNotificationRoutes from "./routes/admin-notification.routes";
import authRoutes from "./routes/auth.routes";
import jobRoutes from "./routes/job.routes";

const app = express();

const allowedOrigins = new Set(
  (process.env.CORS_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
);

const apiRateLimiter = createRateLimiter(300);
const authRateLimiter = createRateLimiter(10);

app.disable("x-powered-by");

app.use(helmet());

app.use(
  cors({
    origin(origin, callback) {
      // Native mobile clients and server-to-server requests
      // normally do not send an Origin header.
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

app.use("/api", apiRateLimiter);

setupSwagger(app);

app.get("/health/live", (_req, res) => {
  res.status(200).json({
    status: "ok",
    service: "field-service-api",
  });
});

// Backward compatibility with the existing health endpoint.
app.get("/health", (_req, res) => {
  res.status(200).json({
    status: "ok",
  });
});

app.get("/health/ready", async (_req, res) => {
  const mongoReady = mongoose.connection.readyState === 1;

  let redisReady = false;

  try {
    const checkRedis = app.locals.checkRedis as
      | (() => Promise<void>)
      | undefined;

    if (checkRedis) {
      await checkRedis();
      redisReady = true;
    }
  } catch {
    redisReady = false;
  }

  const ready = mongoReady && redisReady;

  res.status(ready ? 200 : 503).json({
    status: ready ? "ready" : "not_ready",
    dependencies: {
      mongodb: mongoReady ? "connected" : "disconnected",
      redis: redisReady ? "connected" : "disconnected",
    },
  });
});

app.use("/api/auth", authRateLimiter, authRoutes);
app.use("/api/jobs", jobRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/admin/notifications", adminNotificationRoutes);

app.use(errorHandler);

export default app;
