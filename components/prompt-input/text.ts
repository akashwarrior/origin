export function insertText(element: HTMLTextAreaElement, text: string) {
  const { selectionStart: start, selectionEnd: end } = element;
  element.focus();
  element.setSelectionRange(start, end);
  // setRangeText alone bypasses native undo for pastes and dictation.
  const previous = element.value;
  try {
    document.execCommand('insertText', false, text);
  } catch {
    // Some browsers reject the editing command outside a user gesture.
  }
  if (element.value !== previous || element.selectionStart !== start) {
    return;
  }
  element.setRangeText(text.replace(/\r\n?/g, '\n'), start, end, 'end');
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

/** Some IMEs emit the final keydown after compositionend, with only code 229. */
export function isComposing(event: KeyboardEvent) {
  return event.isComposing || event.keyCode === 229;
}

const SIZE_UNITS = ['KB', 'MB', 'GB'];

export function formatBytes(bytes: number) {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < SIZE_UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${SIZE_UNITS[unit]}`;
}
