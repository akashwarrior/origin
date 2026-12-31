'use client';

import { useEffect, useEffectEvent } from 'react';

import { matchesHotkey } from '@/lib/hotkey';

// Returning false lets the focused widget handle the shortcut.
export function useHotkeys(
  bindings: Record<string, (event: KeyboardEvent) => void | false>,
  {
    enabled = true,
    capture = false,
  }: { enabled?: boolean; capture?: boolean } = {},
) {
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.repeat) {
      return;
    }
    for (const [hotkey, handler] of Object.entries(bindings)) {
      if (!matchesHotkey(event, hotkey)) {
        continue;
      }
      if (handler(event) === false) {
        return;
      }
      event.preventDefault();
      if (capture) {
        event.stopPropagation();
      }
      return;
    }
  });

  useEffect(() => {
    if (!enabled) {
      return;
    }
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    window.addEventListener('keydown', listener, capture);
    return () => window.removeEventListener('keydown', listener, capture);
  }, [enabled, capture]);
}
