import { describe, expect, it } from 'vitest';

import { fakeEnv } from '@/ai/test/fakes';
import {
  editFile,
  findFiles,
  readFile,
  searchCode,
  shell,
  writeFile,
} from '@/ai/tools/machine';
import { cleanOutput, headTail } from '@/ai/tools/output';

const options = { toolCallId: 'call_1' };
const signal = new AbortController().signal;

describe('command output', () => {
  it('removes colour codes and progress redraws', () => {
    expect(
      cleanOutput('\u001b[32m✓ ok\u001b[0m\n 10%\r 50%\r100%\ndone\r\n'),
    ).toBe('✓ ok\n100%\ndone\n');
  });

  it('keeps the start and the end of long output', () => {
    const lines = Array.from({ length: 5_000 }, (_, i) => `line ${i}`).join(
      '\n',
    );
    const cut = headTail(lines, 1_000, 2_000, 'See the log');
    expect(cut.length).toBeLessThan(3_200);
    expect(cut.startsWith('line 0\n')).toBe(true);
    expect(cut.endsWith('line 4999')).toBe(true);
    expect(cut).toMatch(
      /…\[\d+ characters \(\d+ lines\) omitted\. See the log\]…/,
    );
  });
});

describe('shell', () => {
  it('logs the whole output on the machine and shows its start and end', async () => {
    const env = fakeEnv();
    let logFile: string | undefined;
    env.run = async (_, options) => {
      logFile = options.logFile;
      return {
        exitCode: 1,
        output: `${'x\n'.repeat(20_000)}Error: boom`,
        timedOut: false,
      };
    };
    const result = await shell(env, signal).execute!(
      { command: 'npm test', timeoutSeconds: 60 },
      options,
    );
    if (!('output' in result)) {
      throw new Error(result.error.message);
    }
    expect(logFile).toBe('/tmp/agent/output/call_1.log');
    expect(result.status).toBe('error');
    expect(result.output.endsWith('Error: boom')).toBe(true);
    expect(result.output).toContain('/tmp/agent/output/call_1.log');
    expect(result.output.length).toBeLessThan(17_000);
  });

  it('distinguishes a timeout from a command that exits with code 124', async () => {
    const env = fakeEnv();
    env.run = async command => ({
      output: '',
      exitCode: 124,
      timedOut: command === 'sleep 10',
    });
    const run = shell(env, signal).execute!;
    const timeout = await run(
      { command: 'sleep 10', timeoutSeconds: 1 },
      options,
    );
    const exited = await run(
      { command: 'exit 124', timeoutSeconds: 1 },
      options,
    );
    expect(timeout).toMatchObject({ exitCode: 124, timedOut: true });
    expect(exited).toEqual({ exitCode: 124, status: 'error', output: '' });
  });
});

describe('readFile', () => {
  it('still attaches the image and reports a failed save without exposing storage errors', async () => {
    const env = fakeEnv();
    env.readFileBytes = async () => Buffer.from('iVBORw0KGgo=', 'base64');
    env.assets = {
      describe: async () => [],
      read: async () => new Uint8Array(),
      save: async () => {
        throw new Error('private storage detail');
      },
    };
    const attached: unknown[] = [];
    const result = await readFile(env, signal, image => attached.push(image))
      .execute!({ path: 'shot.png', limit: 10 }, options);
    expect(result).toMatchObject({
      error: { code: 'IMAGE_SAVE_FAILED' },
    });
    expect(JSON.stringify(result)).not.toContain('private storage detail');
    expect(attached).toMatchObject([{ base64: 'iVBORw0KGgo=' }]);
  });

  it('cuts very long lines and refuses binary files', async () => {
    const env = fakeEnv({
      files: {
        '/w/min.js': `a\n${'y'.repeat(10_000)}\nb`,
        '/w/img.png': 'PNG\u0000\u0001',
      },
    });
    const read = readFile(env, signal).execute!;
    const text = (await read({ path: '/w/min.js', limit: 100 }, options)) as {
      content: string;
    };
    expect(text.content).toContain('[line cut: 10000 characters]');
    expect(text.content.length).toBeLessThan(2_200);
    expect(
      await read({ path: '/w/img.png', limit: 100 }, options),
    ).toMatchObject({
      error: { code: 'BINARY_FILE' },
    });
  });
});

