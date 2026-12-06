import { Suspense } from 'react';
import type { Metadata } from 'next';
import { EncuestasView } from '@/components/admin/EncuestasView';
import { Loading } from '@/components/ui';

export const metadata: Metadata = { title: 'Encuestas' };

export default function Page() {
  return (
    <Suspense fallback={<Loading />}>
      <EncuestasView />
    </Suspense>
  );
}
