import { AuthForm } from "@/components/auth/auth-form";
import { socialProviders } from "@/lib/auth";
import { signInErrorMessage } from "@/lib/auth-errors";

export default async function SignupPage({
  searchParams,
}: PageProps<"/signup">) {
  const { error } = await searchParams;
  return (
    <AuthForm
      type="signup"
      providers={socialProviders}
      error={signInErrorMessage(typeof error === "string" ? error : undefined)}
    />
  );
}
