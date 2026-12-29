import type { Metadata } from 'next';
import { Intelligence } from './Intelligence';

export const metadata: Metadata = {
  title: 'Viral Intelligence',
  description: 'Which seconds people replay, where they leave, and which scenes hold them.',
};
export default () => <Intelligence />;
