import { build, context } from 'esbuild';
import { rm } from 'node:fs/promises';
const watch = process.argv.includes('--watch');
await rm('dist', { recursive: true, force: true });
const common = { bundle: true, format: 'esm', target: 'es2022' };
for (const options of [
  { ...common, entryPoints: ['src/cli.ts'], outfile: 'dist/cli.js', platform: 'node' },
  { ...common, entryPoints: { client: 'src/client/index.ts' }, outdir: 'dist', platform: 'browser', splitting: true, minify: !watch },
]) {
  if (watch) await (await context(options)).watch(); else await build(options);
}
