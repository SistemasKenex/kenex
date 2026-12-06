'use client';
import { useParams } from 'next/navigation';
import { CsatForm } from '@/components/public/Csat';

export function CsatPage() {
  const token = String(useParams<{ token: string }>()?.token ?? '').toLowerCase();
  const ok = /^[0-9a-f]{36}$/.test(token);
  return (
    <main className="csat-page">
      {ok ? (
        <div style={{ width: '100%', maxWidth: 460 }}>
          <CsatForm token={token} intro="¡Gracias por escribirnos!" />
        </div>
      ) : (
        <div className="csat">
          <p className="csat-q">Esta encuesta no está disponible.</p>
        </div>
      )}
    </main>
  );
}
