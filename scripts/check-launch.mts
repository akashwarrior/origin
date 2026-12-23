import { execFileSync } from "node:child_process";
import { previewConfig } from "../lib/preview/target.ts";

// Offline checks only. This command never sends email, creates a machine or prints secret values.
const problems: string[] = [];
const env = process.env;
const required = [
  "DATABASE_URL",
  "REDIS_URL",
  "BETTER_AUTH_URL",
  "BETTER_AUTH_SECRET",
  "MUSE_API_KEY",
  "EXA_API_KEY",
  "GITHUB_CLIENT_ID",
  "GITHUB_CLIENT_SECRET",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_WEBHOOK_SECRET",
  "S3_ENDPOINT",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
  "DAYTONA_API_KEY",
  "RESEND_API_KEY",
  "EMAIL_FROM",
  "PREVIEW_ORIGIN",
];
for (const key of required) {
  if (!env[key]?.trim()) problems.push(`Set ${key}.`);
}
if (Number(process.versions.node.split(".")[0]) < 24) problems.push("Use Node 24 or newer.");
if (env.MACHINE_PROVIDER !== "daytona")
  problems.push("Select MACHINE_PROVIDER=daytona for the hosted app and preview proxy.");
if ((env.BETTER_AUTH_SECRET?.trim().length ?? 0) < 32)
  problems.push("Use a strong BETTER_AUTH_SECRET of at least 32 characters.");
if (env.EMAIL_FROM && !/^[^\r\n]*[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+>?$/.test(env.EMAIL_FROM))
  problems.push("Check EMAIL_FROM.");
if (
  (env.GOOGLE_CLIENT_ID && !env.GOOGLE_CLIENT_SECRET) ||
  (!env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET)
) {
  problems.push("Configure both Google sign-in credentials or leave both unset.");
}
try {
  const { domain, app } = previewConfig();
  if (domain.protocol !== "https:" || app.protocol !== "https:" || domain.host.includes("*")) {
    problems.push("Use public HTTPS origins for the app and previews. Omit the wildcard in PREVIEW_ORIGIN.");
  }
} catch {
  problems.push("Check BETTER_AUTH_URL and PREVIEW_ORIGIN. Use separate HTTPS domains.");
}
for (const key of [
  "MAX_ACTIVE_MACHINES",
  "MONTHLY_USAGE_LIMIT_USD",
  "RUN_USAGE_LIMIT_USD",
  "MACHINE_IDLE_SLEEP_MS",
  "PREVIEW_PORT",
]) {
  if (env[key] === undefined) continue;
  const value = Number(env[key]);
  if (
    !(Number.isFinite(value) && value > 0) ||
    (!key.endsWith("_USD") && !Number.isSafeInteger(value)) ||
    (key === "PREVIEW_PORT" && value > 65535)
  )
    problems.push(`Check ${key}.`);
}
for (const [command, args] of [
  ["git", ["--version"]],
  ["ssh", ["-V"]],
  ["ssh-keygen", ["-F", "ssh.app.daytona.io"]],
] as const) {
  try {
    execFileSync(command, [...args], { stdio: "ignore" });
  } catch {
    problems.push(
      command === "ssh-keygen"
        ? "Verify the Daytona SSH gateway key and add it to the service user's known_hosts."
        : `Install ${command}.`,
    );
  }
}
if (problems.length) {
  console.error(problems.join("\n"));
  process.exitCode = 1;
} else {
  console.info("Offline configuration checks passed. Verify live provider access separately.");
}
