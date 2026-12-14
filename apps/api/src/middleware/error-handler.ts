import type { ErrorRequestHandler } from "express";

interface BodyParserError extends Error {
  status?: number;
  type?: string;
}

export const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  if (res.headersSent) {
    return;
  }

  const parserError = error as BodyParserError;

  // Request body exceeded the configured JSON size limit.
  if (parserError.type === "entity.too.large" || parserError.status === 413) {
    res.status(413).json({
      error: {
        code: "PAYLOAD_TOO_LARGE",
        message: "Request body exceeds the 1 MB limit",
      },
    });
    return;
  }

  // Request contained malformed JSON.
  if (parserError.type === "entity.parse.failed") {
    res.status(400).json({
      error: {
        code: "INVALID_JSON",
        message: "Request body contains invalid JSON",
      },
    });
    return;
  }

  // Unexpected server-side errors.
  console.error(error);

  res.status(500).json({
    error: {
      code: "INTERNAL_SERVER_ERROR",
      message: "Internal server error",
    },
  });
};
