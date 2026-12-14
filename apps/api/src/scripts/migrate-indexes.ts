import "../bootstrap";
import "../config/dns";

import mongoose from "mongoose";
import { connectToDatabase } from "../config/db";
import { JobModel } from "../models/job";
import { RefreshSessionModel } from "../models/refresh-session";
import { DeviceTokenModel } from "../notifications/models/device-token";
import { NotificationModel } from "../notifications/models/notification";

async function migrateIndexes(): Promise<void> {
  try {
    await connectToDatabase();

    console.info("Starting MongoDB index creation...");

    const results = await Promise.all([
      JobModel.createIndexes(),
      RefreshSessionModel.createIndexes(),
      NotificationModel.createIndexes(),
      DeviceTokenModel.createIndexes(),
    ]);

    console.info("MongoDB indexes created successfully.", {
      models: ["Job", "RefreshSession", "Notification", "DeviceToken"],
      indexResults: results.length,
    });
  } finally {
    await mongoose.disconnect();
  }
}

migrateIndexes().catch((error: unknown) => {
  console.error("MongoDB index migration failed:", error);
  process.exitCode = 1;
});
