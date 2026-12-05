import { Suspense } from 'react';
import type { Metadata } from 'next';
import { CatalogoView } from '@/components/admin/CatalogoView';
import { Loading } from '@/components/ui';

export const metadata: Metadata = { title: 'Catálogo' };

export default function Page() {
  return (
    <Suspense fallback={<Loading />}>
      <CatalogoView />
    </Suspense>
  );
}
