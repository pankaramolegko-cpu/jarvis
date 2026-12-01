import * as esbuild from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';

const watch = process.argv.includes('--watch');
const root = path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');
const out = path.join(root, 'dist');

const common = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  sourcemap: watch ? 'inline' : false,
  minify: !watch,
  external: ['electron'],
  logLevel: 'info',
};

const configs = [
  {
    ...common,
    entryPoints: [path.join(root, 'src/main/index.ts')],
    outfile: path.join(out, 'main.js'),
    format: 'cjs',
  },
  {
    ...common,
    entryPoints: [path.join(root, 'src/preload/index.ts')],
    outfile: path.join(out, 'preload.js'),
    format: 'cjs',
  },
  {
    ...common,
    entryPoints: [path.join(root, 'src/renderer/app.ts')],
    outfile: path.join(out, 'renderer/app.js'),
    format: 'iife',
    platform: 'browser',
    external: [],
    target: 'chrome120',
    minify: false,
  },
  {
    ...common,
    entryPoints: [path.join(root, 'src/renderer/mini.ts')],
    outfile: path.join(out, 'renderer/mini.js'),
    format: 'iife',
    platform: 'browser',
    external: [],
    target: 'chrome120',
    minify: false,
  },
];

async function copyStatic() {
  await mkdir(path.join(out, 'renderer'), { recursive: true });
  for (const f of ['index.html', 'styles.css', 'dashboard.css', 'audio-worklet.js', 'mini.html', 'mini.css']) {
    await cp(path.join(root, 'src/renderer', f), path.join(out, 'renderer', f));
  }
}

await rm(out, { recursive: true, force: true });
await copyStatic();

if (watch) {
  for (const cfg of configs) {
    const ctx = await esbuild.context(cfg);
    await ctx.watch();
  }
  console.log('[build] watching...');
} else {
  await Promise.all(configs.map((cfg) => esbuild.build(cfg)));
  console.log('[build] done ->', out);
}
