/** Hotkeys are written like "mod+k" (⌘ on Apple platforms, Ctrl elsewhere), "ctrl+shift+d" or "mod+shift+\\". */
type Hotkey = { key: string; mod: boolean; ctrl: boolean; meta: boolean; alt: boolean; shift: boolean };
type Modifier = "mod" | "ctrl" | "meta" | "alt" | "shift";

const MODIFIERS = new Set(["mod", "ctrl", "meta", "alt", "shift"]);

const ALIASES: Record<string, string> = {
  cmd: "meta",
  command: "meta",
  control: "ctrl",
  option: "alt",
  opt: "alt",
  return: "enter",
  esc: "escape",
  up: "arrowup",
  down: "arrowdown",
  left: "arrowleft",
  right: "arrowright",
  " ": "space",
};

/** Physical keys whose character changes under Shift or Alt, by `KeyboardEvent.code`. */
const CODE_KEYS: Record<string, string> = {
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Space: "space",
};

const SHARED_LABELS: Record<string, string> = {
  space: "Space",
  tab: "Tab",
  delete: "Del",
  escape: "Esc",
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
};
const APPLE_LABELS: Record<string, string> = {
  ...SHARED_LABELS,
  meta: "⌘",
  ctrl: "⌃",
  alt: "⌥",
  shift: "⇧",
  enter: "↵",
  backspace: "⌫",
};
const OTHER_LABELS: Record<string, string> = {
  ...SHARED_LABELS,
  meta: "Win",
  ctrl: "Ctrl",
  alt: "Alt",
  shift: "Shift",
  enter: "Enter",
  backspace: "Backspace",
};

export function isApplePlatform() {
  if (typeof navigator === "undefined") return false;
  const { userAgentData } = navigator as Navigator & { userAgentData?: { platform?: string } };
  return /mac|iphone|ipad|ipod/i.test(userAgentData?.platform || navigator.platform || navigator.userAgent);
}

function normalize(key: string) {
  const lower = key.toLowerCase();
  return ALIASES[lower] ?? lower;
}

/** A trailing "+" is the plus key ("mod++"). Null for a hotkey without exactly one key. */
function parseHotkey(hotkey: string): Hotkey | null {
  const parsed: Hotkey = { key: "", mod: false, ctrl: false, meta: false, alt: false, shift: false };
  for (const token of hotkey
    .trim()
    .split(/\+(?!$)/)
    .map(normalize)) {
    if (MODIFIERS.has(token)) parsed[token as Modifier] = true;
    else if (parsed.key) return null;
    else parsed.key = token;
  }
  return parsed.key ? parsed : null;
}

function physicalKey(code: string) {
  return /^(?:Key|Digit)(.)$/.exec(code)?.[1].toLowerCase() ?? CODE_KEYS[code];
}

/** Whether `event` is `hotkey`, with exactly its modifiers held. */
export function matchesHotkey(event: KeyboardEvent, hotkey: string, apple = isApplePlatform()) {
  const want = parseHotkey(hotkey);
  // Autofill dispatches keydown without a key.
  if (!want || !event.key) return false;
  if (
    event.metaKey !== (want.meta || (want.mod && apple)) ||
    event.ctrlKey !== (want.ctrl || (want.mod && !apple)) ||
    event.altKey !== want.alt ||
    event.shiftKey !== want.shift
  ) {
    return false;
  }
  if (normalize(event.key) === want.key) return true;
  // Alt and Shift change the typed character (⌥T is "†", ⇧\ is "|"), and so do non-Latin layouts:
  // then match the key's place. An ASCII character typed plainly is trusted, so AZERTY's A is "a".
  const remapped = event.altKey || event.shiftKey || !/^[ -~]$/.test(event.key);
  return remapped && physicalKey(event.code ?? "") === want.key;
}

/** The keycaps for `hotkey` on this platform, modifiers in the platform's order: ["⇧", "⌘", "\\"]. */
export function hotkeyLabels(hotkey: string, apple: boolean) {
  const want = parseHotkey(hotkey);
  if (!want) return [];
  const labels = apple ? APPLE_LABELS : OTHER_LABELS;
  const parts: string[] = [];
  if (want.ctrl || (want.mod && !apple)) parts.push(labels.ctrl);
  if (want.alt) parts.push(labels.alt);
  if (want.shift) parts.push(labels.shift);
  if (want.meta || (want.mod && apple)) parts.push(labels.meta);
  const { key } = want;
  parts.push(labels[key] ?? key[0].toUpperCase() + key.slice(1));
  return parts;
}
