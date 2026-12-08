#!/usr/bin/env node
// 微信小程序代码包体积自检：开发者工具上传上限为 2MB（源码包）。
// 用法：npm run check:size
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';

const ROOT = path.resolve(process.cwd(), 'miniprogram');
const LIMIT = 2 * 1024 * 1024;
const IGNORE = new Set(['.DS_Store', '.git', 'node_modules', 'project.private.config.json']);

async function walk(dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (IGNORE.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(full, out);
    else if (entry.isFile()) out.push({ file: path.relative(ROOT, full), size: (await stat(full)).size });
  }
  return out;
}

const files = await walk(ROOT);
const total = files.reduce((sum, f) => sum + f.size, 0);
const kb = (n) => `${(n / 1024).toFixed(1)} KB`;

console.log(`代码包总大小：${kb(total)} / ${kb(LIMIT)}（${((total / LIMIT) * 100).toFixed(1)}%）`);
console.log('\n占用最大的 10 个文件：');
for (const f of [...files].sort((a, b) => b.size - a.size).slice(0, 10)) {
  console.log(`  ${kb(f.size).padStart(10)}  ${f.file}`);
}

const images = files.filter((f) => /\.(png|jpe?g|gif|webp)$/i.test(f.file));
const imageTotal = images.reduce((sum, f) => sum + f.size, 0);
console.log(`\n图片 ${images.length} 个，合计 ${kb(imageTotal)}（占 ${((imageTotal / total) * 100).toFixed(0)}%）`);

if (total > LIMIT) {
  console.error(`\n✗ 超出上限 ${kb(total - LIMIT)}，上传会被开发者工具拒绝。先压缩图片或改用 CDN。`);
  process.exit(1);
}
console.log(`\n✓ 低于上限，剩余可用 ${kb(LIMIT - total)}。`);
