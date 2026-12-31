type HapticKind = 'tick' | 'tap' | 'success';

const PATTERNS: Record<HapticKind, number | number[]> = {
  tick: 10,
  tap: 10,
  success: [12, 45, 17],
};

/** A short vibration on phones that support it; nothing elsewhere. */
function haptic(kind: HapticKind = 'tick') {
  if (
    typeof navigator === 'undefined' ||
    typeof navigator.vibrate !== 'function'
  ) {
    return;
  }
  try {
    navigator.vibrate(PATTERNS[kind]);
  } catch {}
}

export { haptic };
