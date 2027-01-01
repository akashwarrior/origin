import 'server-only';

import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { nextCookies } from 'better-auth/next-js';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { cache } from 'react';

import { BRAND } from '@/lib/brand';
import { emailPasswordOptions } from '@/lib/password-reset.server';
import prisma from '@/lib/prisma';

function oauthCredentials(clientId?: string, clientSecret?: string) {
  return clientId && clientSecret ? { clientId, clientSecret } : undefined;
}

const providers = {
  github: oauthCredentials(
    process.env.GITHUB_CLIENT_ID,
    process.env.GITHUB_CLIENT_SECRET,
  ),
  google: oauthCredentials(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
  ),
};

export type SocialProvider = keyof typeof providers;
export const socialProviders = (
  Object.keys(providers) as SocialProvider[]
).filter(name => providers[name]);

export const auth = betterAuth<BetterAuthOptions>({
  secret: process.env.BETTER_AUTH_SECRET,
  baseURL: process.env.BETTER_AUTH_URL || 'http://localhost:3000',
  advanced: { cookiePrefix: BRAND.slug },
  database: prismaAdapter(prisma, { provider: 'postgresql' }),
  emailAndPassword: emailPasswordOptions(),
  socialProviders: providers,
  account: {
    encryptOAuthTokens: true,
    accountLinking: {
      enabled: true,
      trustedProviders: socialProviders,
      // GitHub accounts linked from Settings can have a different email.
      allowDifferentEmails: true,
    },
  },

  // Read sessions from the database so password resets revoke old logins immediately.
  session: { cookieCache: { enabled: false } },
  plugins: [nextCookies()],
});

export type SignedInUser = typeof auth.$Infer.Session.user;

export const getServerSession = cache(async () =>
  auth.api.getSession({ headers: await headers() }),
);

export async function requireServerUser() {
  const session = await getServerSession();
  if (!session) {
    redirect('/login');
  }
  return session.user;
}
