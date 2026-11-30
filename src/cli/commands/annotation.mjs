// 宿主层：标注与确认。写操作走 annotation.* 能力；list / queue 只读。
import fs from 'node:fs';
import {runCapability} from '../../capabilities/index.mjs';
import {openStore} from '../../store/index.mjs';

function readJsonArg(args, {inline = '--items', file = '--file'} = {}) {
  const path = args.take(file);
  if (path) {
    if (!fs.existsSync(path)) throw new Error(`文件不存在：${path}`);
    return JSON.parse(fs.readFileSync(path, 'utf8'));
  }
  const text = args.take(inline);
  if (!text) throw new Error(`需要 ${file} <json 文件> 或 ${inline} <JSON>`);
  return JSON.parse(text);
}

export const commands = [
  {
    name: 'annotation',
    group: '数据',
    usage: 'space annotation confirm|list|assign|mark|queue --project <project.json> --dataset <id> ...',
    summary: '逐项确认、批量指派构件类别、圈标记待办、未识别清单',
    async run(args, {print}) {
      const action = args.shift();
      const project = args.take('--project');
      if (!project) throw new Error('需要 --project');
      const dataset = args.take('--dataset');
      if (!dataset) throw new Error('需要 --dataset');
      const json = args.flag('--json');
      const actor = args.take('--actor') || process.env.SPACE_ACTOR;
      const dryRun = args.flag('--dry-run');

      if (action === 'confirm') {
        const r = await runCapability({
          project,
          capability: 'annotation.confirm',
          params: {
            dataset,
            object: args.take('--object'),
            field: args.take('--field'),
            value: args.take('--value'),
            invalid: args.flag('--invalid'),
            basis: args.take('--basis'),
            actor
          }
        });
        if (json) { print(JSON.stringify(r, null, 2)); return; }
        print(r.summary);
        if (r.data?.unchanged) print('  （内容未变，未写入）');
        return;
      }

      if (action === 'assign') {
        // 批量指派：一次写一条 components.json 记录，源索引变了会被拒（张冠李戴保护）。
        const assignments = readJsonArg(args, {inline: '--items', file: '--file'});
        const basis = args.take('--basis');
        if (!basis) throw new Error('指派类别必须写 --basis（图纸位置 / 图元范围 / 测量）');
        const r = await runCapability({
          project, capability: 'annotation.assign',
          params: {dataset, assignments, basis, actor, provenance: args.take('--provenance') || 'manual', dryRun}
        });
        if (json) { print(JSON.stringify(r, null, 2)); return; }
        print(r.summary);
        for (const o of r.outputs || []) print(`  ${o.path}`);
        return;
      }

      if (action === 'mark') {
        const step = args.shift() || 'add';
        if (!['add', 'resolve', 'dismiss', 'reopen'].includes(step)) throw new Error('用法：space annotation mark add|resolve|dismiss|reopen --file <marks.json>');
        const marks = readJsonArg(args, {inline: '--marks', file: '--file'});
        const basis = args.take('--basis');
        const note = args.take('--note') || '';
        if ((step === 'resolve' || step === 'dismiss') && !basis) throw new Error('解决 / 忽略标记必须写 --basis');
        if (step === 'add' && !basis && !note) throw new Error('新增标记至少写 --note 或 --basis（图上位置）');
        const r = await runCapability({
          project, capability: 'annotation.mark',
          params: {dataset, action: step, marks, actor, basis: basis || '', note, dryRun}
        });
        if (json) { print(JSON.stringify(r, null, 2)); return; }
        print(r.summary);
        for (const o of r.outputs || []) print(`  ${o.path}`);
        return;
      }

      if (action === 'queue') {
        const r = await runCapability({
          project, capability: 'annotation.queue',
          params: {dataset, floor: args.take('--floor'), limit: args.take('--limit')}
        });
        if (json) { print(JSON.stringify(r.data, null, 2)); return; }
        print(r.summary);
        for (const item of r.data.items || []) {
          const where = item.bbox ? `@${item.bbox.map(v => Math.round(v)).join(',')}` : '';
          print(`  [${item.source}] ${item.id} ${where} ${item.reason}${item.handles?.length ? ` · ${item.handles.slice(0, 4).join(', ')}` : ''}`);
        }
        if (r.data.available === false && r.data.reason) print(`  注意：${r.data.reason}`);
        return;
      }

      if (action === 'list') {
        const store = openStore(project);
        const rel = `data/datasets/${dataset}/dataset.json`;
        if (!store.exists(rel)) throw new Error(`数据集不存在：${dataset}（${rel}）`);
        const record = store.readJson(rel);
        if (json) { print(JSON.stringify(record, null, 2)); return; }
        const confirmed = new Map((record.confirmations || []).map(c => [`${c.object}::${c.field}`, c]));
        print(`${dataset} · 状态 ${record.status} · 确认 ${confirmed.size} 条 · 假设 ${(record.assumptions || []).length} 条`);
        if (record.assumptions?.length) {
          print('\n待确认（预览依据）');
          for (const a of record.assumptions) {
            const key = `${a.object}::${a.field}`;
            const done = confirmed.get(key);
            print(`  ${a.object}.${a.field} = ${a.value}${done ? `（已确认 ${done.value ?? '无效'}）` : ''}`);
          }
        }
        if (confirmed.size) {
          print('\n已确认');
          for (const c of confirmed.values()) {
            print(`  ${c.object}.${c.field} = ${c.invalid ? '（判为无效）' : c.value} · ${c.basis} · ${c.at} · ${c.actor || ''}`);
          }
        }
        return;
      }

      throw new Error('用法：space annotation confirm|list|assign|mark|queue --project <project.json> --dataset <id> ...');
    }
  }
];
