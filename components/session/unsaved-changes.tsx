'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { DiscardChangesDialog } from './discard-changes-dialog';

type Leave = () => void;

// Commands and logout can leave the session without a link click.
export function confirmLeave(action: Leave) {
  const event = new CustomEvent('origin:leave', {
    cancelable: true,
    detail: action,
  });
  if (window.dispatchEvent(event)) {
    action();
  }
}

function warn(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = true;
}

// Logout already asked for confirmation before ending the session.
export function redirectAfterLogout() {
  window.removeEventListener('beforeunload', warn);
  window.location.replace('/');
}

/** Mounted only while at least one editor tab has unsaved changes. */
export function UnsavedChangesWarning() {
  const router = useRouter();
  const [pending, setPending] = useState<{ leave: Leave } | null>(null);

  useEffect(() => {
    const requestLeave = (event: Event, leave: Leave) => {
      event.preventDefault();
      setPending({ leave });
    };
    const click = (event: MouseEvent) => {
      const { target, button, metaKey, ctrlKey, shiftKey, altKey } = event;
      if (
        event.defaultPrevented ||
        button ||
        metaKey ||
        ctrlKey ||
        shiftKey ||
        altKey
      ) {
        return;
      }
      const link =
        target instanceof Element &&
        target.closest('a[href]:not([download]):not([target])');
      if (
        link instanceof HTMLAnchorElement &&
        link.origin === location.origin &&
        link.pathname !== location.pathname
      ) {
        const href = link.href;
        requestLeave(event, () => router.push(href));
      }
    };

    // Hold back/forward before Next replaces the editor. Replay only on confirmation.
    const traverse = (event: NavigateEvent) => {
      if (
        event.navigationType !== 'traverse' ||
        !event.cancelable ||
        event.info === 'discard'
      ) {
        return;
      }
      const { key, url, sameDocument } = event.destination;
      if (
        sameDocument &&
        key &&
        url &&
        new URL(url).pathname !== location.pathname
      ) {
        requestLeave(event, () =>
          window.navigation.traverseTo(key, { info: 'discard' }),
        );
      }
    };

    const controller = new AbortController();
    const { signal } = controller;
    window.addEventListener('beforeunload', warn, { signal });
    window.addEventListener(
      'origin:leave',
      event => requestLeave(event, (event as CustomEvent<Leave>).detail),
      { signal },
    );
    document.addEventListener('click', click, { signal, capture: true });
    window.navigation?.addEventListener('navigate', traverse, { signal });
    return () => controller.abort();
  }, [router]);

  return (
    <DiscardChangesDialog
      open={!!pending}
      onCancel={() => setPending(null)}
      onDiscard={() => {
        setPending(null);
        pending?.leave();
      }}
    />
  );
}
