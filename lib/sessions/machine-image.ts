import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { dependencies } from '@/package.json';
import { BRAND } from '@/lib/brand';
import { docker, dockerFailure } from './docker';

export const WORKSPACE = '/workspace';
export const playwrightPackage = `playwright-core@${dependencies['playwright-core']}`;

function gitSetup(scope: 'system' | 'global') {
  return [
    `user.name "${BRAND.name}"`,
    `user.email "${BRAND.slug}-agent@users.noreply.github.com"`,
    'init.defaultBranch main',
    "--replace-all safe.directory '*'",
    'advice.detachedHead false',
  ].map(setting => `git config --${scope} ${setting}`);
}

export function workspaceSetup(withRepository: boolean) {
  return `set -eu
  mkdir -p ${WORKSPACE} /tmp/agent
  ${gitSetup('global').join('\n  ')}
  ${withRepository ? `git config --global --replace-all credential.https://github.com.helper '!f() { if [ "$1" = get ]; then echo username=x-access-token; echo "password=$GH_TOKEN"; fi; }; f'` : ''}`;
}

// Evals run the image offline. Local sandboxes receive only its tools.
const DOCKERFILE = `
FROM node:24-trixie-slim AS tools
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \\
 && apt-get install -y --no-install-recommends \\
    ca-certificates curl wget git openssh-client build-essential pkg-config file \\
    python3 python3-pip python3-venv python-is-python3 \\
    ripgrep fd-find jq less procps psmisc lsof unzip zip tree sudo tzdata \\
    chromium tigervnc-standalone-server openbox x11-utils fonts-liberation fonts-noto-color-emoji \\
 && ln -s /usr/bin/fdfind /usr/local/bin/fd \\
 && rm -rf /var/lib/apt/lists/*
ENV NODE_PATH=/usr/local/lib/node_modules
RUN corepack enable \\
 && npm install -g --no-audit --no-fund --ignore-scripts ${playwrightPackage} \\
 && rm -rf /root/.npm \\
 && ${gitSetup('system').join(' \\\n && ')} \\
 && mkdir -p ${WORKSPACE} /tmp/agent
ENV LANG=C.UTF-8 TERM=xterm-256color PIP_BREAK_SYSTEM_PACKAGES=1 PNPM_HOME=/root/.local/share/pnpm PATH=/root/.local/share/pnpm:/root/.local/bin:$PATH
WORKDIR ${WORKSPACE}

ENV DISPLAY=:99
COPY --chmod=755 <<'SCRIPT' /usr/local/bin/origin-desktop
#!/bin/sh
set -eu
exec 9>/tmp/agent/desktop.lock
flock -w 10 9
xdpyinfo >/dev/null 2>&1 && exit 0
setsid Xtigervnc "$DISPLAY" -geometry 1280x800 -depth 24 -noreset -nolisten tcp \\
  -localhost -rfbport 5900 -SecurityTypes None -AlwaysShared -AcceptSetDesktopSize=0 \\
  -AcceptKeyEvents=0 -AcceptPointerEvents=0 -AcceptCutText=0 -SendCutText=0 \\
  9>&- </dev/null >/tmp/agent/desktop.log 2>&1 &
for i in $(seq 1 100); do
  if xdpyinfo >/dev/null 2>&1; then
    setsid openbox 9>&- </dev/null >>/tmp/agent/desktop.log 2>&1 &
    exit 0
  fi
  sleep 0.05
done
exit 1
SCRIPT

`;

const BUNDLE =
  DOCKERFILE +
  `
WORKDIR /
RUN <<'PACK'
set -eu
mkdir /out
tar -czf /out/shell.tar.gz usr/local
desktop="usr/bin/Xtigervnc usr/bin/xdpyinfo usr/bin/openbox usr/bin/xkbcomp"
tar -cf /tmp/desktop.tar $desktop usr/bin/chromium usr/lib/chromium \\
    usr/share/X11 usr/share/fonts usr/share/fontconfig usr/share/themes \\
    etc/fonts etc/X11 etc/chromium.d etc/xdg/openbox
# Include the shared objects under their loader names, including NSS's dynamically loaded modules.
libs=$(ldd $desktop usr/lib/chromium/chromium usr/lib/chromium/*.so | awk '$2 == "=>" && $3 ~ /^[/]/ {print $3}' | sort -u)
tar -rhf /tmp/desktop.tar $libs usr/lib/*-linux-gnu/libsoftokn3.so usr/lib/*-linux-gnu/libfreebl*.so usr/lib/*-linux-gnu/libnss*.so
gzip -1c /tmp/desktop.tar > /out/desktop.tar.gz
PACK
FROM scratch
COPY --from=tools /out/ /
`;

export const IMAGE = `agent-machine:${createHash('sha256').update(DOCKERFILE).digest('hex').slice(0, 12)}`;

const local = globalThis as typeof globalThis & {
  machineImageBuild?: Promise<void>;
};

/** Builds the image if this host doesn't have it yet (a few minutes, once). */
export async function ensureImage(signal?: AbortSignal) {
  const found = await docker(['image', 'inspect', IMAGE], {
    timeoutMs: 30_000,
    signal,
  });
  if (found.exitCode === 0) {
    return;
  }
  local.machineImageBuild ??= (async () => {
    console.info(
      `[machine] Building machine image ${IMAGE} (one-time, a few minutes)…`,
    );
    const built = await docker(['build', '-t', IMAGE, '-'], {
      stdin: DOCKERFILE,
      timeoutMs: 30 * 60_000,
    });
    if (built.exitCode !== 0) {
      throw dockerFailure('Building the machine image', built);
    }
    console.info(`[machine] Machine image ${IMAGE} is ready.`);
  })().finally(() => {
    local.machineImageBuild = undefined;
  });
  await local.machineImageBuild;
}

const cache = join(homedir(), '.cache', 'origin');
const directory = join(
  cache,
  createHash('sha256').update(BUNDLE).digest('hex'),
);
let building: Promise<void> | undefined;

async function buildBundle() {
  await mkdir(cache, { recursive: true, mode: 0o700 });
  const temp = await mkdtemp(join(cache, 'build-'));
  try {
    const result = await docker(
      ['buildx', 'build', '--output', 'type=local,dest=' + temp, '-'],
      {
        stdin: BUNDLE,
        timeoutMs: 30 * 60_000,
      },
    );
    if (result.exitCode !== 0) {
      throw dockerFailure('Building sandbox tools', result);
    }
    await mkdir(directory, { recursive: true });
    for (const file of ['shell.tar.gz', 'desktop.tar.gz']) {
      await rename(join(temp, file), join(directory, file));
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

export async function sandboxTools(kind: 'shell' | 'desktop') {
  const archive = join(directory, kind + '.tar.gz');
  try {
    await access(archive);
  } catch {
    building ??= buildBundle().finally(() => {
      building = undefined;
    });
    await building;
  }
  return archive;
}
