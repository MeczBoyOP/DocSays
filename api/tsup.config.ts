import { defineConfig } from 'tsup';

export default defineConfig({
  // Named entries keep both bundles directly in dist/, next to their shared chunks.
  entry: { server: 'src/server.ts', migrate: 'src/db/migrate-cli.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  // The shared package ships TypeScript source; compile it into the bundle.
  noExternal: ['@docsays/shared'],
});
