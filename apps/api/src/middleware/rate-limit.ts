import { rateLimit } from "express-rate-limit";

export function createRateLimiter(limit: number, skipInTest = true) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    skip: () => skipInTest && process.env.NODE_ENV === "test",
  });
}
