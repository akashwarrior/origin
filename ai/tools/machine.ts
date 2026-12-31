import { tool } from '@/ai/tools/tool';
import { z } from 'zod';

import { imageMediaType, isSupportedChatAttachmentType } from '@/lib/assets';
import { BACKGROUND_NAME, type AgentEnvironment } from '@/ai/environment';
import { applyEdits } from '@/ai/tools/edit-match';
import { cleanOutput, headTail } from '@/ai/tools/output';
import { toolFailure } from '@/ai/tools/failure';

const pathSchema = z
  .string()
  .min(1)
  .max(1_000)
  .describe(
    'Absolute path on the machine (preferred), or a path relative to the workspace.',
  );

/** Where a command's whole output is kept, so a long log can be read again in parts. */
const OUTPUT_DIR = '/tmp/agent/output';
/** What a command's result shows of its output: the start and the (usually more telling) end. */
const OUTPUT_HEAD = 4_000;
const OUTPUT_TAIL = 12_000;
/** Lines longer than this (minified code, data) are cut in readFile. */
const MAX_LINE = 2_000;
/** readFile returns at most this much text at once (pi's limit); the rest is read with offset. */
const MAX_READ_CHARACTERS = 50_000;
const MAX_IMAGE_BYTES = 5_000_000;

/** The tools that read and change files by path (the shell can too, but its paths are unknown). */
export const FILE_READ_TOOLS = new Set(['readFile']);
export const FILE_CHANGE_TOOLS = new Set(['editFile', 'writeFile']);

/** Hands an image to the model, which only sees images in user messages (ai/agent.ts). */
export type AttachImage = (image: {
  path: string;
  mediaType: string;
  base64: string;
  assetId?: string;
}) => void;

/** searchCode returns at most this many lines (matches plus context). */
const SEARCH_LINES = 200;

export const stopProcess = (env: AgentEnvironment) =>
  tool({
    description:
      'Stop a named background process and its children. Leave existing servers running unless the user asks to stop them or a restart is necessary.',
    inputSchema: z.strictObject({ name: z.string().regex(BACKGROUND_NAME) }),
    execute: async ({ name }) => {
      try {
        await env.stopBackground(name);
        return { status: 'stopped' as const };
      } catch (error) {
        return toolFailure(
          'STOP_FAILED',
          error,
          'Check the background process name.',
        );
      }
    },
  });

export const shell = (env: AgentEnvironment, signal: AbortSignal) =>
  tool({
    description:
      'Run a bash command on your machine. Each call is a fresh login shell: `cd` does not persist, so pass `cwd`. ' +
      "For dev servers, watchers and other persistent commands, always set background to {name: 'dev'} or another short name. " +
      'Commands run without a terminal or interactive input. Background processes log to a file. Do not use nohup or &. ' +
      'Read and change files with readFile, editFile and writeFile, not cat, sed or heredocs.',
    inputSchema: z.strictObject({
      command: z
        .string()
        .min(1)
        .max(20_000)
        .describe(
          'The bash script to run. Pipes, &&, redirects and heredocs work.',
        ),
      cwd: z
        .string()
        .max(1_000)
        .optional()
        .describe('Working directory (absolute). Defaults to the workspace.'),
      timeoutSeconds: z
        .number()
        .int()
        .min(1)
        .max(env.shellTimeoutSeconds ?? 1_800)
        .default(Math.min(180, env.shellTimeoutSeconds ?? 180))
        .describe('Kill the command after this many seconds.'),
      background: z
        .strictObject({
          name: z
            .string()
            .regex(BACKGROUND_NAME)
            .describe(
              "Short name, e.g. 'dev-server'. Reusing a name restarts that process.",
            ),
        })
        .optional()
        .describe(
          'Run a named process in the background. Check its log or port for readiness.',
        ),
    }),
    execute: async (
      { command, cwd, timeoutSeconds, background },
      { toolCallId },
    ) => {
      try {
        if (background) {
          const started = await env.startBackground(background.name, command, {
            cwd,
          });
          return {
            status: 'started' as const,
            logFile: started.logFile,
            output: headTail(
              cleanOutput(started.output),
              1_000,
              3_000,
              `Read the log for the rest`,
            ),
            hint: `Check readiness with tail -n 100 ${started.logFile}. Use stopProcess with name "${background.name}" to stop it.`,
          };
        }
        const logFile = `${OUTPUT_DIR}/${toolCallId.replace(/[^\w-]/g, '_')}.log`;
        const result = await env.run(command, {
          logFile,
          cwd,
          timeoutMs: timeoutSeconds * 1_000,
          signal,
        });
        const output = cleanOutput(result.output);
        return {
          status:
            result.exitCode === 0 ? ('success' as const) : ('error' as const),
          exitCode: result.exitCode,
          timedOut: result.timedOut,
          output: headTail(
            output,
            OUTPUT_HEAD,
            OUTPUT_TAIL,
            `The whole output is in ${logFile}; read parts of it with readFile, or search it with searchCode`,
          ),
        };
      } catch (error) {
        return toolFailure(
          'SHELL_FAILED',
          error,
          'Check the machine state; if it keeps failing, tell the user what is blocked.',
        );
      }
    },
  });

