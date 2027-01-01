import { z } from 'zod';

export const workspacePath = z
  .string()
  .max(4096)
  .refine(
    path =>
      !path.includes('\0') &&
      path
        .split('/')
        .every(part => part !== '' && part !== '.' && part !== '..'),
  );
