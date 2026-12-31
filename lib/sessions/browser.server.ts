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
import { machineName } from './machine-runtime';
import { workspaceJson } from './controller';
import type { BrowserAction } from './browser-protocol';
import type { status } from './workspace/browser';

export function getBrowser(projectId: string, signal?: AbortSignal) {
  return workspaceJson<ReturnType<typeof status>>(
    machineName(projectId),
    'status',
    {},
    signal,
  ).catch(() => null);
}

export async function handleUserBrowserAction(
  projectId: string,
  action: BrowserAction,
  signal?: AbortSignal,
) {
  const machine = await ensureMachine(projectId, signal);
  return workspaceJson(machine.name, 'action', action, signal);
}

export async function closeProjectBrowser(projectId: string) {
  await workspaceJson(machineName(projectId), 'close', {});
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
  async function call<K extends keyof BrowserHost>(
    tool: K,
    body: unknown,
    signal?: AbortSignal,
  ): Promise<Awaited<ReturnType<BrowserHost[K]>>> {
    const machine = await ensureMachine(projectId, signal);
    return workspaceJson<Awaited<ReturnType<BrowserHost[K]>>>(
      machine.name,
      tool,
      body,
      signal,
    );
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
      const state = await call('preview', { url: target, title }, signal);
      return {
        url: state.url,
        title: state.title,
        ...resolveExternalPreviewUrl(projectId, state.url),
      };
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
    close: () => closeProjectBrowser(projectId),
  };
}
