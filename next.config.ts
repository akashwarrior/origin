import type { NextConfig } from "next";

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
    contentDispositionType: "attachment",
    contentSecurityPolicy: "default-src 'self'; script-src 'none'; sandbox;",
  },
};

export default nextConfig;
