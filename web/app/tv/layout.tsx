import type { Metadata, Viewport } from 'next';
import '@/components/tv/tv.css';

export const metadata: Metadata = {
  title: { default: 'Modo TV · Kenex', template: '%s · Modo TV · Kenex' },
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#090f1d',
};

export default function TvLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
