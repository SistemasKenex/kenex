import { Suspense } from 'react';
import type { Metadata } from 'next';
import { AnaliticaView } from '@/components/admin/AnaliticaView';
import { Loading } from '@/components/ui';

export const metadata: Metadata = { title: 'Analítica' };

export default function Page() {
  return (
    <Suspense fallback={<Loading />}>
      <AnaliticaView />
    </Suspense>
  );
}
