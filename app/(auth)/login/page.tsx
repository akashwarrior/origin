import { AuthForm } from "@/components/auth/auth-form";
import { isPreviewId } from "@/lib/preview/access";
import { socialProviders } from "@/lib/auth";
import { signInErrorMessage } from "@/lib/auth-errors";

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const { error, preview } = await searchParams;
  return (
    <AuthForm
      type="login"
      preview={typeof preview === "string" && isPreviewId(preview) ? preview : undefined}
      providers={socialProviders}
      error={signInErrorMessage(typeof error === "string" ? error : undefined)}
    />
  );
}
