import { Suspense } from 'react';
import type { Metadata, Viewport } from 'next';
import { CsatPage } from './CsatPage';

// Public satisfaction survey (0448): the link that goes out by WhatsApp and Instagram. No session: the token is the key.
export const metadata: Metadata = { title: 'Encuesta de satisfacción', robots: { index: false, follow: false } };
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#f4f4f5' };

export default function Page() {
  return (
    <Suspense fallback={<main className="csat-page" />}>
      <CsatPage />
    </Suspense>
  );
}
