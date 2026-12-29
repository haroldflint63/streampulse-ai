import type { Metadata } from 'next';
import { Studio } from '../../components/studio/Studio';

export const metadata: Metadata = {
  title: 'VFX Studio',
  description:
    'A timeline editor in the browser, with frame-accurate cuts, color, green screen and scopes.',
};
export default function Page() {
  return <Studio />;
}
