// Prints where the sample audience says the highlight is, for services/media/scripts/build_demo.py.
import { readFileSync } from 'node:fs';
import { pickHighlight, sampleReport } from '../packages/analytics/dist/index.js';

const { shots } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const report = sampleReport();
const spike = report.spikes[0];
console.log(JSON.stringify({ spike, ...pickHighlight(report, spike, shots, { target: 10 }) }));
