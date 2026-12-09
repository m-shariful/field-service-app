import { beforeEach, describe, expect, it, vi } from "vitest";

import { type Job } from "bullmq";
import type { NotificationDeliveryHandler } from "../../notifications/services/notification-delivery.service";
import type { NotificationJobData } from "../../queues/notification.queue";
import { NOTIFICATION_JOB_NAMES } from "../../queues/queue.constants";
import { createNotificationProcessor } from "../notification.processor";

const mocks = vi.hoisted(() => ({
  findOne: vi.fn(),
  processNotificationDelivery: vi.fn(),
  reconcileNotificationReceipts: vi.fn(),
}));

vi.mock("../../notifications/models/notification", () => ({
  NotificationModel: {
    findOne: mocks.findOne,
  },
}));

vi.mock("../../notifications/services/notification-delivery.service", () => ({
  processNotificationDelivery: mocks.processNotificationDelivery,
}));

vi.mock("../../notifications/services/notification-receipt.service", () => ({
  reconcileNotificationReceipts: mocks.reconcileNotificationReceipts,
}));

const notificationId = "notification-1";

const deliver = vi.fn() as unknown as NotificationDeliveryHandler;

const scheduleReceiptCheck = vi.fn().mockResolvedValue(undefined);

function createJob(
  name: string,
  data: NotificationJobData = { notificationId },
  options: {
    attemptsMade?: number;
    attempts?: number;
  } = {},
): Job<NotificationJobData> {
  return {
    name,
    data,
    attemptsMade: options.attemptsMade ?? 0,
    opts: {
      attempts: options.attempts ?? 5,
    },
  } as Job<NotificationJobData>;
}

function mockAcceptedNotification() {
  const query = {
    select: vi.fn().mockReturnThis(),
    lean: vi.fn().mockResolvedValue({
      deliveryStatus: "accepted",
      providerTickets: [
        {
          ticketId: "ticket-1",
          status: "pending",
        },
      ],
    }),
  };

  mocks.findOne.mockReturnValue(query);

  return query;
}

