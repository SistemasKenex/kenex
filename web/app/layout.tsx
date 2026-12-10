import type { Metadata, Viewport } from 'next';
import { DM_Sans } from 'next/font/google';
import '../styles/prototype.css';
import '../styles/app.css';
import '../styles/responsive.css';

const dmSans = DM_Sans({
  variable: '--font-dm',
  subsets: ['latin', 'latin-ext'],
  axes: ['opsz'],
  style: ['normal', 'italic'],
});

export const metadata: Metadata = {
  title: { default: 'Kenex · Service', template: '%s · Kenex' },
  description: 'Atención al cliente de Cubitt y Casio',
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover' };

export default function RootLayout({ children }: LayoutProps<'/'>) {
  return (
    <html lang="es" data-theme="light" className={dmSans.variable}>
      <body suppressHydrationWarning>{children}</body>
    </html>
  );
}
