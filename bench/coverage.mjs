// Writes results/coverage.json from the reports of both test suites.
//   npx vitest run --coverage --coverage.reporter=json-summary
//   (cd services/media && pytest --cov --cov-report=json:coverage.json)
//   node bench/coverage.mjs coverage/coverage-summary.json services/media/coverage.json
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const [ts, py] = process.argv.slice(2).map((f) => JSON.parse(readFileSync(f, 'utf8')));
const result = {
  measuredAt: new Date().toISOString(),
  typescript: { lines: ts.total.lines.pct, branches: ts.total.branches.pct },
  python: { lines: +py.totals.percent_covered.toFixed(1) },
};
const out = path.join(import.meta.dirname, 'results/coverage.json');
writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
console.log(result);
