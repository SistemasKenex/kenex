'use client';
// Configuración (Gabriel, 9-dic-2026): pestaña «Conexiones» (todo lo que había) y «Alertas y SLA» (en qué tiempo algo
// ya es una alerta). La pestaña queda en la URL (?tab=alertas) para poder enlazarla.
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { ConexionesView } from './ConexionesView';
import { AlertasConfig } from './AlertasConfig';

type Tab = 'conexiones' | 'alertas';

export function ConfiguracionView() {
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const tab: Tab = params.get('tab') === 'alertas' ? 'alertas' : 'conexiones';
  const go = (t: Tab) => router.replace(t === 'conexiones' ? path : `${path}?tab=${t}`, { scroll: false });
  const tabs = (
    <div className="tabs" role="tablist" style={{ marginBottom: 16, padding: 0 }}>
      <button role="tab" aria-selected={tab === 'conexiones'} onClick={() => go('conexiones')}>
        Conexiones
      </button>
      <button role="tab" aria-selected={tab === 'alertas'} onClick={() => go('alertas')}>
        Alertas y SLA
      </button>
    </div>
  );
  return tab === 'alertas' ? <AlertasConfig tabs={tabs} /> : <ConexionesView tabs={tabs} />;
}
