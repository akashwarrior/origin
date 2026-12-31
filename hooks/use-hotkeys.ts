'use client';

import { useEffect, useEffectEvent, useSyncExternalStore } from 'react';

import { isApplePlatform, matchesHotkey } from '@/lib/hotkey';

const subscribeNothing = () => () => {};

/** Whether shortcuts use Apple's modifiers; false on the server. */
export function useIsApple() {
  return useSyncExternalStore(subscribeNothing, isApplePlatform, () => false);
}

/**
 * Window-wide shortcuts. A handler that returns `false` lets the key through; otherwise its default
 * is prevented, so other listeners skip it. `capture` handles keys before focused widgets (the
 * terminal, the editor) see them.
 */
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
