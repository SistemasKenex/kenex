import { Suspense } from 'react';
import type { Metadata } from 'next';
import { KbView } from '@/components/kb/KbView';
import { Loading } from '@/components/ui';

export const metadata: Metadata = { title: 'Conocimiento' };

export default function ConocimientoPage() {
  return (
    <Suspense fallback={<Loading />}>
      <KbView />
    </Suspense>
  );
}
