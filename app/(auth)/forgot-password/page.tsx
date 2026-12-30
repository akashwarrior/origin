import { PasswordRecovery } from "@/components/auth/password-recovery";
import { BRAND } from "@/lib/brand";

export const metadata = { title: `Forgot password · ${BRAND.name}` };

export default function ForgotPasswordPage() {
  return <PasswordRecovery mode="request" />;
}
