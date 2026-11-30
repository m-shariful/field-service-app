import "../bootstrap";
import "../config/dns";

import mongoose from "mongoose";
import { connectToDatabase } from "../config/db";
import { UserModel } from "../models/user";

async function grantAdminRole() {
  if (process.env.ALLOW_ADMIN_ROLE_GRANT !== "true") {
    throw new Error(
      "Set ALLOW_ADMIN_ROLE_GRANT=true to enable admin role provisioning.",
    );
  }

  const emailArg = process.argv.find((arg) => arg.startsWith("--email="));

  const email = emailArg?.slice("--email=".length).trim().toLowerCase();

  if (!email) {
    throw new Error("Provide the target account using --email=your@email.com");
  }

  await connectToDatabase();

  const user = await UserModel.findOneAndUpdate(
    { email },
    {
      $set: {
        role: "admin",
      },
    },
    {
      returnDocument: "after",
      runValidators: true,
    },
  );

  if (!user) {
    throw new Error(`No account found for ${email}`);
  }

  console.log("Admin role provisioned successfully.");
  console.log(`Account: ${user.email}`);
  console.log(`Role: ${user.role}`);
}

grantAdminRole()
  .catch((error) => {
    console.error("Admin provisioning failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.disconnect();
  });
