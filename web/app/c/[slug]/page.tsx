import { Suspense } from 'react';
import type { Metadata, Viewport } from 'next';
import { PublicChat } from '@/components/public/PublicChat';

export const metadata: Metadata = { title: 'Chat', robots: { index: false, follow: false } };
export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover', themeColor: '#f4f4f3' };

// Public web chat (mobile first). Talks only to the Edge Function `webchat`; no Supabase session, no table access.
export default function PublicChatPage() {
  return (
    <Suspense fallback={<div className="pub" />}>
      <PublicChat />
    </Suspense>
  );
}
