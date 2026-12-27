import { config } from "dotenv";
import { existsSync } from "node:fs";
import { defineConfig } from "prisma/config";

// Never pick up a production migration URL from .env alongside a local database.
config({ path: existsSync(".env.local") ? ".env.local" : ".env", quiet: true });

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    url: process.env.DIRECT_URL,
  },
});
