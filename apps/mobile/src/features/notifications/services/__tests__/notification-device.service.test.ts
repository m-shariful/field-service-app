import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  deactivateNotificationDevice,
  registerNotificationDevice,
  retryPendingNotificationDeactivations,
} from "../notification-device.service";

const {
  apiPostMock,
  apiDeleteMock,
  getPermissionsAsync,
  requestPermissionsAsync,
  getExpoPushTokenAsync,
  setNotificationChannelAsync,
  secureStoreGetItemAsync,
  secureStoreSetItemAsync,
  secureStoreDeleteItemAsync,
  secureStoreStorage,
} = vi.hoisted(() => {
  Object.assign(globalThis, {
    __DEV__: true,
    expo: {
      EventEmitter: class EventEmitter {},
    },
  });

  const storage = new Map<string, string>();

  return {
    apiPostMock: vi.fn(),
    apiDeleteMock: vi.fn(),

    getPermissionsAsync: vi.fn(),
    requestPermissionsAsync: vi.fn(),
    getExpoPushTokenAsync: vi.fn(),
    setNotificationChannelAsync: vi.fn(),

    secureStoreStorage: storage,

    secureStoreGetItemAsync: vi.fn(async (key: string) => {
      return storage.get(key) ?? null;
    }),

    secureStoreSetItemAsync: vi.fn(async (key: string, value: string) => {
      storage.set(key, value);
    }),

    secureStoreDeleteItemAsync: vi.fn(async (key: string) => {
      storage.delete(key);
    }),
  };
});

/**
 * Mock application API.
 * The path must match the import used in notification-device.service.ts.
 */
vi.mock("@/api/client", () => ({
  apiPost: apiPostMock,
  apiDelete: apiDeleteMock,
}));

vi.mock("expo-constants", () => ({
  default: {
    easConfig: {
      projectId: "test-eas-project-id",
    },
    expoConfig: {
      extra: {
        eas: {
          projectId: "test-eas-project-id",
        },
      },
    },
    manifest: null,
    manifest2: null,
    executionEnvironment: "standalone",
    appOwnership: "standalone",
  },
  easConfig: {
    projectId: "test-eas-project-id",
  },
  expoConfig: {
    extra: {
      eas: {
        projectId: "test-eas-project-id",
      },
    },
  },
  ExecutionEnvironment: {
    Standalone: "standalone",
    StoreClient: "storeClient",
  },
}));

vi.mock("expo-modules-core", () => ({
  EventEmitter: class EventEmitter {},
  NativeModulesProxy: {},
  requireNativeModule: vi.fn(() => ({})),
  requireOptionalNativeModule: vi.fn(() => null),
  registerWebModule: vi.fn(),
  Platform: {
    OS: "android",
  },
}));

vi.mock("expo-device", () => ({
  isDevice: true,
}));

vi.mock("expo-notifications", () => ({
  AndroidImportance: {
    DEFAULT: 3,
  },
  getPermissionsAsync,
  requestPermissionsAsync,
  getExpoPushTokenAsync,
  setNotificationChannelAsync,
}));

vi.mock("expo-secure-store", () => ({
  getItemAsync: secureStoreGetItemAsync,
  setItemAsync: secureStoreSetItemAsync,
  deleteItemAsync: secureStoreDeleteItemAsync,
}));

vi.mock("react-native", () => ({
  Platform: {
    OS: "android",
  },
}));

const ACTIVE_REGISTRATION_KEY = "field_service_notification_device";

const PENDING_DEACTIVATIONS_KEY =
  "field_service_notification_pending_deactivations";

const DEVICE_TOKEN = "ExpoPushToken[test-device]";

