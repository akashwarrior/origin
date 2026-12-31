import { createHash } from 'node:crypto';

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

// Daytona's Debian base includes Git and Python. Install Node once on the persistent disk.
export function daytonaSetup(withRepository: boolean) {
  return `set -eu
  if ! command -v node >/dev/null; then
    archive=$(mktemp)
    trap 'rm -f "$archive"' EXIT
    curl -fsSL --retry 2 https://nodejs.org/dist/v24.24.0/node-v24.24.0-linux-x64.tar.xz -o "$archive"
    echo "e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17  $archive" | sha256sum -c -
    tar -xJf "$archive" -C /usr/local --strip-components=1
  fi
  corepack enable
  mkdir -p /workspace /tmp/agent "$HOME/.local"
  ${gitSetup('global').join('\n  ')}
  ${withRepository ? `git config --global --replace-all credential.https://github.com.helper '!f() { if [ "$1" = get ]; then echo username=x-access-token; echo "password=$GH_TOKEN"; fi; }; f'` : ''}`;
}

// Local development and evals share this image, tagged by the hash of its Dockerfile.
const DOCKERFILE = `
FROM node:24-trixie-slim
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \\
 && apt-get install -y --no-install-recommends \\
    ca-certificates curl wget git openssh-client build-essential pkg-config file \\
    python3 python3-pip python3-venv python-is-python3 \\
    ripgrep fd-find jq less procps psmisc lsof unzip zip tree sudo tzdata \\
    chromium fonts-liberation fonts-noto-color-emoji \\
    docker.io docker-cli docker-compose iptables \\
 && ln -s /usr/bin/fdfind /usr/local/bin/fd \\
 && rm -rf /var/lib/apt/lists/*
ENV NODE_PATH=/usr/local/lib/node_modules
RUN corepack enable \\
 && npm install -g --no-audit --no-fund --ignore-scripts ${playwrightPackage} \\
 && rm -rf /root/.npm \\
 && ${gitSetup('system').join(' \\\n && ')} \\
 && mkdir -p ${WORKSPACE} /tmp/agent /etc/docker \\
 && echo '{"storage-driver":"overlay2"}' > /etc/docker/daemon.json
ENV LANG=C.UTF-8 TERM=xterm-256color PIP_BREAK_SYSTEM_PACKAGES=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0 PNPM_HOME=/root/.local/share/pnpm PATH=/root/.local/share/pnpm:/root/.local/bin:$PATH
WORKDIR ${WORKSPACE}

COPY --chmod=755 <<'SCRIPT' /usr/local/bin/docker
#!/bin/sh
set -eu
ready() {
  [ -S /var/run/docker.sock ] && /usr/bin/docker info >/dev/null 2>&1
}
if ! ready; then
  (
    flock -w 30 9
    if ! ready && ! pgrep -x dockerd >/dev/null; then
      rm -f /var/run/docker.pid /var/run/docker.sock /run/docker/containerd/containerd.pid
      setsid dockerd 9>&- >/tmp/agent/dockerd.log 2>&1 </dev/null &
    fi
    for i in $(seq 60); do
      ready && break
      sleep 0.25
    done
  ) 9>/tmp/agent/dockerd.lock
fi
exec /usr/bin/docker "$@"
SCRIPT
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
