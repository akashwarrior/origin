/**
 * Command output as the model should read it: colour codes and progress-bar redraws removed, and
 * long output cut to its start and end (where commands print what they are doing, and how they
 * failed), with the whole output kept in a log on the machine.
 */

/** Colour and cursor control sequences (CSI and OSC). */
const ANSI =
  /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;

export function cleanOutput(output: string) {
  return (
    output
      .replace(ANSI, '')
      // A carriage return without a newline redraws the line (progress bars): keep the last drawing.
      .split('\n')
      .map(line => {
        const text = line.endsWith('\r') ? line.slice(0, -1) : line;
        return text.slice(text.lastIndexOf('\r') + 1);
      })
      .join('\n')
  );
}

/** The first `head` and last `tail` characters, cut at line breaks, with a note of what is left out. */
export function headTail(
  output: string,
  head: number,
  tail: number,
  note: string,
) {
  if (output.length <= head + tail) {
    return output;
  }
  const start = output.lastIndexOf('\n', head);
  const end = output.indexOf('\n', output.length - tail);
  const first = output.slice(0, start > head / 2 ? start : head);
  const last = output.slice(
    end >= 0 && end < output.length - tail / 2 ? end + 1 : output.length - tail,
  );
  const omitted = output.length - first.length - last.length;
  const lines = output
    .slice(first.length, output.length - last.length)
    .split('\n').length;
  return `${first}\n…[${omitted} characters (${lines} lines) omitted. ${note}]…\n${last}`;
}
