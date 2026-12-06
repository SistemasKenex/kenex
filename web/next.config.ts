import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  // Commit baked into the client bundle (compared with /api/version to detect a newer deployment).
  env: { NEXT_PUBLIC_BUILD_SHA: process.env.VERCEL_GIT_COMMIT_SHA ?? '' },
  partialPrefetching: true,
};

export default nextConfig;
