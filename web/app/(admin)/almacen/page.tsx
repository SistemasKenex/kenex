import { Suspense } from 'react';
import type { Metadata } from 'next';
import { AlmacenView } from '@/components/almacen/AlmacenView';
import { Loading } from '@/components/ui';

export const metadata: Metadata = { title: 'Almacén' };

export default function Page() {
  return (
    <Suspense fallback={<Loading />}>
      <AlmacenView />
    </Suspense>
  );
}
