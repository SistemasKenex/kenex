import { connection } from 'next/server';

// Commit currently served (Vercel). The admin compares it with the one it was built with to offer a reload
// when a new deployment is live (open tabs keep running the old JavaScript otherwise). Dynamic on purpose.
export async function GET() {
  await connection();
  return Response.json({ sha: process.env.VERCEL_GIT_COMMIT_SHA ?? '' }, { headers: { 'Cache-Control': 'no-store' } });
}
