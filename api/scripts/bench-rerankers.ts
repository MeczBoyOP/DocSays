/**
 * Compares local reranker models on this machine: load time, speed, and whether they
 * separate a relevant passage from near-misses. Usage: npx tsx scripts/bench-rerankers.ts [model...]
 */
import { defaultModelCacheDir } from '../src/ai/embedder.js';
import { LocalReranker } from '../src/ai/reranker.js';

const models = process.argv.slice(2);
const cacheDir = process.env.MODEL_CACHE_DIR || defaultModelCacheDir();
const question = 'How many days of annual leave do full-time staff get?';
const passages = [
  'Full-time employees are entitled to 25 days of paid annual leave per calendar year.',
  'Part-time employees accrue leave in proportion to the hours they work.',
  'Sick leave must be reported to your manager before 10 am on the first day.',
  'The office is closed on public holidays listed in the appendix.',
  'Expense claims are paid within 30 days of approval.',
];
const filler = Array.from({ length: 20 }, (_, i) => `Section ${i}: `.padEnd(1400, 'the quarterly report lists revenue by region and product '));

for (const model of models) {
  const reranker = new LocalReranker({ cacheDir, allowDownload: true, model });
  const t0 = performance.now();
  const scores = await reranker.score(question, passages);
  const load = performance.now() - t0;
  const t1 = performance.now();
  await reranker.score(question, filler);
  const twenty = performance.now() - t1;
  console.log(`\n${model}\n  first load + 5 short: ${Math.round(load)} ms, 20 x ~300 tokens: ${Math.round(twenty)} ms`);
  passages.forEach((p, i) => console.log(`  ${scores[i]!.toFixed(3)}  ${p.slice(0, 60)}`));
}