export const readFile = (
  env: AgentEnvironment,
  signal: AbortSignal,
  attachImage?: AttachImage,
) =>
  tool({
    description:
      `Read a file from the machine, with line numbers: up to \`limit\` lines or ${MAX_READ_CHARACTERS / 1000} KB; continue with offset for more. ` +
      'Images (png, jpg, gif, webp) are shown to you and return a shareable `imageUrl` to embed as `![alt](imageUrl)`. Read a file before you edit it.',
    inputSchema: z.strictObject({
      path: pathSchema,
      offset: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe('First line to return (1-based).'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(3_000)
        .default(2_000)
        .describe('Maximum lines to return.'),
    }),
    execute: async ({ path, offset = 1, limit }) => {
      try {
        const mediaType = imageMediaType(path);
        if (
          mediaType &&
          attachImage &&
          isSupportedChatAttachmentType(mediaType)
        ) {
          const bytes = await env.readFileBytes(path, MAX_IMAGE_BYTES, signal);
          if (!bytes.length) {
            return toolFailure(
              'READ_FAILED',
              'Image is empty',
              'Check the image path.',
            );
          }
          const filename = path.split('/').pop() || 'image';
          const saved = env.assets?.save
            ? await env.assets
                .save({ filename, mediaType, bytes })
                .catch(() => undefined)
            : undefined;
          attachImage({
            path,
            mediaType,
            base64: bytes.toString('base64'),
            assetId: saved?.id,
          });
          if (env.assets?.save && !saved) {
            return {
              path,
              attached: true,
              ...toolFailure(
                'IMAGE_SAVE_FAILED',
                'Image read, but storage failed. No shareable link is available.',
                'Retry reading the image once. If saving still fails, tell the user.',
              ),
            };
          }
          return {
            status: 'success' as const,
            path,
            ...(saved ? { imageUrl: saved.url } : {}),
            note: saved
              ? 'The image is attached to the next message. Embed `imageUrl` as `![alt](imageUrl)` to show it to the user.'
              : 'The image is attached to the next message.',
          };
        }
        const file = await env.readFile(path, signal);
        if (file.content.includes('\u0000')) {
          return toolFailure(
            'BINARY_FILE',
            `${file.path} is a binary file`,
            'Inspect it with the shell (file, xxd, or a tool for its format).',
          );
        }
        const lines = file.content.split('\n');
        const width = String(Math.min(lines.length, offset + limit)).length;
        const shown: string[] = [];
        let characters = 0;
        for (
          let index = offset - 1;
          index < lines.length && shown.length < limit;
          index++
        ) {
          const line =
            lines[index].length <= MAX_LINE
              ? lines[index]
              : `${lines[index].slice(0, MAX_LINE)}…[line cut: ${lines[index].length} characters]`;
          characters += line.length + width + 2;
          if (characters > MAX_READ_CHARACTERS && shown.length) {
            break;
          }
          shown.push(`${String(index + 1).padStart(width)}\t${line}`);
        }
        const next = offset + shown.length;
        return {
          path: file.path,
          totalLines: lines.length,
          content: shown.join('\n'),
          ...(next <= lines.length
            ? {
                more: `Lines ${next}-${lines.length} not shown; read again with offset ${next}.`,
              }
            : {}),
        };
      } catch (error) {
        // A directory is a common mistake; listing it saves the step that would follow.
        const listing = await env
          .inspect(
            `[ -d "$READ_PATH" ] && { echo "<directory>"; ls -1Ap -- "$READ_PATH" | head -n 500; }`,
            {
              signal,
              cwd: env.workspace,
              env: { READ_PATH: path },
            },
          )
          .catch(() => null);
        if (
          listing?.exitCode === 0 &&
          listing.stdout.startsWith('<directory>')
        ) {
          const entries = listing.stdout.slice('<directory>'.length).trim();
          return {
            path,
            directory: true,
            entries: entries || '(empty)',
            note: 'This is a directory; read one of its files.',
          };
        }
        return toolFailure(
          'READ_FAILED',
          error,
          'Check the path with findFiles or the shell.',
        );
      }
    },
  });

export const writeFile = (env: AgentEnvironment, signal: AbortSignal) =>
  tool({
    description:
      "Create a file or replace a file's whole content. Prefer editFile for changes to an existing file.",
    inputSchema: z.strictObject({
      path: pathSchema,
      content: z.string().max(1_000_000),
    }),
    execute: async ({ path, content }) => {
      try {
        const written = await env.writeFile(path, content, signal);
        return {
          status: 'success' as const,
          path: written.path,
          lines: content.split('\n').length,
        };
      } catch (error) {
        return toolFailure('WRITE_FAILED', error);
      }
    },
  });

const editSchema = z.strictObject({
  oldString: z
    .string()
    .min(1)
    .max(200_000)
    .describe('Text to replace, copied from the file (without line numbers).'),
  newString: z.string().max(200_000),
  replaceAll: z
    .boolean()
    .default(false)
    .describe('Replace every occurrence instead of requiring a unique one.'),
});

export const editFile = (env: AgentEnvironment, signal: AbortSignal) =>
  tool({
    description:
      "Change a file by replacing text. Each edit's `oldString` must match the file (trailing spaces and quote styles are forgiven) and be unique unless `replaceAll` is set. " +
      'Every line of a multi-line `oldString` that is missing from `newString` is deleted. Several edits to one file go in one call, applied in order; if any fails, none is written. ' +
      'A successful edit needs no re-read.',
    inputSchema: z.strictObject({
      path: pathSchema,
      edits: z.array(editSchema).min(1).max(50),
    }),
    execute: async ({ path, edits }) => {
      try {
        const file = await env.readFile(path, signal);
        const result = applyEdits(file.content, edits);
        if (!result.ok) {
          const which =
            edits.length > 1
              ? `Edit ${result.index + 1} of ${edits.length}: `
              : '';
          return toolFailure(
            result.code,
            `${which}${result.message} in ${file.path}. Nothing was written.`,
            result.recovery,
          );
        }
        await env.writeFile(file.path, result.content, signal, file.revision);
        const fuzzy = result.applied.some(edit => edit.fuzzy);
        return {
          status: 'success' as const,
          path: file.path,
          changed: `Replaced ${result.applied.length} block(s) at line ${result.applied.map(edit => edit.line).join(', ')}${fuzzy ? ' (some matched ignoring trailing whitespace or quote style)' : ''}.`,
        };
      } catch (error) {
        return toolFailure('EDIT_FAILED', error);
      }
    },
  });

export const searchCode = (env: AgentEnvironment, signal: AbortSignal) =>
  tool({
    description:
      'Search file contents with ripgrep (regex). Respects .gitignore. Faster and quieter than running rg through the shell.',
    inputSchema: z.strictObject({
      pattern: z
        .string()
        .min(1)
        .max(500)
        .describe('Rust regex, or plain text with `literal`.'),
      literal: z
        .boolean()
        .default(false)
        .describe('Match the pattern as plain text, not a regex.'),
      path: z
        .string()
        .max(1_000)
        .optional()
        .describe(
          'Directory or file to search (absolute). Defaults to the workspace.',
        ),
      glob: z
        .string()
        .max(200)
        .optional()
        .describe("Only files matching this glob, e.g. '*.ts' or 'src/**'."),
      caseInsensitive: z.boolean().default(false),
      filesOnly: z
        .boolean()
        .default(false)
        .describe('List matching file paths only.'),
      context: z
        .number()
        .int()
        .min(0)
        .max(10)
        .default(0)
        .describe('Lines of context to show around each match.'),
    }),
    execute: async ({
      pattern,
      literal,
      path,
      glob,
      caseInsensitive,
      filesOnly,
      context,
    }) => {
      try {
        const args = [
          'rg',
          '--no-heading',
          '--color=never',
          '--max-columns=500',
          '--max-columns-preview',
          ...(literal ? ['-F'] : []),
          filesOnly ? '-l' : '-n',
          ...(caseInsensitive ? ['-i'] : []),
          ...(context && !filesOnly ? [`-C${context}`] : []),
          ...(glob ? ['-g', '"$SEARCH_GLOB"'] : []),
          '-e',
          '"$SEARCH_PATTERN"',
          '--',
          path ? '"$SEARCH_TARGET"' : '.',
          `| head -n ${SEARCH_LINES}`,
        ].join(' ');
        const result = await env.inspect(args, {
          signal,
          env: {
            SEARCH_PATTERN: pattern,
            ...(glob && { SEARCH_GLOB: glob }),
            ...(path && { SEARCH_TARGET: path }),
          },
        });
        const lines = result.stdout.split('\n').filter(Boolean);
        // The pipe through head hides rg's exit code: a bad regex or path shows only on stderr.
        if (!lines.length && result.stderr.trim()) {
          return toolFailure(
            'SEARCH_FAILED',
            result.stderr.trim().slice(0, 1_000),
            literal
              ? undefined
              : 'Check the regex, or set literal for plain text.',
          );
        }
        return {
          results: lines.join('\n') || 'No matches.',
          ...(lines.length >= SEARCH_LINES && {
            more: `Showing the first ${SEARCH_LINES} lines; narrow the pattern, path or glob.`,
          }),
        };
      } catch (error) {
        return toolFailure('SEARCH_FAILED', error);
      }
    },
  });

export const findFiles = (env: AgentEnvironment, signal: AbortSignal) =>
  tool({
    description:
      "Find files by name with a glob, e.g. '**/*.test.ts' or '**/docker-compose*'. Respects .gitignore. Returns paths, newest first.",
    inputSchema: z.strictObject({
      pattern: z
        .string()
        .min(1)
        .max(300)
        .describe('Glob matched against paths relative to `path`.'),
      path: z
        .string()
        .max(1_000)
        .optional()
        .describe('Directory to search (absolute). Defaults to the workspace.'),
    }),
    execute: async ({ pattern, path }) => {
      try {
        const result = await env.inspect(
          `set -o pipefail; rg --files --sortr=modified -g "$FIND_GLOB" -- ${path ? '"$FIND_TARGET"' : '.'} | head -n 500`,
          {
            signal,
            env: { FIND_GLOB: pattern, ...(path && { FIND_TARGET: path }) },
          },
        );
        const files = result.stdout.split('\n').filter(Boolean);
        // rg exits 1 for no matches. A full page can also close the pipe early (SIGPIPE).
        const truncated = files.length >= 500;
        const diagnostic = result.stderr.trim();
        if (
          !(truncated && result.exitCode === 141) &&
          (result.exitCode > 1 || diagnostic)
        ) {
          return toolFailure(
            'FIND_FAILED',
            diagnostic.slice(0, 1_000) ||
              `rg exited with status ${result.exitCode}`,
          );
        }
        return {
          count: files.length,
          truncated,
          files: files.join('\n') || 'No files match.',
        };
      } catch (error) {
        return toolFailure('FIND_FAILED', error);
      }
    },
  });

/** HTML to readable text with Python's standard library, run on the machine. */
const HTML_TO_TEXT = String.raw`import sys, html.parser, re
class P(html.parser.HTMLParser):
    skip = {"script", "style", "noscript", "svg", "head", "nav", "footer"}
    block = {"p", "div", "section", "article", "li", "tr", "br", "pre", "table", "ul", "ol", "blockquote", "h1", "h2", "h3", "h4", "h5", "h6"}
    def __init__(self):
        super().__init__(); self.out = []; self.depth = 0; self.pre = 0
    def handle_starttag(self, tag, attrs):
        if tag in self.skip: self.depth += 1
        if tag == "pre": self.pre += 1
        if tag in self.block: self.out.append("\n")
        if tag in ("h1", "h2", "h3"): self.out.append("#" * int(tag[1]) + " ")
        if tag == "li": self.out.append("- ")
    def handle_endtag(self, tag):
        if tag in self.skip and self.depth: self.depth -= 1
        if tag == "pre" and self.pre: self.pre -= 1
        if tag in self.block: self.out.append("\n")
    def handle_data(self, data):
        if not self.depth: self.out.append(data if self.pre else re.sub(r"\s+", " ", data))
p = P(); p.feed(sys.stdin.read())
print(re.sub(r"\n\s*\n\s*\n+", "\n\n", "".join(p.out)).strip())`;

export const fetchUrl = (env: AgentEnvironment, signal: AbortSignal) =>
  tool({
    description:
      'Fetch a URL over HTTP(S) and return it as text; HTML is converted to readable text.',
    inputSchema: z.strictObject({
      url: z
        .string()
        .url()
        .max(2_000)
        .refine(url => /^https?:\/\//i.test(url), 'Only http and https URLs.'),
    }),
    execute: async ({ url }, { toolCallId }) => {
      const file = `${OUTPUT_DIR}/fetch-${toolCallId.replace(/[^\w-]/g, '_')}`;
      try {
        const result = await env.inspect(
          `mkdir -p ${OUTPUT_DIR}; meta=$(curl -sSL --max-time 30 --max-filesize 10000000 -A "Mozilla/5.0 (compatible; coding-agent)" -o ${file}.raw -w '%{http_code} %{content_type}' "$FETCH_URL") || { echo "$meta"; exit 1; }
echo "$meta"; case "$meta" in *html*) python3 -c "$HTML_TO_TEXT" < ${file}.raw > ${file}.txt ;; *) cp ${file}.raw ${file}.txt ;; esac; cat ${file}.txt`,
          { signal, env: { FETCH_URL: url, HTML_TO_TEXT } },
        );
        const newline = result.stdout.indexOf('\n');
        const [status = '', contentType = ''] = result.stdout
          .slice(0, newline < 0 ? undefined : newline)
          .split(' ');
        if (result.exitCode !== 0) {
          return toolFailure(
            'FETCH_FAILED',
            result.stderr.trim() || `Could not fetch ${url}`,
            'Check the URL, or try webSearch.',
          );
        }
        const text = newline < 0 ? '' : result.stdout.slice(newline + 1);
        return {
          status:
            Number(status) >= 400 ? ('error' as const) : ('success' as const),
          httpStatus: Number(status),
          contentType,
          text:
            headTail(
              text,
              OUTPUT_HEAD,
              OUTPUT_TAIL,
              `The whole page is in ${file}.txt; read parts of it with readFile`,
            ) || '(empty)',
        };
      } catch (error) {
        return toolFailure('FETCH_FAILED', error);
      }
    },
  });
