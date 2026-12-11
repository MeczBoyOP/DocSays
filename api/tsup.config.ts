import { defineConfig } from 'tsup';

export default defineConfig({
  // Named entries keep both bundles directly in dist/, next to their shared chunks.
  // parse-child runs in its own process (the parsing sandbox) and is found next to server.js.
  entry: { server: 'src/server.ts', migrate: 'src/db/migrate-cli.ts', 'parse-child': 'src/ingest/parse-child.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  // The shared package ships TypeScript source; compile it into the bundle.
  noExternal: ['@docsays/shared'],
});
