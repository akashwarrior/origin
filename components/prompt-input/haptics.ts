export function haptic(kind: 'tap' | 'success' = 'tap') {
  navigator.vibrate?.(kind === 'success' ? [12, 45, 17] : 10);
}
