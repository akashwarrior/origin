'use client';

import { useState } from 'react';
import { toast } from 'sonner';

import { authClient } from '@/lib/auth-client';
import { errorMessage } from '@/lib/utils';

export function useConnectGitHub() {
  const [connecting, setConnecting] = useState(false);

  async function connect() {
    if (connecting) {
      return;
    }
    setConnecting(true);
    try {
      const { error } = await authClient.linkSocial({
        provider: 'github',
        callbackURL: '/api/github/installed',
        errorCallbackURL: '/settings/github',
      });
      if (error) {
        throw new Error(error.message ?? "Couldn't reach GitHub");
      }
    } catch (error) {
      toast.error(errorMessage(error, "Couldn't reach GitHub"));
      setConnecting(false);
    }
  }

  return { connect, connecting };
}
