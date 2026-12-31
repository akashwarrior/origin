/** Hotkeys are written like "mod+k" (⌘ on Apple platforms, Ctrl elsewhere), "ctrl+shift+d" or "mod+shift+\\". */
type Hotkey = {
  key: string;
  mod: boolean;
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
  shift: boolean;
};
type Modifier = 'mod' | 'ctrl' | 'meta' | 'alt' | 'shift';

const MODIFIERS = new Set(['mod', 'ctrl', 'meta', 'alt', 'shift']);

const APPLE_LABELS: Record<string, string> = {
  escape: 'Esc',
  meta: '⌘',
  ctrl: '⌃',
  alt: '⌥',
  shift: '⇧',
  enter: '↵',
};
const OTHER_LABELS: Record<string, string> = {
  escape: 'Esc',
  meta: 'Win',
  ctrl: 'Ctrl',
  alt: 'Alt',
  shift: 'Shift',
  enter: 'Enter',
};

export function isApplePlatform() {
  if (typeof navigator === 'undefined') {
    return false;
  }
  const { userAgentData } = navigator as Navigator & {
    userAgentData?: { platform?: string };
  };
  return /mac|iphone|ipad|ipod/i.test(
    userAgentData?.platform || navigator.platform || navigator.userAgent,
  );
}

/** A trailing "+" is the plus key ("mod++"). Null for a hotkey without exactly one key. */
function parseHotkey(hotkey: string): Hotkey | null {
  const parsed: Hotkey = {
    key: '',
    mod: false,
    ctrl: false,
    meta: false,
    alt: false,
    shift: false,
  };
  for (const token of hotkey
    .trim()
    .split(/\+(?!$)/)
    .map(token => token.toLowerCase())) {
    if (MODIFIERS.has(token)) {
      parsed[token as Modifier] = true;
    } else if (parsed.key) {
      return null;
    } else {
      parsed.key = token;
    }
  }
  return parsed.key ? parsed : null;
}

function physicalKey(code: string) {
  if (code === 'Backslash') {
    return '\\';
  }
  return /^(?:Key|Digit)(.)$/.exec(code)?.[1].toLowerCase();
}

/** Whether `event` is `hotkey`, with exactly its modifiers held. */
export function matchesHotkey(
  event: KeyboardEvent,
  hotkey: string,
  apple = isApplePlatform(),
) {
  const want = parseHotkey(hotkey);
  // Autofill dispatches keydown without a key.
  if (!want || !event.key) {
    return false;
  }
  if (
    event.metaKey !== (want.meta || (want.mod && apple)) ||
    event.ctrlKey !== (want.ctrl || (want.mod && !apple)) ||
    event.altKey !== want.alt ||
    event.shiftKey !== want.shift
  ) {
    return false;
  }
  if (event.key.toLowerCase() === want.key) {
    return true;
  }
  // Alt and Shift change the typed character (⌥T is "†", ⇧\ is "|"), and so do non-Latin layouts:
  // then match the key's place. An ASCII character typed plainly is trusted, so AZERTY's A is "a".
  const remapped = event.altKey || event.shiftKey || !/^[ -~]$/.test(event.key);
  return remapped && physicalKey(event.code ?? '') === want.key;
}

/** The keycaps for `hotkey` on this platform, modifiers in the platform's order: ["⇧", "⌘", "\\"]. */
export function hotkeyLabels(hotkey: string, apple: boolean) {
  const want = parseHotkey(hotkey);
  if (!want) {
    return [];
  }
  const labels = apple ? APPLE_LABELS : OTHER_LABELS;
  const parts: string[] = [];
  if (want.ctrl || (want.mod && !apple)) {
    parts.push(labels.ctrl);
  }
  if (want.alt) {
    parts.push(labels.alt);
  }
  if (want.shift) {
    parts.push(labels.shift);
  }
  if (want.meta || (want.mod && apple)) {
    parts.push(labels.meta);
  }
  const { key } = want;
  parts.push(labels[key] ?? key[0].toUpperCase() + key.slice(1));
  return parts;
}
