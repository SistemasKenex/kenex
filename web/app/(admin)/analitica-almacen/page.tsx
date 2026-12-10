import type { Metadata } from 'next';
import { AnaliticaAlmacenView } from '@/components/almacen/AnaliticaAlmacenView';

export const metadata: Metadata = { title: 'Analítica Almacén' };

export default function Page() {
  return <AnaliticaAlmacenView />;
}
