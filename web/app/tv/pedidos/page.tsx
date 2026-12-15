import { Suspense } from 'react';
import type { Metadata } from 'next';
import { PedidosTvView } from '@/components/tv/PedidosTvView';

export const metadata: Metadata = {
  title: 'Cola de Pedidos',
  robots: { index: false, follow: false },
};

export default function TvPedidosPage() {
  return (
    <Suspense fallback={<div className="tv-root" />}>
      <PedidosTvView />
    </Suspense>
  );
}
