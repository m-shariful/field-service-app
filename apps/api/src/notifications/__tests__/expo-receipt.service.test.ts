import { afterEach, describe, expect, it, vi } from "vitest";

import { getExpoPushReceipts } from "../services/expo-receipt.service";

describe("getExpoPushReceipts", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("returns an empty object without making a request for empty IDs", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const result = await getExpoPushReceipts([]);

    expect(result).toEqual({});
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fetches and returns successful and failed receipts", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: {
          "ticket-ok": {
            status: "ok",
          },
          "ticket-error": {
            status: "error",
            message: "The device is not registered.",
            details: {
              error: "DeviceNotRegistered",
            },
          },
        },
      }),
    });

    vi.stubGlobal("fetch", fetchMock);

    const result = await getExpoPushReceipts(["ticket-ok", "ticket-error"]);

    expect(result).toEqual({
      "ticket-ok": {
        status: "ok",
      },
      "ticket-error": {
        status: "error",
        message: "The device is not registered.",
        details: {
          error: "DeviceNotRegistered",
        },
      },
    });

    expect(fetchMock).toHaveBeenCalledOnce();

    const [url, options] = fetchMock.mock.calls[0] ?? [];

    expect(url).toBe("https://exp.host/--/api/v2/push/getReceipts");
    expect(options?.method).toBe("POST");
    expect(JSON.parse(options?.body as string)).toEqual({
      ids: ["ticket-ok", "ticket-error"],
    });
  });

  it("does not treat a missing receipt as a failure", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: {
          "ticket-ready": {
            status: "ok",
          },
        },
      }),
    });

    vi.stubGlobal("fetch", fetchMock);

    const result = await getExpoPushReceipts([
      "ticket-ready",
      "ticket-not-ready",
    ]);

    expect(result["ticket-ready"]).toEqual({
      status: "ok",
    });

    expect(result).not.toHaveProperty("ticket-not-ready");
  });

  it("removes duplicate ticket IDs before requesting receipts", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: {},
      }),
    });

    vi.stubGlobal("fetch", fetchMock);

    await getExpoPushReceipts(["ticket-1", "ticket-1", "ticket-2"]);

    const [, options] = fetchMock.mock.calls[0] ?? [];

    expect(JSON.parse(options?.body as string)).toEqual({
      ids: ["ticket-1", "ticket-2"],
    });
  });

  it("splits more than 1000 IDs into separate requests", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: {},
      }),
    });

    vi.stubGlobal("fetch", fetchMock);

    const ticketIds = Array.from(
      { length: 2_001 },
      (_, index) => `ticket-${index}`,
    );

    await getExpoPushReceipts(ticketIds);

    expect(fetchMock).toHaveBeenCalledTimes(3);

    const batchSizes = fetchMock.mock.calls.map(([, options]) => {
      return JSON.parse(options.body).ids.length;
    });

    expect(batchSizes).toEqual([1_000, 1_000, 1]);
  });

  it("throws when Expo returns a non-success HTTP response", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
    });

    vi.stubGlobal("fetch", fetchMock);

    await expect(getExpoPushReceipts(["ticket-1"])).rejects.toThrow("HTTP 503");
  });

  it("throws when Expo returns an invalid response", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        unexpected: true,
      }),
    });

    vi.stubGlobal("fetch", fetchMock);

    await expect(getExpoPushReceipts(["ticket-1"])).rejects.toThrow(
      "Invalid Expo receipt response",
    );
  });
});
