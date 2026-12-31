import type { Metadata } from 'next';

import { PasswordRecovery } from '@/components/auth/password-recovery';

export const metadata: Metadata = { title: 'Forgot password' };

export default function ForgotPasswordPage() {
  return <PasswordRecovery mode="request" />;
}
