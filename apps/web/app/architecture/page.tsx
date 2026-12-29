import type { Metadata } from 'next';
import { Architecture } from './Architecture';

export const metadata: Metadata = {
  title: 'Architecture',
  description: 'How StreamPulse measures viewing and processes video, and what each choice costs.',
};
export default function Page() {
  return <Architecture />;
}
