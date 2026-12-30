"use client";

import { useState } from "react";
import { toast } from "sonner";

import { errorMessage } from "@/lib/utils";
import { authClient } from "@/lib/auth-client";

/**
 * Connects GitHub to the signed-in account (whatever they signed in with): GitHub's authorization,
 * then /api/github/installed, which goes on to install the app if it isn't installed anywhere yet.
 */
async function connectGitHub() {
  const { error } = await authClient.linkSocial({
    provider: "github",
    callbackURL: "/api/github/installed",
    errorCallbackURL: "/settings/github",
  });
  if (error) {
    throw new Error(error.message ?? "Couldn't reach GitHub");
  }
}

export function useConnectGitHub() {
  const [connecting, setConnecting] = useState(false);

  async function connect() {
    if (connecting) {
      return;
    }
    setConnecting(true);
    try {
      await connectGitHub();
    } catch (error) {
      toast.error(errorMessage(error, "Couldn't reach GitHub"));
      setConnecting(false);
    }
  }

  return { connect, connecting };
}
