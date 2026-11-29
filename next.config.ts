import type { NextConfig } from 'next';

const config: NextConfig = {
  distDir: process.env.KX_DIST_DIR || '.next',
  serverExternalPackages: ['better-sqlite3', '@node-rs/argon2', 'web-push', 'undici', 'exceljs'],
  ...(Number(process.env.KX_BUILD_CPUS) > 0 ? { experimental: { cpus: Number(process.env.KX_BUILD_CPUS) } } : {}),
  ...(process.env.KX_BUILD_SKIP_TSC === '1' ? { typescript: { ignoreBuildErrors: true } } : {}),
  ...(process.env.KX_STANDALONE === '1' ? { output: 'standalone' as const, outputFileTracingRoot: process.cwd() } : {}),
  poweredByHeader: false,
  reactStrictMode: true,
  allowedDevOrigins: ['127.0.0.1'],
  async redirects() {
    return [
      {
        source: '/:path*',
        has: [
          { type: 'header', key: 'cf-visitor', value: '.*"scheme"\\s*:\\s*"http".*' },
          { type: 'host', value: '(?<host>[^:]+)' },
        ],
        destination: 'https://:host/:path*',
        permanent: true,
      },
    ];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'same-origin' },
          { key: 'Permissions-Policy', value: 'microphone=(self), camera=(), geolocation=()' },
          { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
        ],
      },
      { source: '/sw.js', headers: [{ key: 'Cache-Control', value: 'no-cache' }, { key: 'Service-Worker-Allowed', value: '/' }] },
      { source: '/addins/excel/:path*', headers: [
        { key: 'Content-Security-Policy', value: "default-src 'self'; script-src 'self' https://appsforoffice.microsoft.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-ancestors 'self' https://*.office.com https://*.office365.com https://*.officeapps.live.com https://*.microsoft.com https://*.sharepoint.com https://*.cloud.microsoft" },
        { key: 'Cache-Control', value: 'no-cache' },
      ] },
    ];
  },
};
export default config;
