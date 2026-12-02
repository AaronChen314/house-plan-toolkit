#!/usr/bin/env node
// 重型性能基准统一入口：只在明确指令或发版验收时执行，不进入日常 npm test / verify。
// 用法：npm run bench [-- list | index | graph | pick | snapshot]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {impactOf} from '../domain/graph.mjs';
import {boxSelectPlan} from '../studio/app/views/shared/pick.js';
import {runCapability} from '../capabilities/index.mjs';
import {openStore} from '../store/index.mjs';
import {writeFileAtomic} from '../store/atomic.mjs';
import {MAX_SNAPSHOT_BYTES} from '../contracts/rendering.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

async function benchIndex() {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'src/indexer/bench.mjs')], {stdio: 'inherit'});
  return r.status === 0;
}

async function benchGraph() {
  const nodes = [{id: 'n0', kind: 'dataset', status: 'confirmed'}];
  const edges = [];
  for (let i = 1; i < 1000; i++) {
    nodes.push({id: `n${i}`, kind: i % 3 === 0 ? 'design' : i % 3 === 1 ? 'model' : 'document', status: 'confirmed'});
    edges.push({src: `n${i - 1}`, dst: `n${i}`, role: 'derived'});
  }
  const samples = [];
  for (let i = 0; i < 7; i++) {
    const t0 = performance.now();
    const impact = impactOf({changed: ['n0'], edges});
    samples.push(performance.now() - t0);
    if (impact.affected.length !== 999) throw new Error(`影响节点数异常：${impact.affected.length}`);
  }
  const p50 = median(samples);
  const pass = p50 < 5;
  console.log(`图影响分析（1000 节点）：p50 ${p50.toFixed(2)}ms（阈值 < 5ms） -> ${pass ? 'PASS' : 'FAIL'}`);
  return pass;
}

async function benchPick() {
  const walls = [];
  for (let row = 0; row < 10; row += 1) {
    for (let col = 0; col < 20; col += 1) {
      const x0 = col * 1500;
      const y0 = row * 1000;
      const id = `W-${row}-${col}`;
      walls.push({
        handle: id,
        id,
        label: `隔墙 ${id}`,
        polygon: {
          outer: [[x0, y0], [x0 + 1000, y0], [x0 + 1000, y0 + 120], [x0, y0 + 120], [x0, y0]],
          holes: []
        }
      });
    }
  }
  const floorModel = {id: 'ground', walls, columns: [], doors: [], windowOpenings: [], furniture: [], rooms: []};
  const t0 = performance.now();
  const contain = boxSelectPlan({boxMm: [-50, -50, 1800, 300], floorModel});
  const containMs = performance.now() - t0;
  const t1 = performance.now();
  const intersect = boxSelectPlan({boxMm: [1800, -50, -50, 300], floorModel});
  const intersectMs = performance.now() - t1;
  if (contain.items.length !== 1 || intersect.items.length !== 2) {
    throw new Error(`框选结果异常：contain=${contain.items.length}, intersect=${intersect.items.length}`);
  }
  const pass = containMs < 25 && intersectMs < 25;
  console.log(`平面框选（200 面墙）：contain ${containMs.toFixed(2)}ms / intersect ${intersectMs.toFixed(2)}ms（阈值 < 25ms） -> ${pass ? 'PASS' : 'FAIL'}`);
  return pass;
}

async function benchSnapshot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'space-bench-snap-'));
  const file = path.join(dir, 'project.json');
  try {
    writeFileAtomic(file, JSON.stringify({schema: 'space-project/v1', id: 'bench-snap', output: 'output'}, null, 2));
    writeFileAtomic(path.join(dir, 'output/cad/source-a.json'), JSON.stringify({
      schema: 'cad-source/v1',
      source: {file: 'plan.dxf'},
      entities: [{id: 'E1', handle: 'H1', type: 'LINE', layer: 'WALL', points: [[0, 0], [5000, 0]]}],
      issues: []
    }));
    await runCapability({project: file, capability: 'dataset.build', params: {source: 'output/cad/source-a.json', id: 'd1', confirm: true}});
    await runCapability({project: file, capability: 'design.create', params: {scheme: 'a', dataset: 'd1'}});
    await runCapability({project: file, capability: 'design.confirm', params: {scheme: 'a', seq: 1}});
    const modelFile = path.join(dir, 'data/datasets/d1/model.json');
    const big = JSON.parse(fs.readFileSync(modelFile, 'utf8'));
    big.filler = 'x'.repeat(MAX_SNAPSHOT_BYTES);
    writeFileAtomic(modelFile, JSON.stringify(big));
    openStore(file).rebuild({op: 'bench.big-model'});

    const t0 = performance.now();
    let rejected = false;
    try {
      await runCapability({project: file, capability: 'deliver.snapshot', params: {scheme: 'a', seq: 1}});
    } catch (e) {
      rejected = e.code === 'E_DATA_RULE';
    }
    const ms = performance.now() - t0;
    console.log(`快照上限压测（40MB 载荷拒收）：${ms.toFixed(1)}ms · rejected=${rejected} -> ${rejected ? 'PASS' : 'FAIL'}`);
    return rejected;
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
}

const BENCHMARKS = {
  index: {desc: '五万图元 SQLite R-tree 建库与 5000 条包围盒查询基准', run: benchIndex},
  graph: {desc: '1000 节点派生图影响分析基准', run: benchGraph},
  pick: {desc: '200 面墙 2D 框选基准', run: benchPick},
  snapshot: {desc: '40MB 快照超限压测', run: benchSnapshot}
};

async function main() {
  const args = process.argv.slice(2).filter(a => a !== '--');
  if (args.includes('list') || args.includes('--list') || args.includes('-l')) {
    for (const [name, entry] of Object.entries(BENCHMARKS)) console.log(`${name}\t${entry.desc}`);
    return;
  }
  const names = args.length ? args : Object.keys(BENCHMARKS);
  for (const name of names) {
    if (!BENCHMARKS[name]) {
      console.error(`未知基准：${name}（可用：${Object.keys(BENCHMARKS).join(', ')}）`);
      process.exitCode = 1;
      return;
    }
  }
  let ok = true;
  for (const name of names) {
    const passed = await BENCHMARKS[name].run();
    if (!passed) ok = false;
  }
  if (!ok) process.exitCode = 1;
}

main().catch(e => {
  console.error('基准执行失败：' + e.message);
  process.exitCode = 1;
});
