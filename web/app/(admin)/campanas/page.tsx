import { Suspense } from 'react';
import type { Metadata } from 'next';
import { CampanasView } from '@/components/admin/CampanasView';
import { Loading } from '@/components/ui';

export const metadata: Metadata = { title: 'Campañas de WhatsApp' };

export default function Page() {
  return (
    <Suspense fallback={<Loading />}>
      <CampanasView />
    </Suspense>
  );
}
