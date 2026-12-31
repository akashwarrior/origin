'use client';

import Link from 'next/link';
import { useState } from 'react';

import { GitHubMark } from '@/components/common/github-mark';
import { Button } from '@/components/ui/button';
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldSeparator,
} from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import type { SocialProvider } from '@/lib/auth';
import { authClient } from '@/lib/auth-client';
import { BRAND } from '@/lib/brand';
import { errorMessage } from '@/lib/utils';

import {
  AuthHeading,
  AuthSubmit,
  EmailField,
  PasswordField,
  authLink,
} from './auth-fields';

const socialButtons = {
  github: { label: 'GitHub', Icon: GitHubMark },
  google: { label: 'Google', Icon: GoogleMark },
};

export function AuthForm({
  type,
  providers,
  error: initialError,
  preview,
}: {
  type: 'login' | 'signup';
  providers: SocialProvider[];
  error: string | null;
  preview?: string;
}) {
  const isLogin = type === 'login';
  const callback = preview ? `/preview/${preview}` : '/';
  const [pending, setPending] = useState<'email' | SocialProvider | null>(null);
  const [error, setError] = useState(initialError);

  function submitEmail(fields: FormData) {
    const email = String(fields.get('email')).trim();
    const password = String(fields.get('password'));
    if (isLogin) {
      return authClient.signIn.email({ email, password, rememberMe: true });
    }
    const name = String(fields.get('name')).trim();
    return authClient.signUp.email({ email, password, name });
  }

  async function authenticate(input: FormData | SocialProvider) {
    if (pending) {
      return;
    }
    const byEmail = input instanceof FormData;
    setPending(byEmail ? 'email' : input);
    setError(null);
    try {
      const { error } = byEmail
        ? await submitEmail(input)
        : await authClient.signIn.social({
            provider: input,
            callbackURL: callback,
            errorCallbackURL: preview
              ? `/login?preview=${preview}`
              : `/${type}`,
          });
      if (error) {
        throw new Error(error.message);
      }
      if (byEmail) {
        window.location.replace(callback);
      }
    } catch (cause) {
      const fallback = !byEmail
        ? "Couldn't reach the sign-in provider"
        : isLogin
          ? "Couldn't sign you in"
          : "Couldn't create your account";
      setError(errorMessage(cause, fallback));
      setPending(null);
    }
  }

  return (
    <>
      <AuthHeading
        title={isLogin ? `Sign in to ${BRAND.name}` : 'Create your account'}
      >
        {isLogin ? `New to ${BRAND.name}? ` : 'Already have an account? '}
        <Link
          replace
          href={isLogin ? '/signup' : '/login'}
          className={authLink}
        >
          {isLogin ? 'Create an account' : 'Sign in'}
        </Link>
      </AuthHeading>

      <FieldGroup>
        {providers.length > 0 && (
          <>
            <div className="grid grid-cols-2 gap-3">
              {providers.map(provider => {
                const { label, Icon } = socialButtons[provider];
                return (
                  <Button
                    key={provider}
                    type="button"
                    size="lg"
                    variant="outline"
                    disabled={pending !== null}
                    aria-label={`Continue with ${label}`}
                    onClick={() => void authenticate(provider)}
                    className="only:col-span-2"
                  >
                    {pending === provider ? <Spinner /> : <Icon />}
                    {label}
                  </Button>
                );
              })}
            </div>
            <FieldSeparator>or with email</FieldSeparator>
          </>
        )}

        <form
          method="post"
          onSubmit={event => {
            event.preventDefault();
            void authenticate(new FormData(event.currentTarget));
          }}
          className="flex flex-col gap-4"
        >
          {!isLogin && (
            <Field>
              <FieldLabel htmlFor="name">Name</FieldLabel>
              <Input
                id="name"
                name="name"
                autoComplete="name"
                placeholder="Your name"
                required
              />
            </Field>
          )}
          <EmailField />
          <PasswordField kind={type} />
          <AuthSubmit
            pending={pending === 'email'}
            disabled={pending !== null}
            error={error}
          >
            {isLogin ? 'Sign in' : 'Create account'}
          </AuthSubmit>
        </form>
      </FieldGroup>

      {!isLogin && (
        <p className="mt-5 text-center text-sm text-muted-foreground">
          Free during beta.{' '}
          <Link href="/#pricing" className={authLink}>
            See what’s included
          </Link>
        </p>
      )}
    </>
  );
}

function GoogleMark() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.52 12.27c0-.85-.08-1.67-.22-2.45H12v4.64h6.46a5.52 5.52 0 0 1-2.4 3.62v3h3.88c2.27-2.09 3.58-5.17 3.58-8.81Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.96-1.07 7.94-2.9l-3.88-3.01c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.71-4.95H1.28v3.11A12 12 0 0 0 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.29 14.29A7.2 7.2 0 0 1 4.91 12c0-.8.14-1.57.38-2.29V6.6H1.28a12 12 0 0 0 0 10.8l4.01-3.11Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.77c1.76 0 3.34.61 4.59 1.8l3.44-3.44A11.5 11.5 0 0 0 12 0 12 12 0 0 0 1.28 6.6l4.01 3.11C6.23 6.88 8.88 4.77 12 4.77Z"
      />
    </svg>
  );
}
