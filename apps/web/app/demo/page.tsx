import type { Metadata } from 'next';
import { Demo } from './Demo';

export const metadata: Metadata = {
  title: 'Engineering demo',
  description:
    'From a film and its viewers to a repaired, rendered highlight in ten steps and about 75 seconds.',
};
export default function Page() {
  return <Demo />;
}
