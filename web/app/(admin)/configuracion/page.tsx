import { Suspense } from 'react';
import type { Metadata } from 'next';
import { ConexionesView } from '@/components/admin/ConexionesView';
import { Loading } from '@/components/ui';

export const metadata: Metadata = { title: 'Configuración' };

export default function Page() {
  return (
    <Suspense fallback={<Loading />}>
      <ConexionesView />
    </Suspense>
  );
}
