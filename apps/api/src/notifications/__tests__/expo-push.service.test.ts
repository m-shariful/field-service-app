import { beforeEach, describe, expect, it, vi } from "vitest";

import type { NotificationProviderTicket } from "../models/notification";
import { deliverExpoPushNotification } from "../services/expo-push.service";
import type { NotificationDeliveryContext } from "../services/notification-delivery.service";

const { getEnabledDeviceTokens, deactivateDeviceToken } = vi.hoisted(() => ({
  getEnabledDeviceTokens: vi.fn(),
  deactivateDeviceToken: vi.fn(),
}));

vi.mock("../services/notification.service", () => ({
  getEnabledDeviceTokens,
  deactivateDeviceToken,
}));

const notification = {
  id: "notification-1",
  userId: "user-1",
  title: "Job reminder",
  body: "Your job is scheduled.",
  type: "JOB_REMINDER" as const,
  jobId: "job-1",
  data: {},
};

const devices = Array.from({ length: 101 }, (_, index) => ({
  token: `ExpoPushToken[device-${index + 1}]`,
})) as Array<{ token: string }>;

function createContext(
  acceptedDeviceTokens: string[] = [],
  checkpoint = vi.fn().mockResolvedValue(undefined),
  signal: AbortSignal = new AbortController().signal,
): NotificationDeliveryContext {
  return {
    acceptedDeviceTokens,
    checkpoint,
    signal,
  };
}

describe("Expo push batch retry", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getEnabledDeviceTokens.mockResolvedValue(devices);
    deactivateDeviceToken.mockResolvedValue(undefined);
  });

  it("checkpoints the first batch and retries only unaccepted devices", async () => {
    const firstBatchTickets = devices.slice(0, 100).map((_, index) => ({
      status: "ok" as const,
      id: `ticket-${index + 1}`,
    }));

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: firstBatchTickets }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        text: async () => "Temporary Expo outage",
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: [{ status: "ok", id: "ticket-101" }],
        }),
      });

    vi.stubGlobal("fetch", fetchMock);

    const persistedTickets: NotificationProviderTicket[] = [];

    const firstContext = createContext(
      [],
      vi.fn(async (tickets) => {
        persistedTickets.push(...tickets);
      }),
    );

    await expect(
      deliverExpoPushNotification(notification, firstContext),
    ).rejects.toThrow("EXPO_PUSH_TEMPORARY_HTTP_503");

    expect(firstContext.checkpoint).toHaveBeenCalledOnce();
    expect(persistedTickets).toHaveLength(100);

    const acceptedTokens = persistedTickets.map((ticket) => ticket.deviceToken);

    const retryContext = createContext(
      acceptedTokens,
      vi.fn(async (tickets) => {
        persistedTickets.push(...tickets);
      }),
    );

    const retryResult = await deliverExpoPushNotification(
      notification,
      retryContext,
    );

    expect(retryResult.status).toBe("accepted");
    expect(fetchMock).toHaveBeenCalledTimes(3);

    const retryRequest = JSON.parse(
      fetchMock.mock.calls[2]![1]!.body as string,
    ) as Array<{ to: string }>;

    expect(retryRequest).toHaveLength(1);
    expect(retryRequest[0]?.to).toBe("ExpoPushToken[device-101]");

    expect(retryContext.checkpoint).toHaveBeenCalledOnce();
    expect(persistedTickets).toHaveLength(101);
  });

  it("does not send a request when the processing lease is already aborted", async () => {
    const controller = new AbortController();

    controller.abort(new Error("NOTIFICATION_PROCESSING_LEASE_LOST"));

    const fetchMock = vi.fn();

    vi.stubGlobal("fetch", fetchMock);

    const context = createContext([], undefined, controller.signal);

    await expect(
      deliverExpoPushNotification(notification, context),
    ).rejects.toThrow("NOTIFICATION_PROCESSING_LEASE_LOST");

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("aborts an in-flight Expo request when the processing lease is lost", async () => {
    const controller = new AbortController();

    const fetchMock = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;

          if (signal?.aborted) {
            reject(signal.reason);
            return;
          }

          signal?.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
        }),
    );

    vi.stubGlobal("fetch", fetchMock);

    const context = createContext([], undefined, controller.signal);

    const delivery = deliverExpoPushNotification(notification, context);

    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledOnce();
    });

    controller.abort(new Error("NOTIFICATION_PROCESSING_LEASE_LOST"));

    await expect(delivery).rejects.toThrow(
      "NOTIFICATION_PROCESSING_LEASE_LOST",
    );

    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
