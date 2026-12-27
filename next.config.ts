import type { NextConfig } from "next";

const storageEndpoint = process.env.S3_ENDPOINT;
const storageUrl = storageEndpoint ? new URL(storageEndpoint) : null;

const nextConfig: NextConfig = {
  serverExternalPackages: ["ws"],
  outputFileTracingIncludes: {
    "/*": ["./lib/sessions/workspace/*.ts", "./lib/sessions/workspace/backup.py"],
    "/jobs/agent": ["./generated/git/*"],
  },
  // Preserve the actual Host through an internal rewrite, including preview assets under /_next.
  async rewrites() {
    return {
      beforeFiles: [
        {
          source: "/:path*",
          has: [{ type: "header", key: "x-origin-path" }],
          destination: "/hosted-preview",
        },
      ],
    };
  },
  // Bottom-left is where the account menu sits.
  devIndicators: { position: "bottom-right" },
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "lh3.googleusercontent.com",
      },
      ...(storageUrl
        ? [
            {
              protocol: storageUrl.protocol.slice(0, -1) as "http" | "https",
              hostname: storageUrl.hostname,
              port: storageUrl.port,
              pathname: `${storageUrl.pathname.replace(/\/$/, "")}/**`,
            },
          ]
        : []),
    ],
    contentDispositionType: "attachment",
    contentSecurityPolicy: "default-src 'self'; script-src 'none'; sandbox;",
  },
};

export default nextConfig;
