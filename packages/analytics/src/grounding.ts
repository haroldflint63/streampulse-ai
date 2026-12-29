/** Checks that every number in a text comes from the data it was given. */
function collect(value: unknown, into: number[]): void {
  if (typeof value === 'number') into.push(value);
  else if (typeof value === 'string') for (const n of numbersIn(value)) into.push(n.value);
  else if (Array.isArray(value)) for (const v of value) collect(v, into);
  else if (value && typeof value === 'object')
    for (const v of Object.values(value)) collect(v, into);
}

interface Found {
  text: string;
  value: number;
  digits: number;
  time: boolean;
}

export function numbersIn(text: string): Found[] {
  const out: Found[] = [];
  // Numbers that only count list items are not claims.
  const body = text.replace(/^\s*\d+[.)]\s/gm, '');
  for (const m of body.matchAll(
    /(?:\d+:)?\d+:\d\d(?:[.,]\d+)?|\d{1,3}(?:[,\u202f\u00a0]\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g,
  )) {
    const t = m[0];
    if (t.includes(':')) {
      const value = t.split(':').reduce((sum, p) => sum * 60 + Number(p.replace(',', '.')), 0);
      out.push({ text: t, value, digits: 0, time: true });
    } else {
      const plain = t.replace(/[,\u202f\u00a0]/g, '');
      out.push({
        text: t,
        value: Number(plain),
        digits: plain.split('.')[1]?.length ?? 0,
        time: false,
      });
    }
  }
  return out;
}

/** Numbers in `text` that `facts` does not contain, even after rounding or as a percentage. */
export function unsupported(text: string, facts: unknown): string[] {
  const known: number[] = [];
  collect(facts, known);
  return numbersIn(text)
    .filter((n) => {
      const slack = n.time ? 1 : 0.5 * 10 ** -n.digits + 1e-9;
      return !known.some((k) => {
        const size = Math.abs(k);
        return Math.abs(size - n.value) <= slack || Math.abs(size * 100 - n.value) <= slack;
      });
    })
    .map((n) => n.text);
}
