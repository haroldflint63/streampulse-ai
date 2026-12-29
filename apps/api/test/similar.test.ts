import { afterEach, describe, expect, it, vi } from 'vitest';
import { cosine, embedAll } from '../src/services/cohere.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('similar films', () => {
  it('never mixes two kinds of vector when the model fails for one film', async () => {
    vi.stubEnv('COHERE_API_KEY', 'test');
    vi.stubGlobal('fetch', async (_: string, init: RequestInit) =>
      String(init.body).includes('second')
        ? new Response('', { status: 500 })
        : Response.json({ embeddings: { float: [new Array(1024).fill(0.1)] } }),
    );
    const vectors = await embedAll(['the first film', 'the second film', 'a third film']);
    expect(vectors.map((v) => v.length)).toEqual([64, 64, 64]);
    expect(cosine(vectors[0]!, vectors[1]!)).toBeGreaterThan(0);
  });

  it('refuses to compare vectors of different sizes', () => {
    expect(() => cosine([1, 0], [1, 0, 0])).toThrow();
  });
});
