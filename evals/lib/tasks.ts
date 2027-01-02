import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const taskSchema = z.strictObject({
  title: z.string().trim().min(1),
  category: z.enum([
    'Existing codebase',
    'Regression prevention',
    'Ambiguous request',
    'Multi-turn',
    'Context management',
    'Tool failure',
    'Browser interaction',
    'Scope control',
    'Workspace recovery',
    'Git workflow',
  ]),
  scope: z.array(z.string().min(1)),
  checks: z.number().int().positive(),
  turns: z.array(z.string().trim().min(1)).min(1),
});

export type Task = z.infer<typeof taskSchema> & { id: string; dir: string };

const TASKS = path.join(import.meta.dirname, '..', 'tasks');

export function loadTasks(names?: string[]): Task[] {
  const ids = readdirSync(TASKS, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort();
  if (!ids.length) {
    throw new Error('No eval tasks found.');
  }
  return (names ?? ids).map(id => {
    if (!ids.includes(id)) {
      throw new Error(`Unknown task ${id}. Available tasks: ${ids.join(', ')}`);
    }
    const dir = path.join(TASKS, id);
    for (const file of [
      'task.json',
      'setup.sh',
      'reference.sh',
      'grade/grade.sh',
    ]) {
      if (!existsSync(path.join(dir, file))) {
        throw new Error(`Missing ${id}/${file}`);
      }
    }
    const meta = taskSchema.parse(
      JSON.parse(readFileSync(path.join(dir, 'task.json'), 'utf8')),
    );
    return { id, dir, ...meta };
  });
}

/** A partial or repeated set of checks would give a misleading score. */
export function parseChecks(output: string, expected: number) {
  const checks: Record<string, boolean> = {};
  for (const line of output.split('\n')) {
    const match = /^(ok|not ok) ([a-z0-9_-]+)$/.exec(line.trim());
    if (!match) {
      continue;
    }
    const [, status, name] = match;
    if (Object.hasOwn(checks, name)) {
      throw new Error(`Duplicate check: ${name}`);
    }
    checks[name] = status === 'ok';
  }
  const count = Object.keys(checks).length;
  if (count !== expected) {
    throw new Error(
      `Grader returned ${count} of ${expected} checks.\n${output.slice(-500)}`,
    );
  }
  return checks;
}

export function asksForRetention(reply = '') {
  return /\b(?:retention|period|days|30|365|proposals?|which (?:one|option))\b[^.!?]*\?/i.test(
    reply,
  );
}
