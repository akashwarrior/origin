import "server-only";

import { betterAuth } from "better-auth";
import { nextCookies } from "better-auth/next-js";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { emailPasswordOptions } from "@/lib/password-reset.server";
import prisma from "@/lib/prisma";

/**
 * Sign-in providers whose OAuth app is configured; the others are left out (and their buttons hidden).
 * GitHub is the Origin GitHub App's own sign-in: signing in with it, or connecting it later from
 * Settings, leaves the user token the app's GitHub features use (see lib/github/app.server.ts).
 */
const providers = {
  github: {
    clientId: process.env.GITHUB_CLIENT_ID,
    clientSecret: process.env.GITHUB_CLIENT_SECRET,
  },
  google: {
    clientId: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
  },
};

export type SocialProvider = keyof typeof providers;
export const socialProviders = (
  Object.keys(providers) as SocialProvider[]
).filter((name) => providers[name].clientId && providers[name].clientSecret);

const fallbackAuthUrl = process.env.BETTER_AUTH_URL ?? "http://localhost:3000";
const fallbackOrigin = new URL(fallbackAuthUrl);
const allowedHosts = [
  ...new Set([
    fallbackOrigin.host,
    "192.168.1.43:3000",
    ...(process.env.DEV_ORIGIN ? [new URL(process.env.DEV_ORIGIN).host] : []),
  ]),
];

export const auth = betterAuth({
  secret: process.env.BETTER_AUTH_SECRET,
  baseURL: {
    allowedHosts,
    protocol: fallbackOrigin.protocol === "https:" ? "https" : "http",
    fallback: fallbackAuthUrl,
  },

  database: prismaAdapter(prisma, {
    provider: "postgresql",
  }),

  emailAndPassword: emailPasswordOptions(),

  socialProviders: Object.fromEntries(
    socialProviders.map((name) => [
      name,
      providers[name] as { clientId: string; clientSecret: string },
    ]),
  ),

  account: {
    accountLinking: {
      enabled: true,
      // Signing in with GitHub, then Google, with the same verified email reaches the same account.
      trustedProviders: Object.keys(providers),
      // Connecting GitHub from Settings links it whatever its email: the person is already signed in.
      allowDifferentEmails: true,
    },
  },

  // Read sessions from the database so password resets revoke old logins immediately.
  session: { cookieCache: { enabled: false } },
  plugins: [nextCookies()],
});

export const getServerSession = cache(async () =>
  auth.api.getSession({ headers: await headers() }),
);

/** The signed-in user, for pages that need one; anyone else is sent to sign in. */
export async function requireServerUser() {
  const session = await getServerSession();
  if (!session) redirect("/login");
  return session.user;
}
