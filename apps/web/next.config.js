/** @type {import('next').NextConfig} */
const path = require('node:path');
// Settings for the whole repository are in one .env at its root. Real environment variables win.
try {
  process.loadEnvFile(path.join(__dirname, '../../.env'));
} catch {
  // There is no such file on Vercel, in Docker or in CI.
}
const nextConfig = {
  reactStrictMode: true,
  outputFileTracingRoot: path.join(__dirname, '../../'),
  // The shared packages are TypeScript that names its files ".js", as Node wants.
  webpack: (config) => {
    config.resolve.extensionAlias = { '.js': ['.ts', '.tsx', '.js'] };
    return config;
  },
  async redirects() {
    return [{ source: '/case-study', destination: '/architecture', permanent: true }];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
    ];
  },
  transpilePackages: ['@streampulse/shared', '@streampulse/analytics', '@streampulse/effects'],
};

module.exports = nextConfig;
