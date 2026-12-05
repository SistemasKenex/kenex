import { Suspense } from 'react';
import type { Metadata } from 'next';
import { UsuariosView } from '@/components/admin/UsuariosView';
import { Loading } from '@/components/ui';

export const metadata: Metadata = { title: 'Usuarios' };

export default function Page() {
  return (
    <Suspense fallback={<Loading />}>
      <UsuariosView />
    </Suspense>
  );
}
