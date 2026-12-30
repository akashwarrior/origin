import { createHash } from "node:crypto";

import { dependencies } from "@/package.json";
import { BRAND } from "@/lib/brand";
import { docker, dockerFailure } from "./docker";

export const WORKSPACE = "/workspace";
export const playwrightPackage = `playwright-core@${dependencies["playwright-core"]}`;

function gitSetup(scope: "system" | "global") {
  return [
    `user.name "${BRAND.name}"`,
    `user.email "${BRAND.slug}-agent@users.noreply.github.com"`,
    "init.defaultBranch main",
    "--replace-all safe.directory '*'",
    "advice.detachedHead false",
  ].map((setting) => `git config --${scope} ${setting}`);
}

// Stock snapshots run as the Daytona user. Only creating /workspace needs root.
export function daytonaSetup() {
  const install = `${gitSetup("global").join("\n     ")}
     mkdir -p "$HOME/.local/bin"
     corepack enable --install-directory "$HOME/.local/bin"
     if [ -n "\${GH_TOKEN:-}" ]; then
       git config --global --replace-all credential.https://github.com.helper '!f() { if [ "$1" = get ]; then echo username=x-access-token; echo "password=$GH_TOKEN"; fi; }; f'
     fi`;
  const version = createHash("sha256").update(install).digest("hex");
  return `set -eu
   if [ ! -d ${WORKSPACE} ]; then
     sudo -n install -d -o "$(id -u)" -g "$(id -g)" ${WORKSPACE}
   fi
   export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
   export PATH="$HOME/.local/bin:$PATH"
   marker="$HOME/.local/.origin-setup"
   if [ "$(cat "$marker" 2>/dev/null || true)" != "${version}" ]; then
     ${install}
     echo "${version}" > "$marker"
   fi`;
}

// Local development and evals share this image, tagged by the hash of its Dockerfile.
const DOCKERFILE = `
FROM node:24-bookworm-slim AS node
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \\
 && apt-get install -y --no-install-recommends \\
    ca-certificates curl wget git openssh-client build-essential pkg-config file \\
    python3 python3-pip python3-venv python-is-python3 \\
    ripgrep fd-find jq less procps psmisc lsof unzip zip tree sudo tzdata \\
 && ln -s /usr/bin/fdfind /usr/local/bin/fd \\
 && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers NODE_PATH=/usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \\
 && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \\
 && ln -s ../lib/node_modules/corepack/dist/corepack.js /usr/local/bin/corepack \\
 && corepack enable \\
 && npm install -g ${playwrightPackage} \\
 && playwright-core install --with-deps --no-shell chromium \\
 && rm -rf /var/lib/apt/lists/* /root/.npm \\
 && ${gitSetup("system").join(" \\\n && ")} \\
 && mkdir -p ${WORKSPACE} /tmp/agent
ENV LANG=C.UTF-8 TERM=xterm-256color PIP_BREAK_SYSTEM_PACKAGES=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0 PNPM_HOME=/root/.local/share/pnpm PATH=/root/.local/share/pnpm:/root/.local/bin:$PATH
WORKDIR ${WORKSPACE}

RUN apt-get update \\
 && apt-get install -y --no-install-recommends docker.io docker-compose-v2 iptables \\
 && rm -rf /var/lib/apt/lists/* \\
 && mkdir -p /etc/docker \\
 && echo '{"storage-driver":"overlay2"}' > /etc/docker/daemon.json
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
      setsid /usr/bin/dockerd 9>&- >/tmp/agent/dockerd.log 2>&1 </dev/null &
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
  if (found.exitCode === 0) {
    return;
  }
  local.machineImageBuild ??= (async () => {
    console.info(`[machine] Building machine image ${IMAGE} (one-time, a few minutes)…`);
    const built = await docker(["build", "-t", IMAGE, "-"], {
      stdin: DOCKERFILE,
      timeoutMs: 30 * 60_000,
    });
    if (built.exitCode !== 0) {
      throw dockerFailure("Building the machine image", built);
    }
    console.info(`[machine] Machine image ${IMAGE} is ready.`);
  })().finally(() => {
    local.machineImageBuild = undefined;
  });
  await local.machineImageBuild;
}
