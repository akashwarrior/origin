import type { Metadata } from 'next';

import { AuthForm } from '@/components/auth/auth-form';
import { socialProviders } from '@/lib/auth';
import { signInErrorMessage } from '@/lib/auth-errors';
import { isPreviewId } from '@/lib/preview/access';

export const metadata: Metadata = { title: 'Sign in' };

export default async function LoginPage({ searchParams }: PageProps<'/login'>) {
  const { error, preview } = await searchParams;
  return (
    <AuthForm
      type="login"
      preview={
        typeof preview === 'string' && isPreviewId(preview)
          ? preview
          : undefined
      }
      providers={socialProviders}
      error={signInErrorMessage(error)}
    />
  );
}
