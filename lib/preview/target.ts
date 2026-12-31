/** Resolve a workspace-local URL to the port used by the browser and preview proxy. */
export function workspacePort(url: URL) {
  if (!['localhost', '127.0.0.1', '0.0.0.0'].includes(url.hostname)) {
    return undefined;
  }
  return url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
}

// Keep infrastructure ports (including Chromium, Docker and sandbox control services) private.
const reserved = new Set([
  2222, 2280, 2281, 2375, 2376, 3306, 5432, 6379, 9222, 9223, 11211, 22220,
  22222, 27017,
]);

export function previewablePort(port: number) {
  return (
    Number.isInteger(port) &&
    !reserved.has(port) &&
    (port === 80 || port === 443 || (port >= 1024 && port < 32768))
  );
}

export type Target = { projectId: string; port: number };
export type PreviewConfig = { app: URL; domain: URL };

function previewUrls() {
  return {
    app: new URL(process.env.BETTER_AUTH_URL || 'http://localhost:3000'),
    domain: new URL(process.env.PREVIEW_ORIGIN || 'http://localhost:3101'),
  };
}

export function localPreview({ app, domain } = previewUrls()) {
  return (
    domain.hostname === 'localhost' &&
    ['localhost', '127.0.0.1'].includes(app.hostname)
  );
}

export function previewConfig(): PreviewConfig {
  const config = previewUrls();
  const { app, domain } = config;
  const local = localPreview(config);
  if (
    app.username ||
    app.password ||
    domain.username ||
    domain.password ||
    domain.href !== domain.origin + '/' ||
    (!local &&
      (domain.protocol !== 'https:' ||
        app.protocol !== 'https:' ||
        domain.hostname === app.hostname ||
        domain.hostname.endsWith('.' + app.hostname) ||
        app.hostname.endsWith('.' + domain.hostname))) ||
    (local && domain.protocol !== 'http:')
  ) {
    throw new Error(
      'Set PREVIEW_ORIGIN to an isolated HTTPS preview domain. Use http://localhost:3101 for local development.',
    );
  }
  return config;
}

// Project ids are lowercase Prisma cuids. A separate host per port isolates cookies and browser storage.
export function previewOrigin(
  { projectId, port }: Target,
  config = previewConfig(),
) {
  if (!/^[a-z0-9]{1,52}$/.test(projectId) || !previewablePort(port)) {
    throw new Error('Invalid preview target');
  }
  return `${config.domain.protocol}//${projectId}-${port}.${config.domain.host}`;
}

export function parseTarget(
  host: string,
  config: PreviewConfig,
): Target | null {
  const match = /^([a-z0-9]{1,52})-([1-9]\d{0,4})\./.exec(host);
  if (!match || !previewablePort(Number(match[2]))) {
    return null;
  }
  const target = { projectId: match[1], port: Number(match[2]) };
  return previewOrigin(target, config) === `${config.domain.protocol}//${host}`
    ? target
    : null;
}
