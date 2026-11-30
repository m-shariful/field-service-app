import { QueueEvents } from "bullmq";
import { getRedisConnectionOptions } from "../config/redis";
import { QUEUE_NAMES } from "./queue.constants";

export function createNotificationQueueEvents(): QueueEvents {
  const events = new QueueEvents(QUEUE_NAMES.NOTIFICATIONS, {
    connection: getRedisConnectionOptions("worker"),
  });

  events.on("stalled", ({ jobId }) => {
    console.error(
      JSON.stringify({
        level: "warn",
        event: "notification.job.stalled",
        jobId,
        occurredAt: new Date().toISOString(),
      }),
    );
  });

  events.on("error", (error) => {
    console.error(
      JSON.stringify({
        level: "error",
        event: "notification.queue_events.error",
        message: error.message,
        occurredAt: new Date().toISOString(),
      }),
    );
  });

  return events;
}
