import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { reconcileNotificationReceipts } from "../services/notification-receipt.service";

const mocks = vi.hoisted(() => ({
  findOne: vi.fn(),
  updateOne: vi.fn(),
  getExpoPushReceipts: vi.fn(),
  deactivateDeviceToken: vi.fn(),
}));

vi.mock("../models/notification", () => ({
  NotificationModel: {
    findOne: mocks.findOne,
    updateOne: mocks.updateOne,
  },
}));

vi.mock("../services/expo-receipt.service", () => ({
  getExpoPushReceipts: mocks.getExpoPushReceipts,
}));

vi.mock("../services/notification.service", () => ({
  deactivateDeviceToken: mocks.deactivateDeviceToken,
}));

const notificationId = "notification-1";

function createNotification(
  providerTickets: Array<{
    ticketId: string;
    deviceToken: string;
    status: "pending" | "ok" | "error" | "unavailable";
    errorCode?: string | null;
    errorMessage?: string | null;
    receiptCheckedAt?: Date | null;
  }>,
) {
  return {
    id: notificationId,
    userId: {
      toString: () => "user-1",
    },
    deliveryStatus: "accepted",
    providerTickets,
  };
}

function mockFindOneResults(
  notifications: ReturnType<typeof createNotification>[],
) {
  const results = [...notifications];

  mocks.findOne.mockImplementation(() => ({
    select: vi.fn().mockReturnThis(),
    exec: vi.fn().mockImplementation(async () => results.shift() ?? null),
  }));
}

