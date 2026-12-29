import type { Metadata } from 'next';
import { Copilot } from './Copilot';

export const metadata: Metadata = {
  title: 'AI Copilot',
  description:
    'Ask about a film’s viewers, scenes and picture. Every number is checked against the data.',
};
export default function Page() {
  return <Copilot />;
}
