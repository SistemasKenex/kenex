import type { Metadata } from 'next';
import { EtapasView } from '@/components/etapas/EtapasView';

export const metadata: Metadata = { title: 'Etapas' };

export default function EtapasPage() {
  return <EtapasView />;
}
