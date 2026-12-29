// Puts the shaders into a TypeScript file, so the browser bundle needs no loader for them.
// `--check` fails instead of writing, for CI.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('..', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const shaders = Object.fromEntries(
  readdirSync(new URL('shaders', root))
    .sort()
    .map((f) => [f.replace(/\.\w+$/, ''), read(`shaders/${f}`)]),
);
const text = `// Written by scripts/embed.mjs from shaders/ and effects.json. Do not edit.
export const SHADERS = ${JSON.stringify(shaders, null, 2)} as const;
export const SPEC = ${JSON.stringify(JSON.parse(read('effects.json')), null, 2)} as const;
`;
const target = fileURLToPath(new URL('src/shaders.generated.ts', root));
if (process.argv.includes('--check')) {
  if (readFileSync(target, 'utf8') !== text) {
    console.error(
      'shaders.generated.ts is out of date. Run: npm -w @streampulse/effects run embed',
    );
    process.exit(1);
  }
} else writeFileSync(target, text);