describe("notification processor", () => {
  beforeEach(() => {
    vi.resetAllMocks();

    scheduleReceiptCheck.mockResolvedValue(undefined);
  });

  it("schedules the initial receipt check after successful delivery", async () => {
    mocks.processNotificationDelivery.mockResolvedValue("accepted");
    mockAcceptedNotification();

    const processor = createNotificationProcessor(
      deliver,
      scheduleReceiptCheck,
    );

    await processor(createJob(NOTIFICATION_JOB_NAMES.DELIVER));

    expect(mocks.processNotificationDelivery).toHaveBeenCalledWith(
      notificationId,
      {
        attemptsMade: 0,
        attempts: 5,
      },
      deliver,
    );

    expect(mocks.findOne).toHaveBeenCalledWith({
      id: notificationId,
    });

    expect(scheduleReceiptCheck).toHaveBeenCalledWith(
      notificationId,
      0,
      15 * 60 * 1000,
    );
  });

  it("recovers receipt scheduling when delivery was already processed", async () => {
    mocks.processNotificationDelivery.mockResolvedValue("already_processed");
    mockAcceptedNotification();

    const processor = createNotificationProcessor(
      deliver,
      scheduleReceiptCheck,
    );

    await processor(createJob(NOTIFICATION_JOB_NAMES.DELIVER));

    expect(scheduleReceiptCheck).toHaveBeenCalledWith(
      notificationId,
      0,
      15 * 60 * 1000,
    );
  });

  it("schedules receipt reconciliation before marking a partial delivery as terminal", async () => {
    mocks.processNotificationDelivery.mockResolvedValue("failed");

    mocks.findOne.mockReturnValue({
      select: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue({
        deliveryStatus: "failed",
        providerTickets: [
          {
            ticketId: "ticket-accepted-before-failure",
            status: "pending",
          },
        ],
      }),
    });

    const processor = createNotificationProcessor(
      deliver,
      scheduleReceiptCheck,
    );

    await expect(
      processor(createJob(NOTIFICATION_JOB_NAMES.DELIVER)),
    ).rejects.toMatchObject({
      name: "UnrecoverableError",
      message: `NOTIFICATION_DELIVERY_TERMINAL_FAILURE: ${notificationId}`,
    });

    expect(mocks.findOne).toHaveBeenCalledWith({
      id: notificationId,
    });

    expect(scheduleReceiptCheck).toHaveBeenCalledWith(
      notificationId,
      0,
      15 * 60 * 1000,
    );
  });

  it("does not schedule receipt checks when no pending tickets exist", async () => {
    mocks.processNotificationDelivery.mockResolvedValue("accepted");

    mocks.findOne.mockReturnValue({
      select: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue({
        deliveryStatus: "accepted",
        providerTickets: [
          {
            ticketId: "ticket-1",
            status: "ok",
          },
        ],
      }),
    });

    const processor = createNotificationProcessor(
      deliver,
      scheduleReceiptCheck,
    );

    await processor(createJob(NOTIFICATION_JOB_NAMES.DELIVER));

    expect(scheduleReceiptCheck).not.toHaveBeenCalled();
  });

  it("does not schedule receipt checks when notification is not accepted", async () => {
    mocks.processNotificationDelivery.mockResolvedValue("accepted");

    mocks.findOne.mockReturnValue({
      select: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue({
        deliveryStatus: "failed",
        providerTickets: [
          {
            ticketId: "ticket-1",
            status: "pending",
          },
        ],
      }),
    });

    const processor = createNotificationProcessor(
      deliver,
      scheduleReceiptCheck,
    );

    await processor(createJob(NOTIFICATION_JOB_NAMES.DELIVER));

    expect(scheduleReceiptCheck).not.toHaveBeenCalled();
  });

  it("reconciles receipts using the supplied attempt number", async () => {
    mocks.reconcileNotificationReceipts.mockResolvedValue({
      status: "pending",
      checked: 0,
      pending: 1,
    });

    const processor = createNotificationProcessor(
      deliver,
      scheduleReceiptCheck,
    );

    await processor(
      createJob(NOTIFICATION_JOB_NAMES.RECEIPT_CHECK, {
        notificationId,
        checkAttempt: 3,
      }),
    );

    expect(mocks.reconcileNotificationReceipts).toHaveBeenCalledWith(
      notificationId,
      {
        checkAttempt: 3,
        scheduleNextCheck: scheduleReceiptCheck,
      },
    );
  });

  it("defaults the receipt-check attempt to zero", async () => {
    mocks.reconcileNotificationReceipts.mockResolvedValue({
      status: "already_processed",
      checked: 0,
      pending: 0,
    });

    const processor = createNotificationProcessor(
      deliver,
      scheduleReceiptCheck,
    );

    await processor(createJob(NOTIFICATION_JOB_NAMES.RECEIPT_CHECK));

    expect(mocks.reconcileNotificationReceipts).toHaveBeenCalledWith(
      notificationId,
      {
        checkAttempt: 0,
        scheduleNextCheck: scheduleReceiptCheck,
      },
    );
  });

  it("propagates receipt scheduling errors", async () => {
    mocks.processNotificationDelivery.mockResolvedValue("accepted");
    mockAcceptedNotification();

    scheduleReceiptCheck.mockRejectedValueOnce(new Error("Redis unavailable"));

    const processor = createNotificationProcessor(
      deliver,
      scheduleReceiptCheck,
    );

    await expect(
      processor(createJob(NOTIFICATION_JOB_NAMES.DELIVER)),
    ).rejects.toThrow("Redis unavailable");
  });

  it("rejects unsupported notification job names", async () => {
    const processor = createNotificationProcessor(
      deliver,
      scheduleReceiptCheck,
    );

    await expect(
      processor(createJob("notification.unsupported")),
    ).rejects.toThrow("UNSUPPORTED_NOTIFICATION_JOB");
  });

  it("does not schedule receipt checks for failed delivery without pending tickets", async () => {
    mocks.processNotificationDelivery.mockResolvedValue("failed");

    mocks.findOne.mockReturnValue({
      select: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue({
        deliveryStatus: "failed",
        providerTickets: [
          {
            ticketId: "ticket-failed",
            status: "error",
          },
        ],
      }),
    });

    const processor = createNotificationProcessor(
      deliver,
      scheduleReceiptCheck,
    );

    await expect(
      processor(createJob(NOTIFICATION_JOB_NAMES.DELIVER)),
    ).rejects.toMatchObject({
      name: "UnrecoverableError",
    });

    expect(mocks.findOne).toHaveBeenCalledOnce();
    expect(scheduleReceiptCheck).not.toHaveBeenCalled();
  });
});
