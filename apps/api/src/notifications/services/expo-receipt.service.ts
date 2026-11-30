const EXPO_RECEIPTS_URL = "https://exp.host/--/api/v2/push/getReceipts";

const MAX_RECEIPTS_PER_REQUEST = 1_000;
const REQUEST_TIMEOUT_MS = 15_000;

export interface ExpoPushReceipt {
  status: "ok" | "error";
  message?: string;
  details?: {
    error?: string;
  };
}

interface ExpoReceiptResponse {
  data: Record<string, ExpoPushReceipt>;
  errors?: Array<{
    code?: string;
    message?: string;
  }>;
}

function getExpoHeaders(): HeadersInit {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
  };

  const accessToken = process.env.EXPO_ACCESS_TOKEN;

  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  }

  return headers;
}

function parseReceiptResponse(payload: unknown): ExpoReceiptResponse {
  if (typeof payload !== "object" || payload === null || !("data" in payload)) {
    throw new Error("Invalid Expo receipt response.");
  }

  const response = payload as Record<string, unknown>;

  if (
    typeof response.data !== "object" ||
    response.data === null ||
    Array.isArray(response.data)
  ) {
    throw new Error("Invalid Expo receipt data.");
  }

  if (Array.isArray(response.errors) && response.errors.length > 0) {
    const firstError = response.errors[0] as {
      code?: string;
      message?: string;
    };

    throw new Error(
      firstError.message ?? "Expo receipt request returned an error.",
    );
  }

  const receipts: Record<string, ExpoPushReceipt> = {};

  for (const [ticketId, value] of Object.entries(
    response.data as Record<string, unknown>,
  )) {
    if (typeof value !== "object" || value === null) {
      throw new Error(`Invalid receipt for ticket ${ticketId}.`);
    }

    const receipt = value as Record<string, unknown>;

    if (receipt.status !== "ok" && receipt.status !== "error") {
      throw new Error(`Invalid receipt status for ticket ${ticketId}.`);
    }

    const details =
      typeof receipt.details === "object" && receipt.details !== null
        ? (receipt.details as Record<string, unknown>)
        : undefined;

    receipts[ticketId] = {
      status: receipt.status,
      ...(typeof receipt.message === "string"
        ? { message: receipt.message }
        : {}),
      ...(typeof details?.error === "string"
        ? { details: { error: details.error } }
        : {}),
    };
  }

  return { data: receipts };
}

async function fetchReceiptBatch(
  ticketIds: string[],
): Promise<Record<string, ExpoPushReceipt>> {
  const response = await fetch(EXPO_RECEIPTS_URL, {
    method: "POST",
    headers: getExpoHeaders(),
    body: JSON.stringify({ ids: ticketIds }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(
      `Expo receipt request failed with HTTP ${response.status}.`,
    );
  }

  const payload: unknown = await response.json();
  const parsed = parseReceiptResponse(payload);

  return parsed.data;
}

/**
 * Fetches receipts for Expo push tickets.
 *
 * Missing ticket IDs are intentionally omitted from the result.
 * They may not have receipts available yet.
 */
export async function getExpoPushReceipts(
  ticketIds: string[],
): Promise<Record<string, ExpoPushReceipt>> {
  const uniqueTicketIds = [...new Set(ticketIds)].filter(
    (ticketId) => ticketId.trim().length > 0,
  );

  if (uniqueTicketIds.length === 0) {
    return {};
  }

  const batches: string[][] = [];

  for (
    let index = 0;
    index < uniqueTicketIds.length;
    index += MAX_RECEIPTS_PER_REQUEST
  ) {
    batches.push(
      uniqueTicketIds.slice(index, index + MAX_RECEIPTS_PER_REQUEST),
    );
  }

  const results: Record<string, ExpoPushReceipt> = {};

  for (const batch of batches) {
    const receipts = await fetchReceiptBatch(batch);
    Object.assign(results, receipts);
  }

  return results;
}
