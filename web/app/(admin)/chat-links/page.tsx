import { Suspense } from 'react';
import type { Metadata } from 'next';
import { ChatLinksView } from '@/components/admin/ChatLinksView';
import { Loading } from '@/components/ui';

export const metadata: Metadata = { title: 'Chat links' };

export default function Page() {
  return (
    <Suspense fallback={<Loading />}>
      <ChatLinksView />
    </Suspense>
  );
}
