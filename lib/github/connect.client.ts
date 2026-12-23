import { authClient } from "@/lib/auth-client";

/**
 * Connects GitHub to the signed-in account (whatever they signed in with): GitHub's authorization,
 * then /api/github/installed, which goes on to install the app if it isn't installed anywhere yet.
 */
export async function connectGitHub() {
  const { error } = await authClient.linkSocial({
    provider: "github",
    callbackURL: "/api/github/installed",
    errorCallbackURL: "/settings/github",
  });
  if (error) throw new Error(error.message ?? "Couldn't reach GitHub");
}
