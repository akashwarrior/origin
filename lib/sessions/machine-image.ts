import { createHash } from "node:crypto";

import { BRAND } from "@/lib/brand";
import { docker, dockerFailure } from "./docker";

/**
 * The image every session machine runs: Ubuntu with the common toolchains. Tagged by a hash of its
 * Dockerfile, so a change builds a new one. No database here, so evals build the same machine.
 */

export const WORKSPACE = "/workspace";
const GIT_NAME = BRAND.name;
const GIT_EMAIL = `${BRAND.slug}-agent@users.noreply.github.com`;

export const DOCKERFILE = `
FROM node:24-bookworm-slim AS node
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \\
 && apt-get install -y --no-install-recommends \\
    ca-certificates curl wget gnupg git openssh-client build-essential pkg-config file \\
    python3 python3-pip python3-venv python-is-python3 \\
    ripgrep fd-find jq less procps psmisc lsof unzip zip tree sudo locales tzdata nano socat \\
    docker.io docker-compose-v2 iptables fuse-overlayfs postgresql-client redis-tools \\
 && mkdir -p -m 755 /etc/apt/keyrings \\
 && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /etc/apt/keyrings/githubcli-archive-keyring.gpg \\
 && chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg \\
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list \\
 && apt-get update && apt-get install -y --no-install-recommends gh \\
 && ln -s /usr/bin/fdfind /usr/local/bin/fd \\
 && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers NODE_PATH=/usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \\
 && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \\
 && ln -s ../lib/node_modules/corepack/dist/corepack.js /usr/local/bin/corepack \\
 && corepack enable \\
 && npm install -g playwright-core@1.65.2 \\
 && playwright-core install --with-deps chromium \\
 && rm -rf /var/lib/apt/lists/* /root/.npm \\
 && git config --system user.name "${GIT_NAME}" \\
 && git config --system user.email "${GIT_EMAIL}" \\
 && git config --system init.defaultBranch main \\
 && git config --system --add safe.directory '*' \\
 && git config --system advice.detachedHead false \\
 && mkdir -p ${WORKSPACE} /tmp/agent /etc/docker \\
 && printf '{"storage-driver":"overlay2"}\\n' > /etc/docker/daemon.json \\
 && printf '%s\\n' \\
    '#!/bin/sh' \\
    'set -e' \\
    '[ "$MACHINE_ENABLE_DOCKER" = 1 ] || { echo "Nested Docker is disabled." >&2; exit 1; }' \\
    'if [ ! -S /var/run/docker.sock ] || ! /usr/bin/docker info >/dev/null 2>&1; then' \\
    '  mkdir -p /tmp/agent' \\
    '  (' \\
    '    flock -w 30 9 || exit 1' \\
    '    if ! /usr/bin/docker info >/dev/null 2>&1; then' \\
    '      if ! pgrep -x dockerd >/dev/null 2>&1; then' \\
    '        rm -f /var/run/docker.pid /var/run/docker.sock /run/docker/containerd/containerd.pid' \\
    '        setsid /usr/bin/dockerd >/tmp/agent/dockerd.log 2>&1 </dev/null &' \\
    '      fi' \\
    '      i=0' \\
    '      while [ "$i" -lt 60 ]; do' \\
    '        if /usr/bin/docker info >/dev/null 2>&1; then break; fi' \\
    '        i=$((i + 1))' \\
    '        sleep 0.25' \\
    '      done' \\
    '    fi' \\
    '  ) 9>/tmp/agent/dockerd.lock' \\
    'fi' \\
    'exec /usr/bin/docker "$@"' \\
    > /usr/local/bin/docker \\
 && chmod +x /usr/local/bin/docker
ENV LANG=C.UTF-8 TERM=xterm-256color PIP_BREAK_SYSTEM_PACKAGES=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0 PNPM_HOME=/root/.local/share/pnpm PATH=/root/.local/share/pnpm:/root/.local/bin:$PATH
WORKDIR ${WORKSPACE}
`;
export const IMAGE = `agent-machine:${createHash("sha256").update(DOCKERFILE).digest("hex").slice(0, 12)}`;

const local = globalThis as typeof globalThis & {
  machineImageBuild?: Promise<void>;
};

/** Builds the image if this host doesn't have it yet (a few minutes, once). */
export async function ensureImage(signal?: AbortSignal) {
  const found = await docker(["image", "inspect", IMAGE], {
    timeoutMs: 30_000,
    signal,
  });
  if (found.exitCode === 0) return;
  local.machineImageBuild ??= (async () => {
    console.info(
      `[machine] Building machine image ${IMAGE} (one-time, a few minutes)…`,
    );
    const built = await docker(["build", "-t", IMAGE, "-"], {
      stdin: DOCKERFILE,
      timeoutMs: 30 * 60_000,
    });
    if (built.exitCode !== 0)
      throw dockerFailure("Building the machine image", built);
    console.info(`[machine] Machine image ${IMAGE} is ready.`);
  })().finally(() => {
    local.machineImageBuild = undefined;
  });
  await local.machineImageBuild;
}