describe("notification device service", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    secureStoreStorage.clear();

    getPermissionsAsync.mockResolvedValue({
      granted: true,
      status: "granted",
    });

    requestPermissionsAsync.mockResolvedValue({
      granted: true,
      status: "granted",
    });

    getExpoPushTokenAsync.mockResolvedValue({
      data: DEVICE_TOKEN,
    });

    setNotificationChannelAsync.mockResolvedValue(undefined);

    apiPostMock.mockResolvedValue({
      data: {
        registered: true,
      },
    });

    apiDeleteMock.mockResolvedValue({
      data: {
        deactivated: true,
      },
    });
  });

  describe("registerNotificationDevice", () => {
    it("registers a device and stores its registration", async () => {
      const result = await registerNotificationDevice("user-1");

      expect(result).toBe("registered");

      expect(apiPostMock).toHaveBeenCalledWith(
        "/api/notifications/devices",
        expect.objectContaining({
          token: DEVICE_TOKEN,
          platform: "android",
        }),
      );

      expect(await secureStoreGetItemAsync(ACTIVE_REGISTRATION_KEY)).toBe(
        JSON.stringify({
          userId: "user-1",
          token: DEVICE_TOKEN,
        }),
      );
    });

    it("does not register again when the same device is already registered", async () => {
      await registerNotificationDevice("user-1");

      apiPostMock.mockClear();

      const result = await registerNotificationDevice("user-1");

      expect(result).toBe("already_registered");
      expect(apiPostMock).not.toHaveBeenCalled();
    });

    it("persists the registration with its owning user ID", async () => {
      await registerNotificationDevice("user-1");

      const storedValue = await secureStoreGetItemAsync(
        ACTIVE_REGISTRATION_KEY,
      );

      expect(JSON.parse(storedValue!)).toEqual({
        userId: "user-1",
        token: DEVICE_TOKEN,
      });
    });

    it("does not reuse a registration owned by another user", async () => {
      await registerNotificationDevice("user-1");

      apiPostMock.mockClear();

      const result = await registerNotificationDevice("user-2");

      expect(result).toBe("registered");
      expect(apiPostMock).toHaveBeenCalledTimes(1);

      expect(await secureStoreGetItemAsync(ACTIVE_REGISTRATION_KEY)).toBe(
        JSON.stringify({
          userId: "user-2",
          token: DEVICE_TOKEN,
        }),
      );
    });
  });

  describe("deactivateNotificationDevice", () => {
    it("deactivates a registered device during logout", async () => {
      await registerNotificationDevice("user-1");

      await deactivateNotificationDevice("user-1");

      expect(apiDeleteMock).toHaveBeenCalledWith("/api/notifications/devices", {
        token: DEVICE_TOKEN,
      });

      expect(await secureStoreGetItemAsync(ACTIVE_REGISTRATION_KEY)).toBeNull();
    });

    it("stores a pending deactivation when the API request fails", async () => {
      await registerNotificationDevice("user-1");

      apiDeleteMock.mockRejectedValueOnce(new Error("NETWORK_ERROR"));

      await expect(deactivateNotificationDevice("user-1")).rejects.toThrow(
        "NETWORK_ERROR",
      );

      const pendingValue = await secureStoreGetItemAsync(
        PENDING_DEACTIVATIONS_KEY,
      );

      expect(JSON.parse(pendingValue!)).toEqual([
        {
          userId: "user-1",
          token: DEVICE_TOKEN,
        },
      ]);

      expect(await secureStoreGetItemAsync(ACTIVE_REGISTRATION_KEY)).toBeNull();
    });

    it("does not call the API if the device was never registered", async () => {
      await deactivateNotificationDevice("user-1");

      expect(apiDeleteMock).not.toHaveBeenCalled();
    });

    it("allows registration again after successful deactivation", async () => {
      await registerNotificationDevice("user-1");

      await deactivateNotificationDevice("user-1");

      apiPostMock.mockClear();

      const result = await registerNotificationDevice("user-1");

      expect(result).toBe("registered");
      expect(apiPostMock).toHaveBeenCalledTimes(1);
    });

    it("rejects an empty user ID", async () => {
      await expect(deactivateNotificationDevice("")).rejects.toThrow(
        "NOTIFICATION_DEACTIVATION_REQUIRES_USER_ID",
      );

      expect(apiDeleteMock).not.toHaveBeenCalled();
    });

    it("does not deactivate a registration owned by another user", async () => {
      await registerNotificationDevice("owner-user");

      apiDeleteMock.mockClear();

      await deactivateNotificationDevice("different-user");

      expect(apiDeleteMock).not.toHaveBeenCalled();

      expect(await secureStoreGetItemAsync(ACTIVE_REGISTRATION_KEY)).toBe(
        JSON.stringify({
          userId: "owner-user",
          token: DEVICE_TOKEN,
        }),
      );
    });
  });

  describe("retryPendingNotificationDeactivations", () => {
    it("retries pending deactivation and removes it after success", async () => {
      await registerNotificationDevice("user-1");

      apiDeleteMock.mockRejectedValueOnce(new Error("NETWORK_ERROR"));

      await expect(deactivateNotificationDevice("user-1")).rejects.toThrow(
        "NETWORK_ERROR",
      );

      apiDeleteMock.mockResolvedValueOnce({
        data: {
          deactivated: true,
        },
      });

      await retryPendingNotificationDeactivations("user-1");

      expect(apiDeleteMock).toHaveBeenCalledTimes(2);

      expect(apiDeleteMock).toHaveBeenLastCalledWith(
        "/api/notifications/devices",
        {
          token: DEVICE_TOKEN,
        },
      );

      expect(
        await secureStoreGetItemAsync(PENDING_DEACTIVATIONS_KEY),
      ).toBeNull();
    });

    it("does not retry another user's pending deactivation", async () => {
      await registerNotificationDevice("user-1");

      apiDeleteMock.mockRejectedValueOnce(new Error("NETWORK_ERROR"));

      await expect(deactivateNotificationDevice("user-1")).rejects.toThrow(
        "NETWORK_ERROR",
      );

      apiDeleteMock.mockClear();

      await retryPendingNotificationDeactivations("user-2");

      expect(apiDeleteMock).not.toHaveBeenCalled();

      const pendingValue = await secureStoreGetItemAsync(
        PENDING_DEACTIVATIONS_KEY,
      );

      expect(JSON.parse(pendingValue!)).toEqual([
        {
          userId: "user-1",
          token: DEVICE_TOKEN,
        },
      ]);
    });

    it("keeps pending entries when retry fails", async () => {
      await registerNotificationDevice("user-1");

      apiDeleteMock.mockRejectedValueOnce(new Error("NETWORK_ERROR"));

      await expect(deactivateNotificationDevice("user-1")).rejects.toThrow(
        "NETWORK_ERROR",
      );

      apiDeleteMock.mockRejectedValueOnce(new Error("RETRY_FAILED"));

      await expect(
        retryPendingNotificationDeactivations("user-1"),
      ).rejects.toThrow("RETRY_FAILED");

      const pendingValue = await secureStoreGetItemAsync(
        PENDING_DEACTIVATIONS_KEY,
      );

      expect(JSON.parse(pendingValue!)).toEqual([
        {
          userId: "user-1",
          token: DEVICE_TOKEN,
        },
      ]);
    });

    it("does nothing when the user has no pending deactivations", async () => {
      await retryPendingNotificationDeactivations("user-1");

      expect(apiDeleteMock).not.toHaveBeenCalled();
    });
  });
});
