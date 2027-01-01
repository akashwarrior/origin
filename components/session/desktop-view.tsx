'use client';

import type RFB from '@novnc/novnc';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { Loading, Placeholder } from '@/components/common/states';
import { Button } from '@/components/ui/button';
import { sendJson } from '@/lib/queries';
import { errorMessage } from '@/lib/utils';

function subscribeVisibility(onChange: () => void) {
  document.addEventListener('visibilitychange', onChange);
  return () => document.removeEventListener('visibilitychange', onChange);
}

export function DesktopView({ projectId }: { projectId: string }) {
  const visible = useSyncExternalStore(
    subscribeVisibility,
    () => !document.hidden,
    () => false,
  );
  return visible ? <DesktopStream projectId={projectId} /> : null;
}

function DesktopStream({ projectId }: { projectId: string }) {
  const screen = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<string | null>('');

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const node = screen.current!;
    let client: RFB | undefined;
    async function connect() {
      const { default: RemoteDesktop } = await import('@novnc/novnc');
      if (signal.aborted) {
        return;
      }
      const { url } = await sendJson<{ url: string }>(
        `/api/projects/${projectId}/desktop`,
        'POST',
        undefined,
        'Could not start the desktop.',
        signal,
      );
      if (signal.aborted) {
        return;
      }
      client = new RemoteDesktop(node, url);
      client.viewOnly = true;
      client.focusOnClick = false;
      client.scaleViewport = true;
      client.addEventListener('connect', () => {
        if (!signal.aborted) {
          setStatus(null);
        }
      });
      client.addEventListener('disconnect', () => {
        if (!signal.aborted) {
          setStatus('Desktop disconnected.');
        }
      });
      client.addEventListener('credentialsrequired', () =>
        client?.disconnect(),
      );
    }
    void connect().catch(error => {
      if (!signal.aborted) {
        setStatus(errorMessage(error, 'Could not connect to the desktop.'));
      }
    });
    return () => {
      controller.abort();
      client?.disconnect();
      node.replaceChildren();
    };
  }, [projectId, attempt]);

  return (
    <div className="relative size-full overflow-hidden">
      <div
        ref={screen}
        inert
        className="pointer-events-none size-full select-none"
      />
      {status !== null && (
        <div className="absolute inset-0 bg-background">
          {status ? (
            <Placeholder description={status}>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setStatus('');
                  setAttempt(value => value + 1);
                }}
              >
                Reconnect
              </Button>
            </Placeholder>
          ) : (
            <Loading description="Connecting to desktop…" />
          )}
        </div>
      )}
    </div>
  );
}
