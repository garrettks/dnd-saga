import withPWAInit from '@ducanh2912/next-pwa';

const withPWA = withPWAInit({
  dest: 'public',
  cacheOnFrontEndNav: true,
  aggressiveFrontEndNavCaching: true,
  reloadOnOnline: true,
  // Disable in dev to keep HMR fast
  disable: process.env.NODE_ENV === 'development',
  workboxOptions: {
    disableDevLogs: true,
    runtimeCaching: [
      // SRD / rules data — cache-first (rarely changes)
      {
        urlPattern: /\/v1\/rules\/.*/,
        handler: 'CacheFirst',
        options: {
          cacheName: 'srd-cache',
          expiration: {
            maxEntries: 200,
            maxAgeSeconds: 7 * 24 * 60 * 60, // 1 week
          },
          cacheableResponse: { statuses: [0, 200] },
        },
      },
      // Character sheet — stale-while-revalidate (changes during sessions)
      {
        urlPattern: /\/v1\/campaigns\/[^/]+\/characters\/.*/,
        handler: 'StaleWhileRevalidate',
        options: {
          cacheName: 'character-cache',
          expiration: {
            maxEntries: 50,
            maxAgeSeconds: 24 * 60 * 60, // 1 day
          },
          cacheableResponse: { statuses: [0, 200] },
        },
      },
    ],
  },
});

/** @type {import('next').NextConfig} */
const nextConfig = {
  trailingSlash: true,
  eslint: {
    // Keep build behavior unchanged while lint debt is addressed separately.
    ignoreDuringBuilds: true,
  },
};

export default withPWA(nextConfig);