describe('file changes', () => {
  it('reports final file lines after a write and repeated replacements without extra reads', async () => {
    const env = fakeEnv();
    const path = '/w/a.ts';
    const written = await writeFile(env, signal).execute!(
      { path, content: 'a\r\nb\r\na' },
      options,
    );
    expect(written).toEqual({ status: 'success', path, lines: 3 });
    const edited = await editFile(env, signal).execute!(
      {
        path,
        edits: [{ oldString: 'a', newString: 'x\ny', replaceAll: true }],
      },
      options,
    );
    expect(edited).toEqual({ status: 'success', path, lines: 5 });
    expect(env.files.get(path)).toBe('x\r\ny\r\nb\r\nx\r\ny');
    expect(env.log).toEqual([`write:${path}`, `read:${path}`, `write:${path}`]);
  });

  it('applies several edits in one call, or none', async () => {
    const env = fakeEnv({
      files: { '/w/a.ts': 'const a = 1;\nconst b = 2;\n' },
    });
    const edit = editFile(env, signal).execute!;
    expect(
      await edit(
        {
          path: '/w/a.ts',
          edits: [
            { oldString: 'a = 1', newString: 'a = 10', replaceAll: false },
            { oldString: 'b = 2', newString: 'b = 20', replaceAll: false },
          ],
        },
        options,
      ),
    ).toMatchObject({
      status: 'success',
      lines: 3,
    });
    expect(env.files.get('/w/a.ts')).toBe('const a = 10;\nconst b = 20;\n');

    const failed = await edit(
      {
        path: '/w/a.ts',
        edits: [
          { oldString: 'a = 10', newString: 'a = 0', replaceAll: false },
          { oldString: 'nope', newString: '', replaceAll: false },
        ],
      },
      options,
    );
    expect(failed).toMatchObject({
      status: 'error',
      error: { code: 'NO_MATCH' },
    });
    expect(JSON.stringify(failed)).toContain('Edit 2 of 2');
    expect(env.files.get('/w/a.ts')).toBe('const a = 10;\nconst b = 20;\n');
  });
});

describe('readFile limits', () => {
  it('stops at 50 KB and says where to continue', async () => {
    const env = fakeEnv({
      files: {
        '/w/big.txt': Array.from(
          { length: 3_000 },
          (_, i) => `${i} ${'z'.repeat(60)}`,
        ).join('\n'),
      },
    });
    const path = '/w/big.txt';
    const read = readFile(env, signal).execute!;
    const first = await read({ path, limit: 2_000 }, options);
    if (!('content' in first) || !first.nextOffset) {
      throw new Error('Expected a partial page');
    }
    expect(first.content.length).toBeLessThanOrEqual(50_000);
    expect(first.nextOffset).toBe(first.content.split('\n').length + 1);
    const next = await read(
      { path, limit: 1, offset: first.nextOffset },
      options,
    );
    expect(next).toMatchObject({
      content: `${first.nextOffset}\t${first.nextOffset - 1} ${'z'.repeat(60)}`,
    });
  });

  it('attaches images instead of returning text and returns a shareable URL when asset storage is available', async () => {
    const saved: Array<{ filename: string; mediaType: string; size: number }> =
      [];
    const env = fakeEnv();
    env.readFileBytes = async path => {
      expect(path).toBe('/w/$(shot).png');
      return Buffer.from('iVBORw0KGgo=', 'base64');
    };
    env.assets = {
      describe: async () => [],
      read: async () => new Uint8Array(),
      save: async ({ filename, mediaType, bytes }) => {
        saved.push({ filename, mediaType, size: bytes.byteLength });
        return { id: 'asset-1', url: '/api/assets/asset-1' };
      },
    };
    const attached: unknown[] = [];
    const result = await readFile(env, signal, image => attached.push(image))
      .execute!({ path: '/w/$(shot).png', limit: 10 }, options);
    expect(result).toMatchObject({
      status: 'success',
      imageUrl: '/api/assets/asset-1',
    });
    expect(attached).toEqual([
      {
        assetId: 'asset-1',
        path: '/w/$(shot).png',
        mediaType: 'image/png',
        base64: 'iVBORw0KGgo=',
      },
    ]);
    expect(saved).toEqual([
      { filename: '$(shot).png', mediaType: 'image/png', size: 8 },
    ]);
  });
});

