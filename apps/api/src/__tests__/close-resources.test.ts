import { describe, expect, it, vi } from "vitest";

import { closeResources } from "../utils/close-resources";

describe("closeResources", () => {
  it("continues closing resources when one close operation fails", async () => {
    const queueClose = vi
      .fn()
      .mockRejectedValue(new Error("Redis close failed"));
    const databaseClose = vi.fn().mockResolvedValue(undefined);
    const onError = vi.fn();

    const result = await closeResources(
      [
        { name: "queue", close: queueClose },
        { name: "database", close: databaseClose },
      ],
      onError,
    );

    expect(result).toBe(false);
    expect(queueClose).toHaveBeenCalledOnce();
    expect(databaseClose).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledWith("queue", expect.any(Error));
  });

  it("returns true when every resource closes successfully", async () => {
    const onError = vi.fn();

    const result = await closeResources(
      [
        { name: "queue", close: vi.fn().mockResolvedValue(undefined) },
        { name: "database", close: vi.fn().mockResolvedValue(undefined) },
      ],
      onError,
    );

    expect(result).toBe(true);
    expect(onError).not.toHaveBeenCalled();
  });
});
