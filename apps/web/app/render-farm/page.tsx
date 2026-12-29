import type { Metadata } from 'next';
import { RenderFarm } from './RenderFarm';

export const metadata: Metadata = {
  title: 'Render farm',
  description: 'A video queue that loses a worker in the middle of a job and still finishes.',
};
export default function Page() {
  return <RenderFarm />;
}
