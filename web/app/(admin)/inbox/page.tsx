import { Suspense } from 'react';
import type { Metadata } from 'next';
import { InboxView } from '@/components/inbox/InboxView';
import { Loading } from '@/components/ui';

export const metadata: Metadata = { title: 'Inbox' };

export default function InboxPage() {
  return (
    <Suspense fallback={<Loading />}>
      <InboxView />
    </Suspense>
  );
}
