'use client';
import { useEffect } from 'react';
import type { KbAudience, KbSectionStatus, KbStatus } from '@/lib/types';

export const KB_STATUS_LABEL: Record<KbStatus, string> = { draft: 'Borrador', published: 'Publicado', archived: 'Archivado' };
export const KB_STATUS_PILL: Record<KbStatus, string> = { draft: 'warn', published: 'ok', archived: '' };
export const SECTION_STATUS_LABEL: Record<KbSectionStatus, string> = { draft: 'Borrador', published: 'Publicada' };
export const AUDIENCE_LABEL: Record<KbAudience, string> = { cliente: 'Cliente', interno: 'Interno' };

/** Browser prompt when leaving the page with unsaved edits. */
export function useBeforeUnload(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);
}
