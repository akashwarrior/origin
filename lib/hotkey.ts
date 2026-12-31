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
  return /mac|iphone|ipad|ipod/i.test(navigator.userAgent);
}

const MODIFIERS = ['ctrl', 'alt', 'shift', 'meta'];

function parseHotkey(hotkey: string, apple: boolean) {
  // Keep the final plus intact in shortcuts such as mod++.
  const tokens = hotkey
    .trim()
    .toLowerCase()
    .split(/\+(?!$)/);
  const key = tokens.pop();
  if (!key) {
    return null;
  }
  const mod = apple ? 'meta' : 'ctrl';
  const modifiers = tokens.map(token => (token === 'mod' ? mod : token));
  if (modifiers.some(token => !MODIFIERS.includes(token))) {
    return null;
  }
  return { key, modifiers };
}

function physicalKey(code: string) {
  if (code === 'Backslash') {
    return '\\';
  }
  return /^(?:Key|Digit)(.)$/.exec(code)?.[1].toLowerCase();
}

export function matchesHotkey(
  event: KeyboardEvent,
  hotkey: string,
  apple = isApplePlatform(),
) {
  const want = parseHotkey(hotkey, apple);
  if (!want || !event.key) {
    return false;
  }
  if (
    event.metaKey !== want.modifiers.includes('meta') ||
    event.ctrlKey !== want.modifiers.includes('ctrl') ||
    event.altKey !== want.modifiers.includes('alt') ||
    event.shiftKey !== want.modifiers.includes('shift')
  ) {
    return false;
  }
  if (event.key.toLowerCase() === want.key) {
    return true;
  }
  // Use key position for remapped characters such as ⌥T (†) and non-Latin layouts.
  const remapped = event.altKey || event.shiftKey || !/^[ -~]$/.test(event.key);
  return remapped && physicalKey(event.code) === want.key;
}

export function hotkeyLabels(hotkey: string, apple: boolean) {
  const want = parseHotkey(hotkey, apple);
  if (!want) {
    return [];
  }
  const labels = apple ? APPLE_LABELS : OTHER_LABELS;
  const parts = MODIFIERS.filter(modifier =>
    want.modifiers.includes(modifier),
  ).map(modifier => labels[modifier]);
  const { key } = want;
  parts.push(labels[key] ?? key[0].toUpperCase() + key.slice(1));
  return parts;
}
