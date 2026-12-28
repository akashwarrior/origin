import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["ws"],
  outputFileTracingIncludes: {
    "/jobs/agent": ["./generated/git/*"],
  },
  // Next traces the shared Git module into every machine route. Only the worker runs Git on Vercel.
  outputFileTracingExcludes: {
    "/api/**": ["./generated/git/**"],
    "/preview/**": ["./generated/git/**"],
    "/jobs/maintenance": ["./generated/git/**"],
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
