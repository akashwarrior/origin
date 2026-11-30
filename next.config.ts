import type { NextConfig } from "next";

const storageEndpoint = process.env.S3_ENDPOINT;
const storageUrl = storageEndpoint ? new URL(storageEndpoint) : null;

const devOrigins = [
  "192.168.1.43",
  ...(process.env.DEV_ORIGIN ? [new URL(process.env.DEV_ORIGIN).hostname] : []),
];

const nextConfig: NextConfig = {
  allowedDevOrigins: [...new Set(devOrigins)],
  serverExternalPackages: ["playwright-core"],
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
