// 宿主层：设计版本命令。设计只引用数据集；复制只记录来源。
import fs from 'node:fs';
import path from 'node:path';
import {runCapability} from '../../capabilities/index.mjs';

async function call(project, capability, params) {
  return runCapability({project, capability, params});
}

function readPatchInput(project, fileArg, payloadArg) {
  if (fileArg && payloadArg !== undefined) return {file: fileArg, payload: payloadArg};
  if (!fileArg) return {payload: payloadArg};
  const cwdAbs = path.resolve(fileArg);
  if (fs.existsSync(cwdAbs)) {
    try {
      return {payload: JSON.parse(fs.readFileSync(cwdAbs, 'utf8'))};
    } catch (e) {
      throw new Error(`无法解析 payload 文件 ${fileArg}：${e.message}`);
    }
  }
  return {file: fileArg};
}

export const commands = [
  {
    name: 'design',
    group: '设计',
    usage: 'space design create|version|patch|rebase|fork|confirm|stale --project <project.json> ...',
    summary: '设计版本：新建、加版本、提交改动、跨底图套用、复制、确认、标待复核',
    async run(args, {print}) {
      const action = args.shift();
      const project = args.take('--project');
      if (!project) throw new Error('需要 --project');
      const json = args.flag('--json');
      const scheme = args.take('--scheme');

      let r;
      const uses = args.take('--uses');
      if (action === 'create') {
        r = await call(project, 'design.create', {scheme, dataset: args.take('--dataset'), uses});
      } else if (action === 'version') {
        r = await call(project, 'design.version', {scheme, note: args.take('--note') || '', uses});
      } else if (action === 'patch') {
        const input = readPatchInput(project, args.take('--file'), args.take('--payload'));
        const parentSeqRaw = args.take('--parent-seq');
        r = await call(project, 'design.patch', {
          scheme,
          ...input,
          ...(parentSeqRaw !== undefined ? {parentSeq: Number(parentSeqRaw)} : {}),
          baseDatasetHash: args.take('--base-dataset-hash'),
          basePayloadHash: args.take('--base-payload-hash'),
          note: args.take('--note')
        });
      } else if (action === 'rebase') {
        const fromSeqRaw = args.take('--from-seq');
        r = await call(project, 'design.rebase', {
          scheme,
          toDataset: args.take('--to-dataset'),
          ...(fromSeqRaw !== undefined ? {fromSeq: Number(fromSeqRaw)} : {}),
          dropRejected: args.flag('--drop-rejected'),
          dryRun: args.flag('--dry-run')
        });
      } else if (action === 'fork') {
        r = await call(project, 'design.fork', {from: args.take('--from'), scheme});
      } else if (action === 'confirm') {
        r = await call(project, 'design.confirm', {scheme, seq: Number(args.take('--seq'))});
      } else if (action === 'stale') {
        r = await call(project, 'design.stale', {scheme, seq: Number(args.take('--seq'))});
      } else {
        throw new Error('用法：space design create|version|patch|rebase|fork|confirm|stale --project <project.json>');
      }

      if (json) { print(JSON.stringify(r, null, 2)); return; }
      print(r.summary);
      const d = r.data || {};
      for (const key of ['designFile', 'versionFile']) if (d[key]) print(`  ${d[key]}`);
      if (d.forkedFrom) print(`  复制自 ${d.forkedFrom.scheme}#${d.forkedFrom.seq}（只记录来源，不建立依赖）`);
      for (const item of d.rejected || []) print(`  ✗ ${item.kind}:${item.target} — ${item.reason}`);
      return;
    }
  }
];
