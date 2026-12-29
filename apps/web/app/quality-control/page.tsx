import type { Metadata } from 'next';
import { QualityControl } from './QualityControl';

export const metadata: Metadata = {
  title: 'Quality control',
  description:
    'Frozen pictures, black frames, silence and clipped sound, found and shown at the exact frame.',
};
export default function Page() {
  return <QualityControl />;
}
