/** @type {import('next').NextConfig} */
const path = require('node:path');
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
