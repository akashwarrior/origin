function messageOf(error: unknown) {
  if (typeof error === 'string') {
    return error;
  }
  if (
    error &&
    typeof error === 'object' &&
    'message' in error &&
    typeof error.message === 'string'
  ) {
    return error.message;
  }
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}

/** A failed tool call as the model reads it: a code, what went wrong, and how to recover. */
export function toolFailure(code: string, error: unknown, recovery?: string) {
  return {
    status: 'error' as const,
    error: {
      code,
      message:
        messageOf(error).trim() || 'The tool failed without an error message.',
      ...(recovery && { recovery }),
    },
  };
}
