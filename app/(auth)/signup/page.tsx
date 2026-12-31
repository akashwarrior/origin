import { AuthForm } from '@/components/auth/auth-form';
import { socialProviders } from '@/lib/auth';
import { signInErrorMessage } from '@/lib/auth-errors';
import { BRAND } from '@/lib/brand';

export const metadata = { title: `Create account · ${BRAND.name}` };

export default async function SignupPage({
  searchParams,
}: PageProps<'/signup'>) {
  const { error } = await searchParams;
  return (
    <AuthForm
      type="signup"
      providers={socialProviders}
      error={signInErrorMessage(error)}
    />
  );
}
