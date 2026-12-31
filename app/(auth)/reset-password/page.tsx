import type { Metadata } from 'next';
import { PasswordRecovery } from '@/components/auth/password-recovery';
import { BRAND } from '@/lib/brand';

export const metadata: Metadata = {
  title: `Reset password · ${BRAND.name}`,
  referrer: 'no-referrer',
  robots: { index: false },
};

export default async function ResetPasswordPage({
  searchParams,
}: PageProps<'/reset-password'>) {
  const { token, error } = await searchParams;
  const validToken =
    !error && typeof token === 'string' && token ? token : null;
  return <PasswordRecovery key={validToken} mode="reset" token={validToken} />;
}
