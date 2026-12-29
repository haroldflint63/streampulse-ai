import { CATALOG } from '@streampulse/shared';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Watch } from './Watch';

type Props = { params: Promise<{ movieId: string }> };

export const generateStaticParams = () => CATALOG.map((m) => ({ movieId: m.id }));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { movieId } = await params;
  const film = CATALOG.find((m) => m.id === movieId);
  return film
    ? { title: film.title, description: film.description, openGraph: { images: [film.posterUrl] } }
    : {};
}

export default async function Page({ params }: Props) {
  const { movieId } = await params;
  const film = CATALOG.find((m) => m.id === movieId);
  if (!film) notFound();
  return <Watch film={film} />;
}