describe('searchCode', () => {
  it('searches literally when asked, and caps the results', async () => {
    const scripts: Array<{ script: string; env?: Record<string, string> }> = [];
    const env = fakeEnv();
    env.inspect = async (script, opts) => {
      scripts.push({ script, env: opts?.env });
      return { exitCode: 0, stdout: 'a.ts:1:x\n'.repeat(201), stderr: '' };
    };
    const result = await searchCode(env, signal).execute!(
      {
        pattern: 'foo(',
        literal: true,
        caseInsensitive: false,
        filesOnly: false,
        context: 2,
      },
      options,
    );
    expect(scripts[0].script).toContain(' -F ');
    expect(scripts[0].script).toContain('-C2');
    expect(scripts[0].env?.SEARCH_PATTERN).toBe('foo(');
    expect(result).toMatchObject({
      results: 'a.ts:1:x\n'.repeat(200).trimEnd(),
      truncated: true,
    });
  });
});

describe('readFile on a directory', () => {
  it('lists it instead of failing', async () => {
    const env = fakeEnv({
      inspect: script =>
        script.includes('ls -1Ap') ? '<directory>\nsrc/\npackage.json\n' : '',
    });
    const result = await readFile(env, signal).execute!(
      { path: '/workspace/app', limit: 10 },
      options,
    );
    expect(result).toMatchObject({
      entries: 'src/\npackage.json',
    });
  });
});

describe('searchCode errors', () => {
  it('distinguishes a failed search without stderr from an empty search', async () => {
    const env = fakeEnv();
    const search = searchCode(env, signal).execute!;
    const input = {
      pattern: 'test',
      literal: true,
      caseInsensitive: false,
      filesOnly: false,
      context: 0,
    };
    env.inspect = async () => ({ exitCode: 2, stdout: '', stderr: '' });
    expect(await search(input, options)).toMatchObject({
      error: { code: 'SEARCH_FAILED' },
    });
    env.inspect = async () => ({ exitCode: 1, stdout: '', stderr: '' });
    expect(await search(input, options)).toMatchObject({
      results: 'No matches.',
    });
  });

  it("reports rg's error instead of no matches", async () => {
    const env = fakeEnv();
    env.inspect = async () => ({
      exitCode: 0,
      stdout: '',
      stderr: 'regex parse error: unclosed group',
    });
    const result = await searchCode(env, signal).execute!(
      {
        pattern: 'foo(',
        literal: false,
        caseInsensitive: false,
        filesOnly: false,
        context: 0,
      },
      options,
    );
    expect(result).toMatchObject({
      status: 'error',
      error: {
        code: 'SEARCH_FAILED',
        message: 'regex parse error: unclosed group',
      },
    });
  });
});

describe('findFiles', () => {
  it('preserves diagnostics and distinguishes errors from a glob with no matches', async () => {
    const env = fakeEnv();
    const find = findFiles(env, signal).execute!;
    env.inspect = async script => {
      expect(script).not.toContain('2>/dev/null');
      expect(script).toContain('pipefail');
      return {
        exitCode: 2,
        stdout: '',
        stderr: 'rg: unclosed character class',
      };
    };
    expect(await find({ pattern: '[' }, options)).toMatchObject({
      error: { code: 'FIND_FAILED', message: 'rg: unclosed character class' },
    });
    env.inspect = async () => ({ exitCode: 1, stdout: '', stderr: '' });
    expect(await find({ pattern: '*.lua' }, options)).toMatchObject({
      results: 'No matches.',
    });
    const page = 'file\n'.repeat(500);
    env.inspect = async () => ({ exitCode: 0, stdout: page, stderr: '' });
    expect(await find({ pattern: '*' }, options)).toEqual({
      results: page.trimEnd(),
    });
    env.inspect = async () => ({
      exitCode: 141,
      stdout: page + 'extra\n',
      stderr: '',
    });
    expect(await find({ pattern: '*' }, options)).toMatchObject({
      results: page.trimEnd(),
      truncated: true,
    });
  });
});
