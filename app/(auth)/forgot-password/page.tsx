import { PasswordRecovery } from "@/components/auth/password-recovery";

export const metadata = { title: "Forgot password · Origin" };

export default function ForgotPasswordPage() {
  return <PasswordRecovery mode="request" />;
}
