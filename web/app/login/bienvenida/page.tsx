import { Suspense } from 'react';
import type { Metadata } from 'next';
import { BienvenidaForm } from './BienvenidaForm';

// Lives under /login so the proxy already treats it as public (PUBLIC_PREFIXES includes '/login').
export const metadata: Metadata = { title: 'Crea tu contraseña', robots: { index: false, follow: false } };

export default function BienvenidaPage() {
  return (
    <Suspense fallback={null}>
      <BienvenidaForm />
    </Suspense>
  );
}
