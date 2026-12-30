"use client";

import Link from "next/link";
import { useState } from "react";
import { AuthHeading } from "@/components/auth/auth-heading";
import { PasswordInput } from "@/components/auth/password-input";
import { ArrowRightIcon } from "@/components/common/contour";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";

import { authClient } from "@/lib/auth-client";

type RecoveryProps = { mode: "request" } | { mode: "reset"; token: string | null };

const linkStyle = "text-sm font-medium text-primary underline-offset-4 hover:underline";

export function PasswordRecovery(props: RecoveryProps) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [complete, setComplete] = useState(false);
  const [invalid, setInvalid] = useState(props.mode === "reset" && !props.token);
  const request = props.mode === "request";

  async function submit(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) {
      return;
    }
    const fields = new FormData(event.currentTarget);
    const newPassword = String(fields.get("password") ?? "");
    if (!request && newPassword !== fields.get("confirm")) {
      setError("The passwords don’t match. Please try again.");
      return;
    }
    setError(null);
    setPending(true);
    try {
      const { error } = request
        ? await authClient.requestPasswordReset({ email: String(fields.get("email")).trim() })
        : await authClient.resetPassword({ token: props.token ?? undefined, newPassword });
      if (!error) {
        setComplete(true);
      } else if (error.code === "INVALID_TOKEN") {
        setInvalid(true);
      } else if (error.status === 429) {
        setError("Too many attempts. Wait a minute and try again.");
      } else if (error.code === "RESET_PASSWORD_DISABLED") {
        setError("Password recovery is currently unavailable. Please contact support.");
      } else {
        setError(
          request
            ? "Couldn’t request a reset link. Check your email address and try again."
            : "Couldn’t update your password. Please try again.",
        );
      }
    } catch {
      setError("Couldn’t reach Origin. Check your connection and try again.");
    } finally {
      setPending(false);
    }
  }

  if (complete && !request) {
    return (
      <div className="flex flex-col" role="status">
        <AuthHeading>Password updated</AuthHeading>
        <p className="mt-2.5 mb-7 text-[15px] leading-6 text-muted-foreground">
          You’ve been signed out on all devices. Sign in with your new password.
        </p>
        <Link href="/login" replace className={buttonVariants({ size: "lg" })}>
          Sign in <ArrowRightIcon data-icon="inline-end" />
        </Link>
      </div>
    );
  }

  return (
    <div className="flex flex-col">
      {invalid ? (
        <div role="alert" className="flex flex-col">
          <AuthHeading>Link unavailable</AuthHeading>
          <p className="mt-2.5 mb-7 text-[15px] leading-6 text-muted-foreground">
            This link has expired, has already been used, or is incomplete.
          </p>
          <Link href="/forgot-password" replace className={buttonVariants({ size: "lg" })}>
            Request a new link <ArrowRightIcon data-icon="inline-end" />
          </Link>
        </div>
      ) : complete ? (
        <div role="status">
          <AuthHeading>Check your email</AuthHeading>
          <p className="mt-2.5 mb-4 text-[15px] leading-6 text-muted-foreground">
            If there’s an account with that email, you’ll receive a password reset link. It expires in 30
            minutes.
          </p>
          <Button type="button" variant="link" className="h-auto p-0" onClick={() => setComplete(false)}>
            Try another email
          </Button>
        </div>
      ) : (
        <>
          <AuthHeading>{request ? "Forgot your password?" : "Choose a new password"}</AuthHeading>
          <p className="mt-2.5 mb-7 text-[15px] leading-6 text-muted-foreground">
            {request
              ? "Enter the email you use for Origin and we’ll send you a reset link."
              : "Changing your password will sign you out on all devices."}
          </p>
          <form method="post" onSubmit={submit} className="flex flex-col gap-4">
            {request ? (
              <Field>
                <FieldLabel htmlFor="email">Email</FieldLabel>
                <Input
                  id="email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="you@example.com"
                  required
                />
              </Field>
            ) : (
              <>
                <Field>
                  <div className="flex items-center justify-between gap-2">
                    <FieldLabel htmlFor="password">New password</FieldLabel>
                    <FieldDescription>8 characters minimum</FieldDescription>
                  </div>
                  <PasswordInput
                    id="password"
                    name="password"
                    placeholder="Choose a password"
                    maxLength={128}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="confirm">Confirm password</FieldLabel>
                  <PasswordInput
                    id="confirm"
                    name="confirm"
                    placeholder="Repeat your password"
                    maxLength={128}
                  />
                </Field>
              </>
            )}
            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <Button type="submit" size="lg" disabled={pending} className="group mt-2">
              {pending && <Spinner />}
              {request ? "Send reset link" : "Reset password"}
              {!pending && (
                <ArrowRightIcon
                  data-icon="inline-end"
                  className="transition-transform group-hover:translate-x-0.5"
                />
              )}
            </Button>
          </form>
        </>
      )}
      <Link href="/login" replace className={`mt-5 self-center ${linkStyle}`}>
        Back to sign in
      </Link>
    </div>
  );
}
