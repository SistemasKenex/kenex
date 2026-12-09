import { Suspense } from 'react';
import type { Metadata } from 'next';
import { QuickRepliesView } from '@/components/admin/QuickRepliesView';
import { Loading } from '@/components/ui';

export const metadata: Metadata = { title: 'Respuestas rápidas' };

export default function Page() {
  return (
    <Suspense fallback={<Loading />}>
      <QuickRepliesView />
    </Suspense>
  );
}
