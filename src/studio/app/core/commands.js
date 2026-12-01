// 设计工作台：声明式 UI 动作 → 能力映射与等价 CLI 命令生成（纯函数，零 DOM 依赖）。

const SHELL_SAFE = /^[A-Za-z0-9._/:@%+=,-]+$/;

function quoteArg(value) {
  const str = String(value ?? '');
  if (!str.length) return "''";
  if (SHELL_SAFE.test(str)) return str;
  return `'${str.replace(/'/g, "'\\''")}'`;
}

function pushFlag(parts, flag, value) {
  if (value === undefined || value === null || value === '') return;
  parts.push(flag, quoteArg(value));
}

function pushBool(parts, flag, enabled) {
  if (enabled) parts.push(flag);
}

export const UI_COMMANDS = {
  'design.create': {
    capability: 'design.create',
    label: '新建设计方案',
    requiresBasis: false,
    buildParams: ({scheme, dataset, note} = {}) => ({
      scheme,
      dataset,
      ...(note ? {note} : {})
    })
  },
  'design.patch': {
    capability: 'design.patch',
    label: '存为新一稿',
    requiresBasis: false,
    buildParams: ({scheme, payload, file, parentSeq, baseDatasetHash, basePayloadHash, note} = {}) => ({
      scheme,
      ...(payload !== undefined ? {payload} : {}),
      ...(file ? {file} : {}),
      ...(Number.isInteger(parentSeq) ? {parentSeq} : {}),
      ...(baseDatasetHash ? {baseDatasetHash} : {}),
      ...(basePayloadHash ? {basePayloadHash} : {}),
      ...(note ? {note} : {})
    })
  },
  'design.fork': {
    capability: 'design.fork',
    label: '复制新方案',
    requiresBasis: false,
    buildParams: ({from, scheme, seq, note} = {}) => ({
      from,
      scheme,
      ...(Number.isInteger(seq) ? {seq} : {}),
      ...(note ? {note} : {})
    })
  },
  'design.confirm': {
    capability: 'design.confirm',
    label: '设为定稿',
    requiresBasis: false,
    buildParams: ({scheme, seq} = {}) => ({
      scheme,
      ...(Number.isInteger(seq) ? {seq} : {})
    })
  },
  'design.rebase': {
    capability: 'design.rebase',
    label: '套用最新实测底图',
    requiresBasis: false,
    buildParams: ({scheme, toDataset, fromSeq, dropRejected = false, dryRun = false} = {}) => ({
      scheme,
      toDataset,
      ...(Number.isInteger(fromSeq) ? {fromSeq} : {}),
      ...(dropRejected ? {dropRejected: true} : {}),
      ...(dryRun ? {dryRun: true} : {})
    })
  },
  'program.check': {
    capability: 'program.check',
    label: '执行空间校验',
    requiresBasis: false,
    buildParams: ({scheme, seq} = {}) => ({
      ...(scheme ? {scheme} : {}),
      ...(Number.isInteger(seq) ? {seq} : {})
    })
  },
  'doc.render': {
    capability: 'doc.wall-demolition',
    label: '生成拆改施工图',
    requiresBasis: false,
    buildParams: ({scheme, seq, force = false} = {}) => ({
      scheme,
      ...(Number.isInteger(seq) ? {seq} : {}),
      ...(force ? {force: true} : {})
    })
  },
  'doc.wall-demolition': {
    capability: 'doc.wall-demolition',
    label: '生成拆改施工图',
    requiresBasis: false,
    buildParams: ({scheme, seq, force = false} = {}) => ({
      scheme,
      ...(Number.isInteger(seq) ? {seq} : {}),
      ...(force ? {force: true} : {})
    })
  },
  'doc.check': {
    capability: 'doc.check',
    label: '复核交付清单',
    requiresBasis: false,
    buildParams: () => ({})
  },
  'render.colorplan': {
    capability: 'render.colorplan',
    label: '生成彩平图',
    requiresBasis: false,
    buildParams: ({scheme, seq, force = false} = {}) => ({
      scheme,
      ...(Number.isInteger(seq) ? {seq} : {}),
      ...(force ? {force: true} : {})
    })
  },
  'bundle.export': {
    capability: 'bundle.export',
    label: '导出离线交付包',
    requiresBasis: false,
    buildParams: ({scheme, seq, name = '交付'} = {}) => ({
      scheme,
      ...(Number.isInteger(seq) ? {seq} : {}),
      name
    })
  },
  'deliver.snapshot': {
    capability: 'deliver.snapshot',
    label: '导出单网页快照',
    requiresBasis: false,
    buildParams: ({scheme, seq, name = '交付'} = {}) => ({
      scheme,
      ...(Number.isInteger(seq) ? {seq} : {}),
      name
    })
  },
  'annotation.confirm': {
    capability: 'annotation.confirm',
    label: '确认房况参数',
    requiresBasis: true,
    buildParams: ({dataset, id, value, basis, invalid = false} = {}) => ({
      dataset,
      id,
      ...(value !== undefined ? {value} : {}),
      ...(basis ? {basis} : {}),
      ...(invalid ? {invalid: true} : {})
    })
  }
};

