import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import * as SecureStore from "expo-secure-store";

import { apiDelete, apiPost } from "@/api/client";

import Constants from "expo-constants";
import { Platform } from "react-native";

const DEVICE_REGISTRATION_KEY = "field_service_notification_device";

export type NotificationRegistrationResult =
  | "registered"
  | "already_registered"
  | "permission_denied"
  | "unsupported_platform";

interface RegisterDeviceResponse {
  data: {
    id: string;
    token: string;
    enabled: boolean;
  };
}

interface RegisterDeviceInput {
  token: string;
  platform: "android" | "ios";
}

interface StoredDeviceRegistration {
  userId: string;
  token: string;
}

const registrationPromises = new Map<
  string,
  Promise<NotificationRegistrationResult>
>();

function getProjectId(): string | undefined {
  return (
    Constants.easConfig?.projectId ??
    Constants.expoConfig?.extra?.eas?.projectId
  );
}

function getPlatform(): "android" | "ios" | null {
  if (Platform.OS === "android" || Platform.OS === "ios") {
    return Platform.OS;
  }

  return null;
}

async function getStoredRegistration(): Promise<StoredDeviceRegistration | null> {
  const storedValue = await SecureStore.getItemAsync(DEVICE_REGISTRATION_KEY);

  if (!storedValue) {
    return null;
  }

  try {
    const parsed = JSON.parse(storedValue) as Partial<StoredDeviceRegistration>;

    if (
      typeof parsed.userId !== "string" ||
      !parsed.userId ||
      typeof parsed.token !== "string" ||
      !parsed.token
    ) {
      await SecureStore.deleteItemAsync(DEVICE_REGISTRATION_KEY);
      return null;
    }

    return {
      userId: parsed.userId,
      token: parsed.token,
    };
  } catch {
    await SecureStore.deleteItemAsync(DEVICE_REGISTRATION_KEY);
    return null;
  }
}

export async function isNotificationDeviceRegistered(
  userId: string,
): Promise<boolean> {
  if (!userId.trim()) {
    return false;
  }

  const platform = getPlatform();

  if (!platform) {
    return false;
  }

  const [registration, permission] = await Promise.all([
    getStoredRegistration(),
    Notifications.getPermissionsAsync(),
  ]);

  return Boolean(
    registration?.userId === userId && registration.token && permission.granted,
  );
}

async function saveStoredRegistration(
  registration: StoredDeviceRegistration,
): Promise<void> {
  await SecureStore.setItemAsync(
    DEVICE_REGISTRATION_KEY,
    JSON.stringify(registration),
  );
}

async function clearStoredRegistration(): Promise<void> {
  await SecureStore.deleteItemAsync(DEVICE_REGISTRATION_KEY);
}

async function requestNotificationPermission(): Promise<boolean> {
  let permission = await Notifications.getPermissionsAsync();

  if (permission.granted) {
    return true;
  }

  if (permission.status !== "undetermined") {
    return false;
  }

  permission = await Notifications.requestPermissionsAsync();

  return permission.granted;
}

async function getExpoPushToken(): Promise<string> {
  const projectId = getProjectId();

  if (!projectId) {
    throw new Error("EXPO_EAS_PROJECT_ID_NOT_CONFIGURED");
  }

  const response = await Notifications.getExpoPushTokenAsync({
    projectId,
  });

  return response.data;
}

async function registerDevice(input: RegisterDeviceInput): Promise<void> {
  await apiPost<RegisterDeviceResponse>("/api/notifications/devices", input);
}

async function performRegistration(
  userId: string,
): Promise<NotificationRegistrationResult> {
  const platform = getPlatform();

  if (!platform) {
    return "unsupported_platform";
  }

  if (!Device.isDevice) {
    return "unsupported_platform";
  }

  if (platform === "android") {
    await Notifications.setNotificationChannelAsync("default", {
      name: "Default",
      importance: Notifications.AndroidImportance.DEFAULT,
    });
  }

  const permissionGranted = await requestNotificationPermission();

  if (!permissionGranted) {
    return "permission_denied";
  }

  const token = await getExpoPushToken();
  const storedRegistration = await getStoredRegistration();

  if (
    storedRegistration?.userId === userId &&
    storedRegistration.token === token
  ) {
    return "already_registered";
  }

  await registerDevice({ token, platform });

  // The backend enforces global token uniqueness.
  // Registering under another user transfers this installation.
  await saveStoredRegistration({
    userId,
    token,
  });

  return "registered";
}

export async function registerNotificationDevice(
  userId: string,
): Promise<NotificationRegistrationResult> {
  if (!userId.trim()) {
    throw new Error("NOTIFICATION_REGISTRATION_REQUIRES_USER_ID");
  }

  const existingPromise = registrationPromises.get(userId);

  if (existingPromise) {
    return existingPromise;
  }

  const registrationPromise = performRegistration(userId);

  registrationPromises.set(userId, registrationPromise);

  try {
    return await registrationPromise;
  } finally {
    if (registrationPromises.get(userId) === registrationPromise) {
      registrationPromises.delete(userId);
    }
  }
}

export async function deactivateNotificationDevice(
  userId: string,
): Promise<void> {
  if (!userId.trim()) {
    throw new Error("NOTIFICATION_DEACTIVATION_REQUIRES_USER_ID");
  }

  const storedRegistration = await getStoredRegistration();

  // Never deactivate a device registration owned by another account.
  if (!storedRegistration || storedRegistration.userId !== userId) {
    return;
  }

  try {
    await apiDelete<{ data: { deactivated: boolean } }>(
      "/api/notifications/devices",
      { token: storedRegistration.token },
    );
  } finally {
    // Clear local state even when the server cannot be reached.
    // The next explicit registration can safely activate the device again.
    await clearStoredRegistration();
  }
}
