import { AuthForm } from '@/components/auth/auth-form';
import { isPreviewId } from '@/lib/preview/access';
import { socialProviders } from '@/lib/auth';
import { signInErrorMessage } from '@/lib/auth-errors';
import { BRAND } from '@/lib/brand';

export const metadata = { title: `Sign in · ${BRAND.name}` };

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
