"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRightIcon } from "@/components/common/contour";

import { AuthHeading } from "@/components/auth/auth-heading";
import { PasswordInput } from "@/components/auth/password-input";
import { GitHubMark } from "@/components/common/github-mark";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldSeparator } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { authClient } from "@/lib/auth-client";
import type { SocialProvider } from "@/lib/auth";
import { BRAND } from "@/lib/brand";
import { errorMessage } from "@/lib/utils";

type Pending = "email" | SocialProvider | null;

export function AuthForm({
  type,
  providers,
  error: initialError,
  preview,
}: {
  type: "login" | "signup";
  providers: SocialProvider[];
  error?: string | null;
  preview?: string;
}) {
  const router = useRouter();
  const isLogin = type === "login";
  const callback = preview ? `/preview/${preview}` : "/";
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState<Pending>(null);
  const [error, setError] = useState<string | null>(initialError ?? null);

  const submit = async (event: React.SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) {
      return;
    }
    setPending("email");
    setError(null);
    try {
      const { error } = isLogin
        ? await authClient.signIn.email({ email, password, rememberMe: true })
        : await authClient.signUp.email({ email, password, name });
      if (error) {
        throw new Error(error.message);
      }
      if (preview) {
        return window.location.replace(callback);
      }
      router.replace(callback);
      router.refresh();
    } catch (cause) {
      setError(errorMessage(cause, isLogin ? "Couldn't sign you in" : "Couldn't create your account"));
      setPending(null);
    }
  };

  const social = async (provider: SocialProvider) => {
    if (pending) {
      return;
    }
    setPending(provider);
    setError(null);
    try {
      // On success the browser leaves for the provider; failures come back as `?error=`.
      const { error } = await authClient.signIn.social({
        provider,
        callbackURL: callback,
        errorCallbackURL: preview ? `/login?preview=${preview}` : isLogin ? "/login" : "/signup",
      });
      if (error) {
        throw new Error(error.message);
      }
    } catch (cause) {
      setError(errorMessage(cause, "Couldn't reach the sign-in provider"));
      setPending(null);
    }
  };

  return (
    <div className="flex flex-col">
      <AuthHeading>{isLogin ? `Sign in to ${BRAND.name}` : "Create your account"}</AuthHeading>
      <p className="mt-2.5 mb-7 text-[15px] leading-6 text-muted-foreground">
        {isLogin ? `New to ${BRAND.name}? ` : "Already have an account? "}
        <Link
          replace
          href={isLogin ? "/signup" : "/login"}
          className="font-medium text-primary underline-offset-4 hover:underline"
        >
          {isLogin ? "Create an account" : "Sign in"}
        </Link>
      </p>

      <FieldGroup>
        {providers.length > 0 && (
          <>
            <div className="grid grid-cols-2 gap-3">
              {providers.map((provider) => {
                const label = provider === "github" ? "GitHub" : "Google";
                return (
                  <Button
                    key={provider}
                    type="button"
                    size="lg"
                    variant="outline"
                    disabled={pending !== null}
                    aria-label={`Continue with ${label}`}
                    onClick={() => void social(provider)}
                    className="only:col-span-2"
                  >
                    {pending === provider ? (
                      <Spinner />
                    ) : provider === "github" ? (
                      <GitHubMark />
                    ) : (
                      <GoogleMark />
                    )}
                    {label}
                  </Button>
                );
              })}
            </div>
            <FieldSeparator>or with email</FieldSeparator>
          </>
        )}

        <form onSubmit={submit} className="flex flex-col gap-4">
          {!isLogin && (
            <Field>
              <FieldLabel htmlFor="name">Name</FieldLabel>
              <Input
                id="name"
                autoComplete="name"
                placeholder="Your name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
              />
            </Field>
          )}
          <Field>
            <FieldLabel htmlFor="email">Email</FieldLabel>
            <Input
              id="email"
              type="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="you@example.com"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
            />
          </Field>
          <Field>
            <div className="flex items-center justify-between gap-2">
              <FieldLabel htmlFor="password">Password</FieldLabel>
              {isLogin ? (
                <Link
                  href="/forgot-password"
                  className="text-sm font-medium text-primary underline-offset-4 hover:underline"
                >
                  Forgot password?
                </Link>
              ) : (
                <FieldDescription>8 characters minimum</FieldDescription>
              )}
            </div>
            <PasswordInput
              id="password"
              autoComplete={isLogin ? "current-password" : "new-password"}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder={isLogin ? "Enter your password" : "Choose a password"}
            />
          </Field>

          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          <Button type="submit" size="lg" disabled={pending !== null} className="group mt-2">
            {pending === "email" && <Spinner />}
            {isLogin ? "Sign in" : "Create account"}
            {pending !== "email" && (
              <ArrowRightIcon
                data-icon="inline-end"
                className="transition-transform group-hover:translate-x-0.5"
              />
            )}
          </Button>
        </form>
      </FieldGroup>

      {!isLogin && (
        <p className="mt-5 text-center text-sm text-muted-foreground">
          Free during beta.{" "}
          <Link href="/#pricing" className="font-medium text-primary underline-offset-4 hover:underline">
            See what’s included
          </Link>
        </p>
      )}
    </div>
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
