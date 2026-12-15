import type { Metadata } from "next";
import { PasswordRecovery } from "@/components/auth/password-recovery";

export const metadata: Metadata = {
  title: "Reset password · Origin",
  referrer: "no-referrer",
  robots: { index: false },
};

export default async function ResetPasswordPage({ searchParams }: PageProps<"/reset-password">) {
  const { token, error } = await searchParams;
  const validToken = !error && typeof token === "string" && token ? token : null;
  return <PasswordRecovery key={validToken} mode="reset" token={validToken} />;
}
