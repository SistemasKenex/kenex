import { Suspense } from 'react';
import type { Metadata } from 'next';
import { AgenteView } from '@/components/admin/AgenteView';
import { Loading } from '@/components/ui';

export const metadata: Metadata = { title: 'Agente IA' };

export default function Page() {
  return (
    <Suspense fallback={<Loading />}>
      <AgenteView />
    </Suspense>
  );
}
