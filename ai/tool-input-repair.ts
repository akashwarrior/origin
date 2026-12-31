/**
 * Repairs for tool input a model got almost right. A whole page of source is
 * not worth rejecting over a field sent as a JSON string or one extra key.
 */

/**
 * JSON with raw line breaks or tabs inside its strings, as a model writes when the value is code:
 * escaped, so it parses.
 */
function escapeControlCharacters(value: string) {
  let out = '';
  let inString = false;
  for (let i = 0; i < value.length; i++) {
    const char = value[i];
    if (inString && char === '\\') {
      out += char + (value[i + 1] ?? '');
      i++;
      continue;
    }
    if (char === '"') {
      inString = !inString;
    }
    out +=
      inString && char === '\n'
        ? '\\n'
        : inString && char === '\r'
          ? '\\r'
          : inString && char === '\t'
            ? '\\t'
            : char;
  }
  return out;
}

/** Parses a stringified object or array, ignoring stray characters a model left after its closing bracket. */
function parseNested(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    try {
      return JSON.parse(escapeControlCharacters(value));
    } catch {
      // Fall through to trimming trailing characters.
    }
    const closer = value.trimStart().startsWith('[') ? ']' : '}';
    for (
      let end = value.lastIndexOf(closer);
      end > 0;
      end = value.lastIndexOf(closer, end - 1)
    ) {
      try {
        return JSON.parse(value.slice(0, end + 1));
      } catch {
        // Not the end of the value; try the previous closing bracket.
      }
      if (value.length - end > 40) {
        break;
      }
    }
    return undefined;
  }
}

function parseObject(
  input: string,
): { parsed: Record<string, unknown>; escaped: boolean } | null {
  try {
    const value = JSON.parse(input) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value)
      ? { parsed: value as Record<string, unknown>, escaped: false }
      : null;
  } catch {
    try {
      const value = JSON.parse(escapeControlCharacters(input)) as unknown;
      return value && typeof value === 'object' && !Array.isArray(value)
        ? { parsed: value as Record<string, unknown>, escaped: true }
        : null;
    } catch {
      return null;
    }
  }
}

/**
 * The tool input with stringified fields unwrapped and keys the tool does not
 * take removed, or null when neither applies. `properties` are the top-level
 * properties of the tool's input schema.
 */
type PropertySchema = { minimum?: number; maximum?: number; type?: unknown };

export function repairToolInput(
  input: string,
  properties: Record<string, PropertySchema> | null,
) {
  const result = parseObject(input);
  if (!result) {
    return null;
  }
  const { parsed } = result;
  let changed = result.escaped;

  for (const [key, value] of Object.entries(parsed)) {
    const type = properties?.[key]?.type;
    if (type !== 'array' && type !== 'object') {
      continue;
    }
    if (typeof value !== 'string' || !/^\s*[{[]/.test(value)) {
      continue;
    }
    const unwrapped = parseNested(value);
    if (!unwrapped || typeof unwrapped !== 'object') {
      continue;
    }
    parsed[key] = unwrapped;
    changed = true;
  }

  if (properties) {
    // One edit sent the common way (oldString/newString at the top level) to a tool that takes a list.
    if (
      Object.hasOwn(properties, 'edits') &&
      !('edits' in parsed) &&
      typeof parsed.oldString === 'string'
    ) {
      if (typeof parsed.newString !== 'string') {
        return null;
      }
      parsed.edits = [
        {
          oldString: parsed.oldString,
          newString: parsed.newString,
          replaceAll: parsed.replaceAll ?? false,
        },
      ];
      delete parsed.oldString;
      delete parsed.newString;
      delete parsed.replaceAll;
      changed = true;
    }
    // A number just past its limit (15 lines of context where 10 is the most): use the limit.
    for (const [key, schema] of Object.entries(properties)) {
      const value = parsed[key];
      if (typeof value !== 'number') {
        continue;
      }
      if (typeof schema.maximum === 'number' && value > schema.maximum) {
        parsed[key] = schema.maximum;
        changed = true;
      } else if (typeof schema.minimum === 'number' && value < schema.minimum) {
        parsed[key] = schema.minimum;
        changed = true;
      }
    }
    for (const key of Object.keys(parsed)) {
      if (!Object.hasOwn(properties, key)) {
        delete parsed[key];
        changed = true;
      }
    }
  }

  return changed ? parsed : null;
}
