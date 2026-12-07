import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  // Commit baked into the client bundle (compared with /api/version to detect a newer deployment).
  env: { NEXT_PUBLIC_BUILD_SHA: process.env.VERCEL_GIT_COMMIT_SHA ?? '' },
  partialPrefetching: true,
  // Security headers (0447 audit). The public chat /c/<slug> can be embedded in the brands' sites, so only the admin
  // routes refuse framing; the rest applies everywhere.
  async headers() {
    const common = [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
    ];
    return [
      { source: '/:path*', headers: common },
      {
        source: '/((?!c/).*)',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
          { key: 'Permissions-Policy', value: 'camera=(), geolocation=(), microphone=(self), display-capture=(self)' },
        ],
      },
    ];
  },
};

export default nextConfig;
