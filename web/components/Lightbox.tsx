'use client';
import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icon';

/** Full-screen image viewer. It renders in <body>: inside the thread, a faded message (an earlier case) or any other
 *  stacking context would make the image translucent and leave the composer and the cards on top of it (PEN-15696). */
export function Lightbox({ url, alt, onClose }: { url: string; alt: string; onClose: () => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [onClose]);
  return createPortal(
    <div className="lightbox" role="dialog" aria-modal="true" aria-label="Imagen ampliada" onClick={onClose}>
      {/* eslint-disable-next-line @next/next/no-img-element -- signed URL */}
      <img src={url} alt={alt} />
      <div className="lb-bar" onClick={(e) => e.stopPropagation()}>
        <a className="btn sm" href={url} target="_blank" rel="noreferrer">
          <Icon name="ext" size="sm" />
          Abrir original
        </a>
        <button type="button" className="btn sm" onClick={onClose} autoFocus>
          <Icon name="x" size="sm" />
          Cerrar
        </button>
      </div>
    </div>,
    document.body,
  );
}
