'use client';

import Link from 'next/link';
import { useState, type ReactNode } from 'react';

import {
  ArrowRightIcon,
  EyeIcon,
  EyeOffIcon,
} from '@/components/common/contour';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group';
import { Spinner } from '@/components/ui/spinner';

export const authLink =
  'font-medium text-primary underline-offset-4 hover:underline';

export function AuthHeading({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <header className="mb-7">
      <h1 className="text-[clamp(1.875rem,4vw,2.25rem)] leading-[1.15] font-[550] tracking-[-0.05em] text-balance">
        {title}
      </h1>
      <p className="mt-2.5 text-[15px] leading-6 text-muted-foreground">
        {children}
      </p>
    </header>
  );
}

export function EmailField() {
  return (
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
  );
}

export function PasswordField({
  kind,
}: {
  kind: 'login' | 'signup' | 'reset' | 'confirm';
}) {
  const [visible, setVisible] = useState(false);
  const login = kind === 'login';
  const confirm = kind === 'confirm';
  const name = confirm ? 'confirm' : 'password';

  return (
    <Field>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <FieldLabel htmlFor={name}>
          {confirm
            ? 'Confirm password'
            : kind === 'reset'
              ? 'New password'
              : 'Password'}
        </FieldLabel>
        {login && (
          <Link href="/forgot-password" className={`text-sm ${authLink}`}>
            Forgot password?
          </Link>
        )}
        {!login && !confirm && (
          <FieldDescription>8 characters minimum</FieldDescription>
        )}
      </div>
      <InputGroup>
        <InputGroupInput
          id={name}
          name={name}
          type={visible ? 'text' : 'password'}
          autoComplete={login ? 'current-password' : 'new-password'}
          autoCapitalize="none"
          spellCheck={false}
          placeholder={
            login
              ? 'Enter your password'
              : confirm
                ? 'Repeat your password'
                : 'Choose a password'
          }
          minLength={8}
          maxLength={128}
          required
        />
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            size="icon-xs"
            aria-label={visible ? 'Hide password' : 'Show password'}
            aria-controls={name}
            onClick={() => setVisible(shown => !shown)}
          >
            {visible ? <EyeOffIcon /> : <EyeIcon />}
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </Field>
  );
}

export function AuthSubmit({
  pending,
  disabled,
  error,
  children,
}: {
  pending: boolean;
  disabled?: boolean;
  error: string | null;
  children: string;
}) {
  return (
    <>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <Button
        type="submit"
        size="lg"
        disabled={pending || disabled}
        className="group mt-2"
      >
        {pending && <Spinner />}
        {children}
        {!pending && (
          <ArrowRightIcon
            data-icon="inline-end"
            className="transition-transform group-hover:translate-x-0.5"
          />
        )}
      </Button>
    </>
  );
}
