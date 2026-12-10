import type { Metadata } from 'next';
import { EntregaLocalView } from '@/components/almacen/EntregaLocalView';

export const metadata: Metadata = { title: 'Entrega local' };

export default function Page() {
  return <EntregaLocalView />;
}
