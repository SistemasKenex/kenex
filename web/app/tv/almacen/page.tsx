import { Suspense } from 'react';
import type { Metadata } from 'next';
import { AlmacenTvView } from '@/components/tv/AlmacenTvView';

export const metadata: Metadata = {
  title: 'Solicitudes de Almacén',
  robots: { index: false, follow: false },
};

export default function TvAlmacenPage() {
  return (
    <Suspense fallback={<div className="tv-root" />}>
      <AlmacenTvView />
    </Suspense>
  );
}
