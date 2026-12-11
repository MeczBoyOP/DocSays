/**
 * Downloads the local models once and checks they run on this machine.
 * Usage: pnpm --filter @docsays/api run models
 */
import { defaultModelCacheDir, LocalEmbedder } from '../src/ai/embedder.js';
import { LocalReranker } from '../src/ai/reranker.js';

const cacheDir = process.env.MODEL_CACHE_DIR || defaultModelCacheDir();
const embedder = new LocalEmbedder({ cacheDir, allowDownload: true });

const started = performance.now();
const [doc] = await embedder.embedDocuments(['Revenue in 2024 was 4.2 million euros.']);
const loaded = performance.now();
const query = await embedder.embedQuery('What was revenue in 2024?');
const unrelated = await embedder.embedQuery('How do I bake bread?');
const cosine = (a: number[], b: number[]) => a.reduce((s, v, i) => s + v * b[i]!, 0);

console.log(`embedding model ${embedder.id}: ${doc!.length} dimensions, cached in ${cacheDir}`);
console.log(`first load + embed: ${Math.round(loaded - started)} ms`);
console.log(`related question similarity:   ${cosine(doc!, query).toFixed(3)}`);
console.log(`unrelated question similarity: ${cosine(doc!, unrelated).toFixed(3)}`);

const texts = Array.from({ length: 32 }, (_, i) => `Paragraph ${i}: `.padEnd(1400, 'lorem ipsum dolor sit amet '));
const t0 = performance.now();
await embedder.embedDocuments(texts);
console.log(`32 chunks of ~350 tokens: ${Math.round(performance.now() - t0)} ms`);

const reranker = new LocalReranker({ cacheDir, allowDownload: true });
const r0 = performance.now();
const [good, bad] = await reranker.score('What was revenue in 2024?', [
  'Revenue in 2024 was 4.2 million euros.',
  'Bread needs flour, water, salt and yeast.',
]);
console.log(`reranker ${reranker.id}: first load + score ${Math.round(performance.now() - r0)} ms`);
console.log(`relevant passage score: ${good!.toFixed(3)}, unrelated: ${bad!.toFixed(3)}`);
const passages = Array.from({ length: 20 }, (_, i) => `Section ${i}: `.padEnd(1400, 'the quarterly report lists revenue by region and product '));
const r1 = performance.now();
await reranker.score('Which region had the highest revenue growth?', passages);
console.log(`20 passages of ~300 tokens: ${Math.round(performance.now() - r1)} ms`);
