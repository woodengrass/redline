import { build, context } from 'esbuild';
import { rm } from 'node:fs/promises';
const watch = process.argv.includes('--watch');
await rm('dist', { recursive: true, force: true });
for (const [name, entry, platform] of [['cli', 'src/cli.ts', 'node'], ['client', 'src/client/ci-proof-missing.ts', 'browser']]) {
  const options = { entryPoints: [entry], outfile: `dist/${name}.js`, bundle: true, format: 'esm', platform, target: 'es2022', minify: platform === 'browser' && !watch };
  if (watch) await (await context(options)).watch(); else await build(options);
}
