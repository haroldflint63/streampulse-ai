import type { Movie } from './index.js';

const ARCHIVE = 'https://archive.org/download';

/**
 * Open films that may be streamed by anyone. Stills are frames from the films themselves.
 * Sintel, Big Buck Bunny, Tears of Steel and Elephants Dream: (c) Blender Foundation, CC BY.
 */
export const CATALOG: Movie[] = [
  {
    id: 'sintel-trailer',
    title: 'Sintel: the trailer',
    year: 2010,
    description:
      'Fifty-two seconds of the film, and the clip this project analyses in depth: every shot, every viewer and every fault.',
    posterUrl: '/stills/sintel-trailer.jpg',
    backdropUrl: '/stills/sintel-trailer.jpg',
    streamUrl: '/media/sintel-trailer.mp4',
    runtimeMinutes: 52.208333 / 60,
    tags: ['Animation', 'Fantasy', 'Analysed'],
    credit: '(c) Blender Foundation, durian.blender.org, CC BY 3.0',
  },
  {
    id: 'sintel',
    title: 'Sintel',
    year: 2010,
    description:
      'A lone warrior crosses a frozen wilderness in search of the dragon she once raised.',
    posterUrl: '/stills/sintel.jpg',
    backdropUrl: '/stills/sintel.jpg',
    streamUrl: `${ARCHIVE}/Sintel/sintel-2048-stereo_512kb.mp4`,
    runtimeMinutes: 888.064 / 60,
    tags: ['Animation', 'Fantasy', 'Adventure'],
    credit: '(c) Blender Foundation, durian.blender.org, CC BY 3.0',
  },
  {
    id: 'big-buck-bunny',
    title: 'Big Buck Bunny',
    year: 2008,
    description: 'A gentle giant rabbit takes comic revenge on three woodland bullies.',
    posterUrl: '/stills/big-buck-bunny.jpg',
    backdropUrl: '/stills/big-buck-bunny.jpg',
    streamUrl: 'https://media.w3.org/2010/05/bunny/movie.mp4',
    runtimeMinutes: 596.48 / 60,
    tags: ['Animation', 'Comedy', 'Family'],
    credit: '(c) Blender Foundation, bigbuckbunny.org, CC BY 3.0',
  },
  {
    id: 'tears-of-steel',
    title: 'Tears of Steel',
    year: 2012,
    description:
      'Warriors and scientists try to save Amsterdam from robots, in a live-action film made to test open-source visual effects.',
    posterUrl: '/stills/tears-of-steel.jpg',
    backdropUrl: '/stills/tears-of-steel.jpg',
    streamUrl: `${ARCHIVE}/Tears-of-Steel/tears_of_steel_720p.mp4`,
    runtimeMinutes: 734.125 / 60,
    tags: ['Sci-Fi', 'Drama', 'Visual effects'],
    credit: '(c) Blender Foundation, mango.blender.org, CC BY 3.0',
  },
  {
    id: 'elephants-dream',
    title: 'Elephants Dream',
    year: 2006,
    description: 'Two characters explore a strange machine in the first Blender open movie.',
    posterUrl: '/stills/elephants-dream.jpg',
    backdropUrl: '/stills/elephants-dream.jpg',
    streamUrl: `${ARCHIVE}/ElephantsDream/ed_1024_512kb.mp4`,
    runtimeMinutes: 653.791667 / 60,
    tags: ['Animation', 'Surreal'],
    credit: '(c) Blender Foundation, orange.blender.org, CC BY 2.5',
  },
  {
    id: 'jellyfish-720',
    title: 'Jellyfish in Motion',
    year: 2016,
    description: 'Ten seconds of drifting jellyfish, often used to test video players.',
    posterUrl: '/stills/jellyfish-720.jpg',
    backdropUrl: '/stills/jellyfish-720.jpg',
    streamUrl: 'https://test-videos.co.uk/vids/jellyfish/mp4/h264/720/Jellyfish_720_10s_1MB.mp4',
    runtimeMinutes: 10.01 / 60,
    tags: ['Nature', 'Short'],
    credit: 'Test clip hosted by test-videos.co.uk',
  },
];