describe("reconcileNotificationReceipts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.updateOne.mockResolvedValue({ modifiedCount: 1 });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("marks a notification receipt_confirmed when all receipts are successful", async () => {
    const initial = createNotification([
      {
        ticketId: "ticket-1",
        deviceToken: "device-token-1",
        status: "pending",
      },
    ]);

    const updated = createNotification([
      {
        ticketId: "ticket-1",
        deviceToken: "device-token-1",
        status: "ok",
      },
    ]);

    mockFindOneResults([initial, updated]);

    mocks.getExpoPushReceipts.mockResolvedValue({
      "ticket-1": {
        status: "ok",
      },
    });

    const result = await reconcileNotificationReceipts(notificationId, {
      checkAttempt: 0,
      scheduleNextCheck: vi.fn(),
    });

    expect(result).toEqual({
      status: "receipt_confirmed",
      checked: 1,
      pending: 0,
    });

    expect(mocks.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({
        "providerTickets.ticketId": "ticket-1",
        "providerTickets.status": "pending",
      }),
      expect.objectContaining({
        $set: expect.objectContaining({
          "providerTickets.$.status": "ok",
        }),
      }),
    );
  });

  it("keeps missing receipts pending and schedules another check", async () => {
    const notification = createNotification([
      {
        ticketId: "ticket-1",
        deviceToken: "device-token-1",
        status: "pending",
      },
    ]);

    mockFindOneResults([notification, notification]);

    mocks.getExpoPushReceipts.mockResolvedValue({});

    const scheduleNextCheck = vi.fn().mockResolvedValue(undefined);

    const result = await reconcileNotificationReceipts(notificationId, {
      checkAttempt: 0,
      scheduleNextCheck,
    });

    expect(result).toEqual({
      status: "pending",
      checked: 0,
      pending: 1,
    });

    expect(mocks.updateOne).not.toHaveBeenCalled();

    expect(scheduleNextCheck).toHaveBeenCalledWith(
      notificationId,
      1,
      15 * 60 * 1000,
    );
  });

  it("deactivates a device token when Expo reports DeviceNotRegistered", async () => {
    const initial = createNotification([
      {
        ticketId: "ticket-1",
        deviceToken: "invalid-device-token",
        status: "pending",
      },
    ]);

    const updated = createNotification([
      {
        ticketId: "ticket-1",
        deviceToken: "invalid-device-token",
        status: "error",
        errorCode: "DeviceNotRegistered",
      },
    ]);

    mockFindOneResults([initial, updated]);

    mocks.getExpoPushReceipts.mockResolvedValue({
      "ticket-1": {
        status: "error",
        message: "The device is not registered.",
        details: {
          error: "DeviceNotRegistered",
        },
      },
    });

    const result = await reconcileNotificationReceipts(notificationId, {
      checkAttempt: 0,
      scheduleNextCheck: vi.fn(),
    });

    expect(result.status).toBe("failed");

    expect(mocks.deactivateDeviceToken).toHaveBeenCalledWith(
      "user-1",
      "invalid-device-token",
    );
  });

  it("marks a notification partially_failed when receipts have mixed results", async () => {
    const initial = createNotification([
      {
        ticketId: "ticket-1",
        deviceToken: "device-token-1",
        status: "pending",
      },
      {
        ticketId: "ticket-2",
        deviceToken: "device-token-2",
        status: "pending",
      },
    ]);

    const updated = createNotification([
      {
        ticketId: "ticket-1",
        deviceToken: "device-token-1",
        status: "ok",
      },
      {
        ticketId: "ticket-2",
        deviceToken: "device-token-2",
        status: "error",
        errorCode: "MessageTooBig",
      },
    ]);

    mockFindOneResults([initial, updated]);

    mocks.getExpoPushReceipts.mockResolvedValue({
      "ticket-1": {
        status: "ok",
      },
      "ticket-2": {
        status: "error",
        message: "Message is too large.",
        details: {
          error: "MessageTooBig",
        },
      },
    });

    const result = await reconcileNotificationReceipts(notificationId, {
      checkAttempt: 0,
      scheduleNextCheck: vi.fn(),
    });

    expect(result).toEqual({
      status: "partially_failed",
      checked: 2,
      pending: 0,
    });

    expect(mocks.updateOne).toHaveBeenCalledWith(
      {
        id: notificationId,
        deliveryStatus: "accepted",
      },
      {
        $set: {
          deliveryStatus: "partially_failed",
        },
      },
    );
  });

  it("schedules the final receipt retry when one attempt remains", async () => {
    const notification = createNotification([
      {
        ticketId: "ticket-1",
        deviceToken: "device-token-1",
        status: "pending",
      },
    ]);

    mockFindOneResults([notification, notification]);
    mocks.getExpoPushReceipts.mockResolvedValue({});

    const scheduleNextCheck = vi.fn().mockResolvedValue(undefined);

    const result = await reconcileNotificationReceipts(notificationId, {
      checkAttempt: 94,
      scheduleNextCheck,
    });

    expect(result).toEqual({
      status: "pending",
      checked: 0,
      pending: 1,
    });

    expect(scheduleNextCheck).toHaveBeenCalledWith(
      notificationId,
      95,
      15 * 60 * 1000,
    );

    expect(mocks.updateOne).not.toHaveBeenCalled();
  });

  it("marks pending tickets unavailable when the maximum retry attempts are exhausted", async () => {
    const notification = createNotification([
      {
        ticketId: "ticket-1",
        deviceToken: "device-token-1",
        status: "pending",
      },
    ]);

    mockFindOneResults([notification, notification]);
    mocks.getExpoPushReceipts.mockResolvedValue({});

    const scheduleNextCheck = vi.fn().mockResolvedValue(undefined);

    const result = await reconcileNotificationReceipts(notificationId, {
      checkAttempt: 95,
      scheduleNextCheck,
    });

    expect(result).toEqual({
      status: "receipt_unavailable",
      checked: 0,
      pending: 0,
    });

    expect(scheduleNextCheck).not.toHaveBeenCalled();

    expect(mocks.updateOne).toHaveBeenCalledWith(
      { id: notificationId },
      {
        $set: {
          "providerTickets.$[ticket].status": "unavailable",
          "providerTickets.$[ticket].receiptCheckedAt": expect.any(Date),
          "providerTickets.$[ticket].errorCode": "EXPO_RECEIPT_UNAVAILABLE",
          "providerTickets.$[ticket].errorMessage":
            "Expo receipt was not available within the reconciliation window.",
        },
      },
      {
        arrayFilters: [{ "ticket.status": "pending" }],
      },
    );

    expect(mocks.updateOne).toHaveBeenCalledWith(
      {
        id: notificationId,
        deliveryStatus: "accepted",
      },
      {
        $set: {
          deliveryStatus: "receipt_unavailable",
        },
      },
    );
  });

  it("keeps failed notification status when pending receipts become unavailable", async () => {
    const notification = {
      ...createNotification([
        {
          ticketId: "ticket-1",
          deviceToken: "device-token-1",
          status: "pending",
        },
      ]),
      deliveryStatus: "failed",
    };

    mockFindOneResults([notification, notification]);
    mocks.getExpoPushReceipts.mockResolvedValue({});

    const result = await reconcileNotificationReceipts(notificationId, {
      checkAttempt: 95,
      scheduleNextCheck: vi.fn(),
    });

    expect(result).toEqual({
      status: "receipt_unavailable",
      checked: 0,
      pending: 0,
    });

    expect(mocks.updateOne).toHaveBeenCalledWith(
      { id: notificationId },
      expect.any(Object),
      {
        arrayFilters: [{ "ticket.status": "pending" }],
      },
    );

    expect(mocks.updateOne).not.toHaveBeenCalledWith(
      {
        id: notificationId,
        deliveryStatus: "accepted",
      },
      expect.any(Object),
    );
  });

  it("does not fetch receipts when all tickets have already been processed", async () => {
    const notification = createNotification([
      {
        ticketId: "ticket-1",
        deviceToken: "device-token-1",
        status: "ok",
      },
    ]);

    mockFindOneResults([notification]);

    const result = await reconcileNotificationReceipts(notificationId, {
      checkAttempt: 0,
      scheduleNextCheck: vi.fn(),
    });

    expect(result).toEqual({
      status: "already_processed",
      checked: 0,
      pending: 0,
    });

    expect(mocks.getExpoPushReceipts).not.toHaveBeenCalled();
  });
});
