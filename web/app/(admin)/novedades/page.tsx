import { Suspense } from 'react';
import type { Metadata } from 'next';
import { NovedadesView } from '@/components/admin/NovedadesView';
import { Loading } from '@/components/ui';

export const metadata: Metadata = { title: 'Novedades' };

export default function Page() {
  return (
    <Suspense fallback={<Loading />}>
      <NovedadesView />
    </Suspense>
  );
}
