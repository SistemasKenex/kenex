import { Suspense } from 'react';
import type { Metadata } from 'next';
import { PedidosView } from '@/components/pedidos/PedidosView';
import { Loading } from '@/components/ui';

export const metadata: Metadata = { title: 'Pedidos' };

export default function Page() {
  return (
    <Suspense fallback={<Loading />}>
      <PedidosView />
    </Suspense>
  );
}
