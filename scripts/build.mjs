#!/usr/bin/env node
/** Copy the static site (site/) into dist/ for Cloudflare Workers assets. */
import { cpSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const src = join(root, 'site');
const dist = join(root, 'dist');
if (!existsSync(join(src, 'index.html'))) {
  console.error('site/index.html missing');
  process.exit(1);
}
rmSync(dist, { recursive: true, force: true });
cpSync(src, dist, { recursive: true });
console.log('Built dist/ from site/');
