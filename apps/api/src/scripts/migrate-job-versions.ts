import "../bootstrap";
import "../config/dns";

import mongoose from "mongoose";
import { connectToDatabase } from "../config/db";
import { backfillJobVersions } from "../services/job-version-migration.service";

async function migrate(): Promise<void> {
  try {
    await connectToDatabase();

    console.info("Starting job version migration...");

    await backfillJobVersions();

    console.info("Job version migration completed successfully.");
  } finally {
    await mongoose.disconnect();
  }
}

migrate().catch((error: unknown) => {
  console.error("Job version migration failed:", error);
  process.exitCode = 1;
});
