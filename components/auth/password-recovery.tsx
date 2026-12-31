'use client';

import Link from 'next/link';
import { useState, type SubmitEvent } from 'react';

import { ArrowRightIcon } from '@/components/common/contour';
import { Button, buttonVariants } from '@/components/ui/button';
import { authClient } from '@/lib/auth-client';
import { BRAND } from '@/lib/brand';

import {
  AuthHeading,
  AuthSubmit,
  EmailField,
  PasswordField,
  authLink,
} from './auth-fields';

type RecoveryProps =
  { mode: 'request' } | { mode: 'reset'; token: string | null };
type Status = 'idle' | 'pending' | 'complete' | 'invalid';

export function PasswordRecovery(props: RecoveryProps) {
  const request = props.mode === 'request';
  const token = request ? undefined : props.token;
  const [status, setStatus] = useState<Status>('idle');
  const [error, setError] = useState<string | null>(null);

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (status !== 'idle' || token === null) {
      return;
    }
    const fields = new FormData(event.currentTarget);
    const newPassword = fields.get('password');
    if (!request && newPassword !== fields.get('confirm')) {
      setError('The passwords don’t match. Please try again.');
      return;
    }

    setError(null);
    setStatus('pending');
    try {
      const { error } = request
        ? await authClient.requestPasswordReset({
            email: String(fields.get('email')).trim(),
          })
        : await authClient.resetPassword({
            token,
            newPassword: String(newPassword),
          });
      if (!error) {
        setStatus('complete');
        return;
      }
      if (error.code === 'INVALID_TOKEN') {
        setStatus('invalid');
        return;
      }
      if (error.status === 429) {
        setError('Too many attempts. Wait a minute and try again.');
      } else if (error.code === 'RESET_PASSWORD_DISABLED') {
        setError(
          'Password recovery is currently unavailable. Please contact support.',
        );
      } else {
        setError(
          request
            ? 'Couldn’t request a reset link. Check your email address and try again.'
            : 'Couldn’t update your password. Please try again.',
        );
      }
    } catch {
      setError(
        `Couldn’t reach ${BRAND.name}. Check your connection and try again.`,
      );
    }
    setStatus('idle');
  }

  if (status === 'complete' && !request) {
    return (
      <div className="flex flex-col" role="status">
        <AuthHeading title="Password updated">
          You’ve been signed out on all devices. Sign in with your new password.
        </AuthHeading>
        <Link href="/login" replace className={buttonVariants({ size: 'lg' })}>
          Sign in <ArrowRightIcon data-icon="inline-end" />
        </Link>
      </div>
    );
  }

  const backToLogin = (
    <Link
      href="/login"
      replace
      className={`mt-5 self-center text-sm ${authLink}`}
    >
      Back to sign in
    </Link>
  );

  if (status === 'invalid' || token === null) {
    return (
      <>
        <div role="alert" className="flex flex-col">
          <AuthHeading title="Link unavailable">
            This link has expired, has already been used, or is incomplete.
          </AuthHeading>
          <Link
            href="/forgot-password"
            replace
            className={buttonVariants({ size: 'lg' })}
          >
            Request a new link <ArrowRightIcon data-icon="inline-end" />
          </Link>
        </div>
        {backToLogin}
      </>
    );
  }

  if (status === 'complete') {
    return (
      <>
        <div role="status">
          <AuthHeading title="Check your email">
            If there’s an account with that email, you’ll receive a password
            reset link. It expires in 30 minutes.
          </AuthHeading>
          <Button
            type="button"
            variant="link"
            className="h-auto p-0"
            onClick={() => setStatus('idle')}
          >
            Try another email
          </Button>
        </div>
        {backToLogin}
      </>
    );
  }

  return (
    <>
      <AuthHeading
        title={request ? 'Forgot your password?' : 'Choose a new password'}
      >
        {request
          ? `Enter the email you use for ${BRAND.name} and we’ll send you a reset link.`
          : 'Changing your password will sign you out on all devices.'}
      </AuthHeading>
      <form method="post" onSubmit={submit} className="flex flex-col gap-4">
        {request ? (
          <EmailField />
        ) : (
          <>
            <PasswordField kind="reset" />
            <PasswordField kind="confirm" />
          </>
        )}
        <AuthSubmit pending={status === 'pending'} error={error}>
          {request ? 'Send reset link' : 'Reset password'}
        </AuthSubmit>
      </form>
      {backToLogin}
    </>
  );
}