export function resolveCommand(actionId, ctx = {}) {
  const spec = UI_COMMANDS[actionId];
  if (!spec) return null;
  return {
    actionId,
    capability: spec.capability,
    label: spec.label,
    requiresBasis: spec.requiresBasis,
    params: spec.buildParams(ctx)
  };
}

export function cliRecipeFor(ctx = {}) {
  const {
    action,
    project = '<project.json>',
    scheme,
    seq,
    dataset,
    toDataset,
    from,
    file = 'payload.json',
    name = '交付',
    note,
    parentSeq,
    fromSeq,
    baseDatasetHash,
    basePayloadHash,
    dryRun = false,
    dropRejected = false,
    force = false
  } = ctx || {};

  const resolvedAction = action || (scheme ? 'program.check' : 'doctor');
  const parts = ['space'];

  switch (resolvedAction) {
    case 'design.create':
      parts.push('design', 'create');
      pushFlag(parts, '--project', project);
      pushFlag(parts, '--scheme', scheme);
      pushFlag(parts, '--dataset', dataset);
      pushFlag(parts, '--note', note);
      return parts.join(' ');

    case 'design.patch':
      parts.push('design', 'patch');
      pushFlag(parts, '--project', project);
      pushFlag(parts, '--scheme', scheme);
      pushFlag(parts, '--file', file);
      pushFlag(parts, '--parent-seq', parentSeq);
      pushFlag(parts, '--base-dataset-hash', baseDatasetHash);
      pushFlag(parts, '--base-payload-hash', basePayloadHash);
      pushFlag(parts, '--note', note);
      return parts.join(' ');

    case 'design.fork':
      parts.push('design', 'fork');
      pushFlag(parts, '--project', project);
      pushFlag(parts, '--from', from);
      pushFlag(parts, '--scheme', scheme);
      pushFlag(parts, '--seq', seq);
      pushFlag(parts, '--note', note);
      return parts.join(' ');

    case 'design.confirm':
      parts.push('design', 'confirm');
      pushFlag(parts, '--project', project);
      pushFlag(parts, '--scheme', scheme);
      pushFlag(parts, '--seq', seq);
      return parts.join(' ');

    case 'design.rebase':
      parts.push('design', 'rebase');
      pushFlag(parts, '--project', project);
      pushFlag(parts, '--scheme', scheme);
      pushFlag(parts, '--to-dataset', toDataset);
      pushFlag(parts, '--from-seq', fromSeq);
      pushBool(parts, '--drop-rejected', dropRejected);
      pushBool(parts, '--dry-run', dryRun);
      return parts.join(' ');

    case 'program.check':
      parts.push('program', 'check');
      pushFlag(parts, '--project', project);
      pushFlag(parts, '--scheme', scheme);
      pushFlag(parts, '--seq', seq);
      return parts.join(' ');

    case 'doc.render':
    case 'doc.wall-demolition':
      parts.push('doc', 'render');
      pushFlag(parts, '--project', project);
      pushFlag(parts, '--scheme', scheme);
      pushFlag(parts, '--seq', seq);
      pushBool(parts, '--force', force);
      return parts.join(' ');

    case 'doc.check':
      parts.push('doc', 'check');
      pushFlag(parts, '--project', project);
      return parts.join(' ');

    case 'render.colorplan':
      parts.push('render', 'colorplan');
      pushFlag(parts, '--project', project);
      pushFlag(parts, '--scheme', scheme);
      pushFlag(parts, '--seq', seq);
      pushBool(parts, '--force', force);
      return parts.join(' ');

    case 'bundle.export':
      parts.push('bundle', 'export');
      pushFlag(parts, '--project', project);
      pushFlag(parts, '--scheme', scheme);
      pushFlag(parts, '--seq', seq);
      pushFlag(parts, '--name', name);
      return parts.join(' ');

    case 'deliver.snapshot':
      parts.push('deliver', 'snapshot');
      pushFlag(parts, '--project', project);
      pushFlag(parts, '--scheme', scheme);
      pushFlag(parts, '--seq', seq);
      pushFlag(parts, '--name', name);
      return parts.join(' ');

    case 'annotation.list':
      parts.push('annotation', 'list');
      pushFlag(parts, '--project', project);
      pushFlag(parts, '--dataset', dataset);
      return parts.join(' ');

    case 'doctor':
    default:
      return 'space doctor';
  }
}

export function cliRecipesForVersion({project, scheme, seq, dataset, toDataset} = {}) {
  const base = {project, scheme, seq, dataset};
  return {
    check: cliRecipeFor({...base, action: 'program.check'}),
    patch: cliRecipeFor({...base, action: 'design.patch'}),
    confirm: cliRecipeFor({...base, action: 'design.confirm'}),
    docRender: cliRecipeFor({...base, action: 'doc.render'}),
    colorplan: cliRecipeFor({...base, action: 'render.colorplan'}),
    bundle: cliRecipeFor({...base, action: 'bundle.export'}),
    snapshot: cliRecipeFor({...base, action: 'deliver.snapshot'}),
    ...(toDataset ? {rebase: cliRecipeFor({...base, action: 'design.rebase', toDataset, dryRun: true})} : {})
  };
}
