import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  deactivateNotificationDevice,
  registerNotificationDevice,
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
  secureStoreState,
} = vi.hoisted(() => {
  const state: { value: string | null } = { value: null };

  return {
    apiPostMock: vi.fn(),
    apiDeleteMock: vi.fn(),
    getPermissionsAsync: vi.fn(),
    requestPermissionsAsync: vi.fn(),
    getExpoPushTokenAsync: vi.fn(),
    setNotificationChannelAsync: vi.fn(),
    secureStoreState: state,

    secureStoreGetItemAsync: vi.fn(async () => state.value),

    secureStoreSetItemAsync: vi.fn(async (_key: string, value: string) => {
      state.value = value;
    }),

    secureStoreDeleteItemAsync: vi.fn(async () => {
      state.value = null;
    }),
  };
});

vi.mock("@/api/client", () => ({
  apiPost: apiPostMock,
  apiDelete: apiDeleteMock,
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

vi.mock("expo-constants", () => ({
  default: {
    easConfig: {
      projectId: "test-project-id",
    },
    expoConfig: null,
  },
}));

vi.mock("react-native", () => ({
  Platform: {
    OS: "android",
  },
}));

vi.mock("expo-device", () => ({
  isDevice: true,
}));

beforeEach(() => {
  vi.clearAllMocks();
  secureStoreState.value = null;

  getPermissionsAsync.mockResolvedValue({
    granted: true,
  });

  requestPermissionsAsync.mockResolvedValue({
    granted: true,
  });

  getExpoPushTokenAsync.mockResolvedValue({
    data: "ExpoPushToken[test-device]",
  });

  setNotificationChannelAsync.mockResolvedValue(undefined);

  apiPostMock.mockResolvedValue({
    data: {
      id: "device-1",
      token: "ExpoPushToken[test-device]",
      enabled: true,
    },
  });

  apiDeleteMock.mockResolvedValue({
    data: {
      deactivated: true,
    },
  });
});

describe("notification device registration", () => {
  it("registers the Expo token with the authenticated API", async () => {
    const result = await registerNotificationDevice("user-1");

    expect(result).toBe("registered");

    expect(setNotificationChannelAsync).toHaveBeenCalledOnce();

    expect(getExpoPushTokenAsync).toHaveBeenCalledWith({
      projectId: "test-project-id",
    });

    expect(apiPostMock).toHaveBeenCalledWith("/api/notifications/devices", {
      token: "ExpoPushToken[test-device]",
      platform: "android",
    });
  });

  it("does not register a device when permission is denied", async () => {
    getPermissionsAsync.mockResolvedValue({
      granted: false,
    });

    requestPermissionsAsync.mockResolvedValue({
      granted: false,
    });

    const result = await registerNotificationDevice("user-2");

    expect(result).toBe("permission_denied");
    expect(getExpoPushTokenAsync).not.toHaveBeenCalled();
    expect(apiPostMock).not.toHaveBeenCalled();
  });

  it("does not request permission again when already granted", async () => {
    const result = await registerNotificationDevice("user-3");

    expect(result).toBe("registered");
    expect(requestPermissionsAsync).not.toHaveBeenCalled();
  });

  it("does not register the same token twice for the same user", async () => {
    await registerNotificationDevice("user-4");

    const result = await registerNotificationDevice("user-4");

    expect(result).toBe("already_registered");
    expect(apiPostMock).toHaveBeenCalledOnce();
    expect(getExpoPushTokenAsync).toHaveBeenCalledTimes(2);
  });

  it("allows registration to retry after an API failure", async () => {
    apiPostMock
      .mockRejectedValueOnce(new Error("API unavailable"))
      .mockResolvedValueOnce({
        data: {
          id: "device-2",
          token: "ExpoPushToken[test-device]",
          enabled: true,
        },
      });

    await expect(registerNotificationDevice("user-5")).rejects.toThrow(
      "API unavailable",
    );

    await expect(registerNotificationDevice("user-5")).resolves.toBe(
      "registered",
    );

    expect(apiPostMock).toHaveBeenCalledTimes(2);
  });

  it("rejects registration without a user ID", async () => {
    await expect(registerNotificationDevice(" ")).rejects.toThrow(
      "NOTIFICATION_REGISTRATION_REQUIRES_USER_ID",
    );

    expect(apiPostMock).not.toHaveBeenCalled();
  });

  it("transfers the same device token when another user signs in", async () => {
    await registerNotificationDevice("user-1");
    await registerNotificationDevice("user-2");

    expect(apiPostMock).toHaveBeenCalledTimes(2);

    expect(apiPostMock).toHaveBeenLastCalledWith("/api/notifications/devices", {
      token: "ExpoPushToken[test-device]",
      platform: "android",
    });
  });
});

describe("deactivateNotificationDevice", () => {
  it("deactivates a registered device during logout", async () => {
    await registerNotificationDevice("user-1");

    await deactivateNotificationDevice("user-1");

    expect(apiDeleteMock).toHaveBeenCalledWith("/api/notifications/devices", {
      token: "ExpoPushToken[test-device]",
    });
  });

  it("clears the local token cache when deactivation fails", async () => {
    await registerNotificationDevice("user-1");

    apiDeleteMock.mockRejectedValueOnce(new Error("NETWORK_ERROR"));

    await expect(deactivateNotificationDevice("user-1")).rejects.toThrow(
      "NETWORK_ERROR",
    );

    // A subsequent login must register the device again.
    await registerNotificationDevice("user-1");

    expect(apiPostMock).toHaveBeenCalledTimes(2);
  });

  it("does not call the API when the device was never registered", async () => {
    await deactivateNotificationDevice("unknown-user");

    expect(apiDeleteMock).not.toHaveBeenCalled();
  });

  it("allows registration again after successful deactivation", async () => {
    await registerNotificationDevice("reregister-user");

    await deactivateNotificationDevice("reregister-user");

    const result = await registerNotificationDevice("reregister-user");

    expect(result).toBe("registered");
    expect(apiPostMock).toHaveBeenCalledTimes(2);
  });

  it("rejects an empty user ID", async () => {
    await expect(deactivateNotificationDevice("")).rejects.toThrow(
      "NOTIFICATION_DEACTIVATION_REQUIRES_USER_ID",
    );
  });

  it("persists the registration with its owning user ID", async () => {
    await registerNotificationDevice("persistent-user");

    expect(secureStoreSetItemAsync).toHaveBeenCalledWith(
      "field_service_notification_device",
      JSON.stringify({
        userId: "persistent-user",
        token: "ExpoPushToken[test-device]",
      }),
    );
  });

  it("does not deactivate a registration owned by another user", async () => {
    await registerNotificationDevice("owner-user");

    await deactivateNotificationDevice("different-user");

    expect(apiDeleteMock).not.toHaveBeenCalled();

    expect(secureStoreState.value).toBe(
      JSON.stringify({
        userId: "owner-user",
        token: "ExpoPushToken[test-device]",
      }),
    );
  });
});
