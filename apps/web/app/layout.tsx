import './globals.css';
import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import type { ReactNode } from 'react';
import { Shell } from '../components/shell/Shell';
import { LiveProvider } from '../lib/live';

const sans = localFont({
  src: [
    { path: './fonts/IBMPlexSans-Regular.ttf', weight: '400' },
    { path: './fonts/IBMPlexSans-SemiBold.ttf', weight: '600' },
  ],
  variable: '--font-sans',
});
const mono = localFont({ src: './fonts/IBMPlexMono-Regular.ttf', variable: '--font-mono' });

const description =
  'See which moments people replay, cut them into highlights, check the picture and sound, and render the result. A streaming analytics and video engineering project.';

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL || 'https://streampulse-ai.vercel.app'),
  title: { default: 'StreamPulse AI', template: '%s · StreamPulse AI' },
  description,
  openGraph: {
    title: 'StreamPulse AI',
    description,
    type: 'website',
    images: ['/stills/sintel.jpg'],
  },
};
export const viewport: Viewport = { themeColor: '#0b0c10' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <body className="min-h-screen font-sans">
        <LiveProvider>
          <Shell>{children}</Shell>
        </LiveProvider>
      </body>
    </html>
  );
}
