import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Static export for production deployment to S3 + CloudFront (per architecture doc).
  // `next dev` ignores this and runs the dev server normally.
  output: 'export',
  trailingSlash: true,
};

export default nextConfig;
