import type { RequestHandler } from "express";
import type { UserRole } from "../models/user";
import type { AuthenticatedRequest } from "../types/auth";
import { sendError } from "../utils/api-response";

export function requireRole(...allowedRoles: UserRole[]): RequestHandler {
  return (req, res, next) => {
    const authenticatedRequest = req as AuthenticatedRequest;
    const user = authenticatedRequest.user;

    if (!user) {
      return sendError(res, "UNAUTHORIZED", "Authentication required", 401);
    }

    if (!allowedRoles.includes(user.role)) {
      return sendError(
        res,
        "FORBIDDEN",
        "You do not have permission to access this resource",
        403,
      );
    }

    return next();
  };
}
