import 'server-only';
import sharp from 'sharp';
import type { BrowserHost, BrowserScreenshot } from '@/ai/environment';
import { workspacePort } from '@/lib/preview/target';
import { saveProjectAsset } from '@/lib/projects/uploads.server';
import {
  ensureMachine,
  getPreviewUrl,
  listActivePorts,
} from './machine.server';
import { machineName, usesDaytona } from './machine-runtime';
import {
  workspaceJson,
  type WorkspaceInputs,
  type WorkspaceResult,
} from './controller';
import { prepareLocalDesktop } from './docker-machine.server';
import { ensureDesktop } from './daytona';
import type { browserTools } from './workspace/browser';

export function getBrowser(projectId: string, signal?: AbortSignal) {
  return workspaceJson(machineName(projectId), 'status', {}, signal).catch(
    () => null,
  );
}

function resolveExternalPreviewUrl(
  projectId: string,
  rawUrl: string,
): { port?: number; previewUrl?: string } {
  const parsed = URL.parse(rawUrl);
  if (!parsed) {
    return {};
  }
  const port = workspacePort(parsed);
  if (!port) {
    return {};
  }
  try {
    const base = getPreviewUrl(projectId, port);
    if (!base) {
      return { port };
    }
    const suffix = parsed.pathname + parsed.search + parsed.hash;
    return { port, previewUrl: suffix === '/' ? base : base + suffix };
  } catch {
    return { port };
  }
}

async function saveScreenshot(projectId: string, shot: BrowserScreenshot) {
  const bytes = Buffer.from(shot.base64, 'base64');
  const { width, height, format } = await sharp(bytes).metadata();
  if (format !== 'jpeg') {
    throw new Error('Invalid browser screenshot.');
  }
  const saved = await saveProjectAsset(projectId, {
    filename: `screenshot-${Date.now()}.jpg`,
    mediaType: 'image/jpeg',
    bytes,
  }).catch(() => undefined);
  return {
    url: shot.url,
    title: shot.title,
    base64: shot.base64,
    mediaType: 'image/jpeg' as const,
    width,
    height,
    imageUrl: saved?.url,
    assetId: saved?.id,
  };
}

export function sessionBrowserHost(projectId: string): BrowserHost {
  async function call<K extends keyof typeof browserTools>(
    tool: K,
    body: WorkspaceInputs[K],
    signal?: AbortSignal,
  ): Promise<WorkspaceResult<K>> {
    const machine = await ensureMachine(projectId, signal);
    if (usesDaytona) {
      await ensureDesktop(machine.name);
    } else {
      await prepareLocalDesktop(machine.name);
    }
    return workspaceJson(machine.name, tool, body, signal);
  }
  return {
    async open(url, signal) {
      const state = await call('open', { url }, signal);
      return {
        ...state,
        previewUrl: resolveExternalPreviewUrl(projectId, state.url).previewUrl,
      };
    },
    async preview({ port, url, title }, signal) {
      const target =
        url?.trim() ||
        (port
          ? `http://localhost:${port}`
          : (await listActivePorts(projectId, signal))[0]?.url);
      if (!target) {
        throw new Error(
          'No active web server found. Start a server or pass a port or url.',
        );
      }
      const preview = resolveExternalPreviewUrl(projectId, target);
      if (!preview.previewUrl) {
        throw new Error('Use a workspace app URL or port for preview.');
      }
      return { url: target, title: title?.trim() || 'Preview', ...preview };
    },
    snapshot: signal => call('snapshot', {}, signal),
    async screenshot({ signal, ...options } = {}) {
      return saveScreenshot(
        projectId,
        await call('screenshot', options, signal),
      );
    },
    async run(script, { signal, ...options } = {}) {
      const result = await call('run', { script, options }, signal);
      if (result.screenshot) {
        result.screenshot = await saveScreenshot(projectId, result.screenshot);
      }
      return result;
    },
    console: signal => call('console', {}, signal),
    async ports(signal) {
      const [ports, current] = await Promise.all([
        listActivePorts(projectId, signal),
        getBrowser(projectId, signal),
      ]);
      return {
        ports,
        currentUrl: current?.url ?? '',
        title: current?.title ?? '',
      };
    },
    async close() {
      await workspaceJson(machineName(projectId), 'close', {});
    },
  };
}
