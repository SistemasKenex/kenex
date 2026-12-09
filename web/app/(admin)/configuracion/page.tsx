import { Suspense } from 'react';
import type { Metadata } from 'next';
import { ConfiguracionView } from '@/components/admin/ConfiguracionView';
import { Loading } from '@/components/ui';

export const metadata: Metadata = { title: 'Configuración' };

export default function Page() {
  return (
    <Suspense fallback={<Loading />}>
      <ConfiguracionView />
    </Suspense>
  );
}
