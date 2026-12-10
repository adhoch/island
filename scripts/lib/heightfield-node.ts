/**
 * The baked heightfield, read in Node: the world's own `Heightfield`, with `fetch` answered from `public/`.
 * For scripts that ask about the real ground and sea without a browser.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Heightfield } from '../../src/world/Heightfield';

const PUBLIC = resolve(import.meta.dirname, '../../public');

export async function loadHeightfield(): Promise<Heightfield> {
  const browserFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => new Response(readFileSync(resolve(PUBLIC, url)))) as typeof fetch;
  try {
    const field = new Heightfield();
    await field.load('./world/');
    return field;
  } finally {
    globalThis.fetch = browserFetch;
  }
}
