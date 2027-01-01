import { CONTEXT_BUDGET } from '@/ai/context/budget';
import type { AgentEnvironment, MemoryNote } from '@/ai/environment';
import agentPrompt from '@/ai/prompts/agent';

/**
 * Inputs to each model call beyond the conversation
 * - instructions: the system prompt, the user's memory and the repositories' guidance files. They
 *   rarely change, and they come before the whole history, so a change there would throw away the
 *   cached history; anything that changes often goes in the turn context instead.
 * - turn context: today's date and the session's current state, as a message just before the user's
 *   latest message. When it changes, only the newest turn misses the cache.
 */

/** The files a repository uses to instruct coding agents, in order of preference; the first found is used. */
const GUIDANCE_FILES = ['AGENTS.md', 'CLAUDE.md'];
const SEPARATOR = '\u001e';

interface Repository {
  path: string;
  fullName: string | null;
}
interface GuidanceFile {
  path: string;
  content: string;
  truncated: boolean;
}

/** "owner/name" from a GitHub remote URL. */
export function repositoryName(remote: string) {
  const match =
    /^(?:(?:https:\/\/|ssh:\/\/git@)github\.com\/|git@github\.com:)([\w-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(
      remote.trim(),
    );
  return match ? `${match[1]}/${match[2]}` : null;
}

/** The repositories on the machine, and the guidance file of each. */
export async function readRepositories(
  env: Pick<AgentEnvironment, 'workspace' | 'inspect'>,
  signal?: AbortSignal,
) {
  const files = GUIDANCE_FILES.map(name => JSON.stringify(name)).join(' ');
  const script = `find "$WORKSPACE" -maxdepth 3 -name .git -prune -printf '%h\\n' 2>/dev/null | sort | while IFS= read -r d; do
  printf '${SEPARATOR}repo\\t%s\\t%s\\n' "$d" "$(git -C "$d" remote get-url origin 2>/dev/null)"
  for f in ${files}; do if [ -f "$d/$f" ]; then printf '${SEPARATOR}file\\t%s\\n' "$d/$f"; head -c ${CONTEXT_BUDGET.guidanceFileBytes + 1} "$d/$f" | base64 -w0; break; fi; done
done`;
  const { stdout } = await env.inspect(script, {
    signal,
    env: { WORKSPACE: env.workspace },
  });
  const repositories: Repository[] = [];
  const guidance: GuidanceFile[] = [];
  for (const record of stdout.split(SEPARATOR).slice(1)) {
    const newline = record.indexOf('\n');
    const [kind, path, remote = ''] = record.slice(0, newline).split('\t');
    if (kind === 'repo') {
      repositories.push({ path, fullName: repositoryName(remote) });
    }
    if (kind === 'file') {
      // Transfer bytes intact, including the extra byte used to detect a clipped file.
      const bytes = Buffer.from(record.slice(newline + 1), 'base64');
      const truncated = bytes.length > CONTEXT_BUDGET.guidanceFileBytes;
      const content = new TextDecoder().decode(
        bytes.subarray(0, CONTEXT_BUDGET.guidanceFileBytes),
        {
          stream: truncated,
        },
      );
      guidance.push({ path, content: content.trim(), truncated });
    }
  }
  return { repositories, guidance };
}

function memorySection(notes: MemoryNote[]) {
  const lines: string[] = [];
  let used = 0;
  for (const note of notes) {
    const line = `- [${note.id}] (${note.repository ?? 'about the user'}) ${note.content.replace(/\s+/g, ' ').trim()}`;
    used += line.length;
    if (used > CONTEXT_BUDGET.memoryCharacters) {
      break;
    }
    lines.push(line);
  }
  if (!lines.length) {
    return null;
  }
  return `# Memory

Notes from earlier sessions, newest first. Follow the user's preferences in them. Facts about code may be out of date: check the ones you rely on.

${lines.join('\n')}`;
}

function guidanceSection(files: GuidanceFile[]) {
  const parts: string[] = [];
  let used = 0;
  for (const file of files) {
    if (!file.content && !file.truncated) {
      continue;
    }
    const room = CONTEXT_BUDGET.guidanceCharacters - used;
    const prefix = file.content.slice(0, room);
    const content = prefix.isWellFormed() ? prefix : prefix.slice(0, -1);
    const notice =
      file.truncated || file.content.length > room
        ? '\n…[truncated; read the file for the rest]'
        : '';
    used += content.length;
    parts.push(`## ${file.path}\n\n${content}${notice}`);
    if (room <= 0) {
      break;
    }
  }
  if (!parts.length) {
    return null;
  }
  return `# Repository guidance

Instructions the repositories on the machine give to coding agents. Follow them for work in that repository unless the user says otherwise. An AGENTS.md or CLAUDE.md deeper in a repository applies to its own directory and wins over these; read it before working there, and read the one of any repository cloned later in the turn.

${parts.join('\n\n')}`;
}

/** User memory is available even when the machine cannot provide repository names or guidance. */
export async function agentInstructions(
  env: Pick<AgentEnvironment, 'workspace' | 'inspect' | 'memory'>,
  signal?: AbortSignal,
  /**
   * The role's own prompt; the agent's system prompt by default, a subagent's for a subagent. The
   * same text for every session and every day, so its cached prefix is shared (see turnContext).
   */
  base: string = agentPrompt.trim(),
) {
  const { repositories, guidance } = await readRepositories(env, signal).catch(
    () => ({
      repositories: [] as Repository[],
      guidance: [] as GuidanceFile[],
    }),
  );
  const names = repositories.flatMap(repository => repository.fullName ?? []);
  const notes = env.memory ? await env.memory.list(names).catch(() => []) : [];
  return [base, memorySection(notes), guidanceSection(guidance)]
    .filter(Boolean)
    .join('\n\n');
}

/** `session` is what the host knows about the session now (machine, accounts, repositories, pull requests). */
export function turnContext(session: string, now = new Date()) {
  return `<turn-context>\nToday is ${now.toISOString().slice(0, 10)}.\n\n${session.trim()}\n</turn-context>`;
}

const MEMORY_HEADING = '\n\n# Memory\n';
const GUIDANCE_HEADING = '\n\n# Repository guidance\n';

/** `agentInstructions` split back into its parts, for showing what fills the context. */
export function instructionSections(instructions: string) {
  const guidanceAt = instructions.indexOf(GUIDANCE_HEADING);
  const beforeGuidance =
    guidanceAt === -1 ? instructions : instructions.slice(0, guidanceAt);
  const memoryAt = beforeGuidance.indexOf(MEMORY_HEADING);
  return {
    system:
      memoryAt === -1 ? beforeGuidance : beforeGuidance.slice(0, memoryAt),
    memory: memoryAt === -1 ? '' : beforeGuidance.slice(memoryAt),
    guidance: guidanceAt === -1 ? '' : instructions.slice(guidanceAt),
  };
}
