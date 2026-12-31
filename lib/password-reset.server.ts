import 'server-only';

import type { BetterAuthOptions } from 'better-auth';
import { after } from 'next/server';

import { BRAND } from '@/lib/brand';

const RESET_MINUTES = 30;

export function emailPasswordOptions() {
  const options: NonNullable<BetterAuthOptions['emailAndPassword']> = {
    enabled: true,
    minPasswordLength: 8,
    resetPasswordTokenExpiresIn: RESET_MINUTES * 60,
    revokeSessionsOnPasswordReset: true,
  };
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.EMAIL_FROM?.trim();
  const origin = process.env.BETTER_AUTH_URL;
  if (!apiKey || !from || !origin) {
    return options;
  }

  options.sendResetPassword = async ({ user, token }) => {
    const link = new URL(
      `/api/auth/reset-password/${encodeURIComponent(token)}`,
      origin,
    );
    link.searchParams.set('callbackURL', '/reset-password');

    // Keep delivery time out of the response for both known and unknown emails.
    after(async () => {
      try {
        const response = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          signal: AbortSignal.timeout(10_000),
          body: JSON.stringify({
            from,
            to: [user.email],
            ...resetMessage(link),
          }),
        });
        if (!response.ok) {
          console.error(
            'Resend rejected password reset email',
            response.status,
          );
        }
      } catch {
        console.error('Could not reach Resend to send password reset email');
      }
    });
  };
  return options;
}

function resetMessage(link: URL) {
  return {
    subject: `Reset your ${BRAND.name} password`,
    text: `Reset your ${BRAND.name} password using this link within ${RESET_MINUTES} minutes:\n\n${link.href}\n\nIf you didn't request this, you can ignore this email.`,
    html: `<div style="max-width:480px;margin:32px auto;font:16px/1.55 Arial,sans-serif;color:#18181b">
      <strong style="font-size:20px;color:#2259d6">${BRAND.name}</strong>
      <h1 style="font-size:24px;letter-spacing:-.6px">Reset your password</h1>
      <p>Use this one-time link to choose a new password for ${BRAND.name}. It expires in ${RESET_MINUTES} minutes.</p>
      <p style="margin:28px 0"><a href="${link.href}" style="display:inline-block;padding:10px 20px;border-radius:24px;background:#2259d6;color:#fff;text-decoration:none">Reset password</a></p>
      <p style="font-size:14px;color:#52525b">If you didn't request this, you can ignore this email.</p>
    </div>`,
  };
}
