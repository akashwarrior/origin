export function workspacePort(url: URL) {
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1', '0.0.0.0'].includes(url.hostname)
  ) {
    return undefined;
  }
  return url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
}

// Keep infrastructure ports (including Chromium, Docker and sandbox control services) private.
const RESERVED_PORTS = new Set([
  2222, 2280, 2281, 2375, 2376, 3306, 5432, 5900, 5901, 6080, 6379, 9222, 9223,
  11211, 22220, 22222, 27017,
]);

export function previewablePort(port: number) {
  return (
    Number.isInteger(port) &&
    !RESERVED_PORTS.has(port) &&
    (port === 80 || port === 443 || (port >= 1024 && port < 32768))
  );
}

export interface Target {
  projectId: string;
  port: number;
}

export interface PreviewConfig {
  app: URL;
  domain: URL;
}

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
  const validOrigins = localPreview(config)
    ? domain.protocol === 'http:' && ['http:', 'https:'].includes(app.protocol)
    : domain.protocol === 'https:' &&
      app.protocol === 'https:' &&
      domain.hostname !== app.hostname &&
      !domain.hostname.endsWith('.' + app.hostname) &&
      !app.hostname.endsWith('.' + domain.hostname);
  if (
    !validOrigins ||
    app.username ||
    app.password ||
    domain.href !== domain.origin + '/'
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
  const suffix = '.' + config.domain.host;
  if (!host.endsWith(suffix)) {
    return null;
  }
  const match = /^([a-z0-9]{1,52})-([1-9]\d{0,4})$/.exec(
    host.slice(0, -suffix.length),
  );
  if (!match || !previewablePort(Number(match[2]))) {
    return null;
  }
  return { projectId: match[1], port: Number(match[2]) };
}
