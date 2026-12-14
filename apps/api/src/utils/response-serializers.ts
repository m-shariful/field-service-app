import type { Job } from "../models/job";
import type { DeviceToken } from "../notifications/models/device-token";
import type { Notification } from "../notifications/models/notification";

type TimestampedJob = Job & {
  createdAt?: Date | string;
  updatedAt?: Date | string;
};

export function serializeJobResponse(job: TimestampedJob) {
  return {
    id: job.id,
    title: job.title,
    scheduledAt: job.scheduledAt,
    location: job.location,
    status: job.status,
    priority: job.priority,
    version: job.version,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    deletedAt: job.deletedAt ?? null,
  };
}

export function serializeNotificationResponse(notification: Notification) {
  return {
    id: notification.id,
    type: notification.type,
    title: notification.title,
    body: notification.body,
    jobId: notification.jobId ?? null,
    data: notification.data ?? {},
    readAt: notification.readAt ?? null,
    createdAt: notification.createdAt,
    updatedAt: notification.updatedAt,
  };
}

export function serializeDeviceTokenResponse(device: DeviceToken) {
  return {
    id: device.id,
    platform: device.platform,
    provider: device.provider,
    deviceId: device.deviceId ?? null,
    enabled: device.enabled,
    lastSeenAt: device.lastSeenAt,
    disabledAt: device.disabledAt ?? null,
    createdAt: device.createdAt,
    updatedAt: device.updatedAt,
  };
}
