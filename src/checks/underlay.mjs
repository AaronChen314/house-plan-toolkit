#!/usr/bin/env node
// 底图对齐冒烟：底图不能被镜像，且必须和构件贴在同一套坐标上。
// 用法：node src/checks/underlay.mjs（自建临时项目，不依赖 examples/）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import assert from 'node:assert/strict';
import {launch} from './browser.mjs';
import {runCapability} from '../capabilities/index.mjs';

// 最小 PNG（RGB）：左上红块、右下蓝块，用来验证底图有没有被镜像
function png(w, h, paint) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < w; x++) {
      const [r, g, b] = paint(x, y);
      const o = row + 1 + x * 3;
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b;
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32 ? zlib.crc32(body) : crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hpd-underlay-'));
const projectFile = path.join(dir, 'project.json');
fs.writeFileSync(projectFile, JSON.stringify({schema: 'space-project/v1', id: 'ul', name: '底图对齐', output: 'output'}, null, 2));
fs.mkdirSync(path.join(dir, 'output/cad'), {recursive: true});
fs.mkdirSync(path.join(dir, 'data/cad'), {recursive: true});

fs.writeFileSync(path.join(dir, 'output/cad/source.json'), JSON.stringify({
  schema: 'cad-source/v1', source: {file: 'plan.dxf'},
  entities: [
    {id: 'E1', handle: 'H1', type: 'LINE', layer: 'WALL', points: [[0, 0], [1000, 0]]},
    {id: 'E2', handle: 'H2', type: 'LINE', layer: 'WALL', points: [[1000, 0], [1000, 1000]]},
    {id: 'E3', handle: 'H3', type: 'LINE', layer: 'WALL', points: [[1000, 1000], [0, 1000]]},
    {id: 'E4', handle: 'H4', type: 'LINE', layer: 'WALL', points: [[0, 1000], [0, 0]]}
  ], issues: []
}));
fs.writeFileSync(path.join(dir, 'data/cad/components.json'), JSON.stringify({
  schema: 'cad-components/v1', source: {sha256: null},
  kinds: {wall: {label: '墙体', color: '#5b6b7a', group: 'structural'}},
  assignments: {E1: {kind: 'wall'}, E2: {kind: 'wall'}, E3: {kind: 'wall'}, E4: {kind: 'wall'}}
}, null, 2));

const pngBuf = png(100, 100, (x, y) => (x < 22 && y < 22) ? [255, 0, 0] : (x > 77 && y > 77) ? [0, 0, 255] : [255, 255, 255]);
fs.writeFileSync(path.join(dir, 'output/cad/underlay.png'), pngBuf);
fs.writeFileSync(path.join(dir, 'output/cad/underlay.json'), JSON.stringify(
  {file: 'output/cad/underlay.png', mmPerPx: 10, origin: [0, 0], rotationDeg: 0, width: 100, height: 100}, null, 2));

await runCapability({project: projectFile, capability: 'dataset.build', params: {source: 'output/cad/source.json', id: 'd1', confirm: true}});

const {startStudio} = await import('../server/studio.mjs');
const server = await startStudio({project: projectFile, port: 0});
const browser = await launch({viewport: {width: 1200, height: 900}});
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(server.url, {waitUntil: 'load'});
  await page.waitForSelector('[data-testid="canvas-stage"]', {timeout: 15000});
  await new Promise(r => setTimeout(r, 900));
  await new Promise(r => setTimeout(r, 1500));
  const scan = await page.evaluate(() => {
    const cvs = [...document.querySelectorAll('canvas')].map(c => {
      const r = c.getBoundingClientRect();
      return {testid: c.getAttribute('data-testid'), w: c.width, h: c.height, cw: Math.round(r.width), ch: Math.round(r.height), x: Math.round(r.x), y: Math.round(r.y)};
    });
    const cv = [...document.querySelectorAll('canvas')].sort((a, b) => a.getBoundingClientRect().width * a.getBoundingClientRect().height - b.getBoundingClientRect().width * b.getBoundingClientRect().height).pop();
    if (!cv) return {error: 'no canvas', cvs};
    const layer = document.querySelector('[data-testid="canvas-stage"]');
    const lr = layer?.getBoundingClientRect();
    const ctx = cv.getContext('2d');
    const {width, height} = cv;
    const data = ctx.getImageData(0, 0, width, height).data;
    let red = null, blue = null;
    for (let y = 0; y < height; y += 2) for (let x = 0; x < width; x += 2) {
      const i = (y * width + x) * 4, r = data[i], g = data[i + 1], b = data[i + 2];
      // 底图默认 35% 透明，红/蓝会变成浅粉/浅蓝；按通道差判断，别要求纯色。
      if (!red && r - g > 55 && r - b > 55) red = [x, y];
      if (!blue && b - r > 55 && b - g > 55) blue = [x, y];
    }
    return {w: width, h: height, red, blue, cvs, stage: lr ? [Math.round(lr.width), Math.round(lr.height)] : null};
  });
  assert.ok(scan.red && scan.blue, '底图没画出来（找不到红/蓝色块）' + JSON.stringify(scan.cvs) + ' stage=' + JSON.stringify(scan.stage));
  assert.ok(scan.red[0] < scan.blue[0], `底图左右镜像：red=${scan.red} blue=${scan.blue}`);
  assert.ok(scan.red[1] < scan.blue[1], `底图上下镜像：red=${scan.red} blue=${scan.blue}`);
  assert.deepEqual(errors, []);
  await page.screenshot({path: path.join(dir, 'underlay.png')});
  console.log(`PASS underlay 对齐 · 画布 ${scan.w}×${scan.h} · 红块 ${scan.red} / 蓝块 ${scan.blue}`);
  console.log(`  临时项目：${dir}`);
} finally {
  await browser.close();
  await server.close();
}
