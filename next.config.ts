import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  devIndicators: { position: 'bottom-right' },
  serverExternalPackages: ['@daytona/sdk', '@docker/sandbox-sdk', 'ws'],
  images: {
    contentSecurityPolicy: "default-src 'self'; script-src 'none'; sandbox;",
  },

  // Preview apps must serve their own routes and assets, including /_next/*.
  rewrites() {
    return {
      beforeFiles: [
        {
          source: '/:path*',
          has: [{ type: 'header', key: 'x-origin-path' }],
          destination: '/hosted-preview',
        },
      ],
    };
  },
};

export default nextConfig;
