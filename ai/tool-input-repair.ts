import { isRecord } from '@/ai/context/estimate';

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

type PropertySchema =
  boolean | { minimum?: number; maximum?: number; type?: unknown };

/** Only repair a failed parse. The caller validates the result against the tool schema again. */
export function repairToolInput(
  input: unknown,
  properties: Record<string, PropertySchema> | null,
) {
  let changed = false;
  if (typeof input === 'string') {
    const escaped = escapeControlCharacters(input);
    changed = escaped !== input;
    try {
      input = JSON.parse(escaped);
    } catch {
      return null;
    }
  }
  if (!isRecord(input)) {
    return null;
  }
  const parsed = { ...input };
  if (!properties) {
    return changed ? parsed : null;
  }

  // A single edit may have arrived as top-level fields. Never infer a deletion.
  if (
    Object.hasOwn(properties, 'edits') &&
    !('edits' in parsed) &&
    typeof parsed.oldString === 'string'
  ) {
    if (typeof parsed.newString !== 'string') {
      return null;
    }
    const { oldString, newString, replaceAll = false } = parsed;
    parsed.edits = [{ oldString, newString, replaceAll }];
    changed = true;
  }
  for (const [key, value] of Object.entries(parsed)) {
    if (!Object.hasOwn(properties, key)) {
      delete parsed[key];
      changed = true;
      continue;
    }
    const schema = properties[key];
    if (typeof schema === 'boolean') {
      continue;
    }
    const { type, minimum, maximum } = schema;
    if (typeof value === 'number') {
      if (maximum !== undefined && value > maximum) {
        parsed[key] = maximum;
        changed = true;
      } else if (minimum !== undefined && value < minimum) {
        parsed[key] = minimum;
        changed = true;
      }
    } else if (
      (type === 'array' || type === 'object') &&
      typeof value === 'string' &&
      /^\s*[{[]/.test(value)
    ) {
      const unwrapped = parseNested(value);
      if (unwrapped && typeof unwrapped === 'object') {
        parsed[key] = unwrapped;
        changed = true;
      }
    }
  }
  return changed ? parsed : null;
}
