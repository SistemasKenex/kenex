import { Suspense } from 'react';
import type { Metadata } from 'next';
import { EquipoView } from '@/components/admin/EquipoView';
import { Loading } from '@/components/ui';

export const metadata: Metadata = { title: 'Reparto' };

export default function Page() {
  return (
    <Suspense fallback={<Loading />}>
      <EquipoView />
    </Suspense>
  );
}
