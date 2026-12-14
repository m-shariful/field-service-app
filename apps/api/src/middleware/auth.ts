import type { NextFunction, Response } from "express";

import type { JwtPayload } from "jsonwebtoken";
import jwt from "jsonwebtoken";
import { getUserById } from "../services/auth.service";
import type { AuthenticatedRequest } from "../types/auth";
import { sendError } from "../utils/api-response";

interface AccessTokenPayload extends JwtPayload {
  userId: string;
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
) {
  const authorization = req.headers.authorization;

  if (!authorization?.startsWith("Bearer ")) {
    return sendError(res, "UNAUTHORIZED", "Authentication required", 401);
  }

  const token = authorization.slice("Bearer ".length);
  const secret = process.env.JWT_SECRET;

  // Missing server configuration is a server error,
  // not an invalid client credential.
  if (!secret) {
    throw new Error("JWT_SECRET is not configured");
  }

  let payload: string | JwtPayload;

  try {
    payload = jwt.verify(token, secret, {
      algorithms: ["HS256"],
    });
  } catch {
    return sendError(
      res,
      "UNAUTHORIZED",
      "Invalid or expired authentication token",
      401,
    );
  }

  // JWT signatures alone do not guarantee that the
  // payload contains the claims our application requires.
  if (
    typeof payload === "string" ||
    typeof (payload as AccessTokenPayload).userId !== "string" ||
    !(payload as AccessTokenPayload).userId.trim()
  ) {
    return sendError(
      res,
      "UNAUTHORIZED",
      "Invalid or expired authentication token",
      401,
    );
  }

  // Keep database lookup outside the JWT verification catch.
  // Express 5 forwards rejected async middleware promises
  // to the centralized error handler.
  const user = await getUserById((payload as AccessTokenPayload).userId);

  if (!user) {
    return sendError(res, "UNAUTHORIZED", "User no longer exists", 401);
  }

  req.user = user;

  return next();
}
