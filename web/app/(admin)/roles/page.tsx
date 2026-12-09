import { Suspense } from 'react';
import type { Metadata } from 'next';
import { RolesView } from '@/components/admin/RolesView';
import { Loading } from '@/components/ui';

export const metadata: Metadata = { title: 'Roles y permisos' };

export default function Page() {
  return (
    <Suspense fallback={<Loading />}>
      <RolesView />
    </Suspense>
  );
}
