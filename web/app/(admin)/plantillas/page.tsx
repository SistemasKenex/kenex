import { Suspense } from 'react';
import type { Metadata } from 'next';
import { PlantillasView } from '@/components/admin/PlantillasView';
import { Loading } from '@/components/ui';

export const metadata: Metadata = { title: 'Plantillas de WhatsApp' };

export default function Page() {
  return (
    <Suspense fallback={<Loading />}>
      <PlantillasView />
    </Suspense>
  );
}
