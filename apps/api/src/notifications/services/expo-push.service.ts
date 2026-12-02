import {
  deactivateDeviceToken,
  getEnabledDeviceTokens,
} from "./notification.service";

import {
  PermanentNotificationDeliveryError,
  type NotificationDeliveryHandler,
} from "./notification-delivery.service";

import type { DeviceToken } from "../models/device-token";

const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";
const MAX_BATCH_SIZE = 100;
const EXPO_PUSH_TIMEOUT_MS = 15_000;

interface ExpoPushTicket {
  status: "ok" | "error";
  id?: string;
  message?: string;
  details?: {
    error?: string;
  };
}

interface ExpoPushResponse {
  data?: ExpoPushTicket | ExpoPushTicket[];
  errors?: Array<{
    code?: string;
    message?: string;
  }>;
}

interface ExpoPushMessage {
  to: string;
  title: string;
  body: string;
  sound: "default";
  priority: "high";
  channelId: "default";
  data: Record<string, unknown>;
}

function getExpoAccessToken(): string | undefined {
  return process.env.EXPO_ACCESS_TOKEN?.trim() || undefined;
}

function isExpoPushToken(token: string): boolean {
  return /^Expo(nent)?PushToken\[[^\]]+\]$/.test(token);
}

function getTicketErrorCode(ticket: ExpoPushTicket): string {
  return ticket.details?.error ?? "UNKNOWN_EXPO_ERROR";
}

function getTicketErrorMessage(ticket: ExpoPushTicket): string {
  return ticket.message ?? "Expo rejected the notification";
}

async function sendExpoBatch(
  messages: ExpoPushMessage[],
  signal: AbortSignal,
): Promise<ExpoPushTicket[]> {
  signal.throwIfAborted();

  const accessToken = getExpoAccessToken();

  const requestSignal = AbortSignal.any([
    signal,
    AbortSignal.timeout(EXPO_PUSH_TIMEOUT_MS),
  ]);

  const response = await fetch(EXPO_PUSH_URL, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Accept-Encoding": "gzip, deflate",
      "Content-Type": "application/json",
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
    body: JSON.stringify(messages),
    signal: requestSignal,
  });

  signal.throwIfAborted();

  if (!response.ok) {
    const responseBody = await response.text().catch(() => "");

    signal.throwIfAborted();

    if (response.status === 429 || response.status >= 500) {
      throw new Error(
        `EXPO_PUSH_TEMPORARY_HTTP_${response.status}: ${responseBody.slice(0, 300)}`,
      );
    }

    throw new PermanentNotificationDeliveryError(
      `EXPO_PUSH_HTTP_${response.status}: ${responseBody.slice(0, 300)}`,
    );
  }

  let payload: ExpoPushResponse;

  try {
    payload = (await response.json()) as ExpoPushResponse;
  } catch (error) {
    signal.throwIfAborted();

    throw new Error("EXPO_PUSH_INVALID_JSON_RESPONSE", {
      cause: error,
    });
  }

  signal.throwIfAborted();

  if (payload.errors?.length) {
    const firstError = payload.errors[0];

    throw new Error(
      `EXPO_PUSH_RESPONSE_ERROR: ${firstError?.code ?? "UNKNOWN"}: ${
        firstError?.message ?? "Unknown response error"
      }`,
    );
  }

  const tickets = Array.isArray(payload.data)
    ? payload.data
    : payload.data
      ? [payload.data]
      : [];

  if (tickets.length !== messages.length) {
    throw new Error("EXPO_PUSH_TICKET_COUNT_MISMATCH");
  }

  return tickets;
}

export const deliverExpoPushNotification: NotificationDeliveryHandler = async (
  notification,
  context,
) => {
  context.signal.throwIfAborted();

  const devices = await getEnabledDeviceTokens(notification.userId);

  context.signal.throwIfAborted();

  const alreadyAccepted = new Set(context.acceptedDeviceTokens);

  const validDevices: DeviceToken[] = [];

  for (const device of devices) {
    context.signal.throwIfAborted();

    if (!isExpoPushToken(device.token)) {
      await deactivateDeviceToken(notification.userId, device.token);
      continue;
    }

    // Expo already accepted this device in an earlier attempt.
    if (alreadyAccepted.has(device.token)) {
      continue;
    }

    validDevices.push(device);
  }

  if (validDevices.length === 0) {
    return {
      status: context.acceptedDeviceTokens.length > 0 ? "accepted" : "skipped",
    };
  }

  let permanentFailures = 0;
  const transientErrors: string[] = [];

  for (let offset = 0; offset < validDevices.length; offset += MAX_BATCH_SIZE) {
    context.signal.throwIfAborted();

    const batch = validDevices.slice(offset, offset + MAX_BATCH_SIZE);

    const messages: ExpoPushMessage[] = batch.map((device) => ({
      to: device.token,
      title: notification.title,
      body: notification.body,
      sound: "default",
      priority: "high",
      channelId: "default",
      data: {
        ...(notification.data ?? {}),
        notificationId: notification.id,
        type: notification.type,
        jobId: notification.jobId ?? null,
      },
    }));

    const tickets = await sendExpoBatch(messages, context.signal);

    context.signal.throwIfAborted();

    const acceptedBatch: Array<{
      ticketId: string;
      deviceToken: string;
      status: "pending";
    }> = [];

    for (let index = 0; index < tickets.length; index += 1) {
      context.signal.throwIfAborted();

      const ticket = tickets[index];
      const device = batch[index];

      if (!ticket || !device) {
        throw new Error("EXPO_PUSH_TICKET_MAPPING_FAILED");
      }

      if (ticket.status === "ok" && ticket.id) {
        acceptedBatch.push({
          ticketId: ticket.id,
          deviceToken: device.token,
          status: "pending",
        });

        continue;
      }

      const errorCode = getTicketErrorCode(ticket);
      const errorMessage = getTicketErrorMessage(ticket);

      if (
        errorCode === "DeviceNotRegistered" ||
        errorCode === "InvalidPushToken"
      ) {
        await deactivateDeviceToken(notification.userId, device.token);
        permanentFailures += 1;
        continue;
      }

      if (errorCode === "InvalidCredentials" || errorCode === "MessageTooBig") {
        throw new PermanentNotificationDeliveryError(
          `${errorCode}: ${errorMessage}`,
        );
      }

      // Keep retryable ticket errors for the next BullMQ attempt.
      transientErrors.push(`${errorCode}: ${errorMessage}`);
    }

    context.signal.throwIfAborted();

    // Persist this batch before sending the next one.
    if (acceptedBatch.length > 0) {
      await context.checkpoint(acceptedBatch);
    }
  }

  context.signal.throwIfAborted();

  if (transientErrors.length > 0) {
    // Previously accepted batches remain checkpointed.
    // A retry will send only to devices that were not accepted.
    throw new Error(transientErrors[0]);
  }

  if (context.acceptedDeviceTokens.length === 0 && permanentFailures > 0) {
    return { status: "skipped" };
  }

  if (context.acceptedDeviceTokens.length === 0) {
    throw new Error("EXPO_PUSH_NO_ACCEPTED_TICKETS");
  }

  return { status: "accepted" };
};
