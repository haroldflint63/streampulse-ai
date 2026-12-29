import type { Metadata } from 'next';
import { Highlights } from './Highlights';

export const metadata: Metadata = {
  title: 'Smart highlights',
  description: 'Turns the most replayed moment of a film into wide, tall and square clips.',
};
export default function Page() {
  return <Highlights />;
}
