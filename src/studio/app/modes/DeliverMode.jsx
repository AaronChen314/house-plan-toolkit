// 设计工作台：出图交付模式——两栏宽敞清点看板。
// 左：对外交付前三项达标核对 + 缺项一键跳去修 + 导出离线交付包 / 单网页预览；
// 右：本次交付包含的成果清单。门禁结论一律读服务端 /api/design 的 gate，界面不自算结论。
import {h, Fragment} from 'preact';
import {useState} from 'preact/hooks';
import {statusLabel, versionLabel} from '../core/copy.js';

// 交付看板只讲大白话：服务端 blocker 文本里的方案 id、版本号与状态枚举一律不外露。
const STATUS_PLAIN = {
  draft: '推敲中',
  confirmed: '已定稿',
  stale: '底图有变·待核对',
  superseded: '历史旧稿',
  unknown: '待核实'
};

const DOC_KIND_PLAIN = {
  'wall-demolition': '拆改施工图',
  colorplan: '彩色平面图',
  mep: '水电点位图',
  furniture: '定制家具图'
};

// 去掉「scheme-a#002」「（当前状态：draft）」「confirmed」这类内部写法。
function scrubInternal(text) {
  return String(text || '')
    .replace(/[A-Za-z][\w.-]*#\d+\s*/g, '')
    .replace(/[（(]\s*当前状态\s*[:：][^）)]*[）)]/g, '')
    .replace(/当前状态\s*[:：]?\s*[A-Za-z_-]+/g, '')
    .replace(/\b(draft|confirmed|stale|superseded|unknown)\b/gi, match => STATUS_PLAIN[match.toLowerCase()] || '')
    .replace(/\bscheme-[A-Za-z0-9_-]+\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function stripHandles(text) {
  return String(text || '').replace(/\b(?:D-W|D-F|D-D|H|D|W|R|F|C)\d{1,3}\b/g, '相关构件').trim();
}

// 按服务端给出的几类阻断原因翻成设计师能直接读懂的一句话。
function plainBlocker(blocker) {
  const text = String(blocker?.message || '');
  if (!text) return '本稿还有未满足的交付前条件';
  if (/尚未定版|未定版/.test(text)) return '本稿还没设为定稿；定稿后才能打包对外交付';
  if (/不允许转为|状态.*不允许/.test(text)) return '本稿当前状态不能直接定稿，先处理检查项';
  const stale = /交付图\s*([\w-]+)\s*已过期/.exec(text);
  if (stale) return `${DOC_KIND_PLAIN[stale[1]] || '配套图纸'}还没更新到本稿，重新生成一次即可`;
  if (/承重属性尚未核实/.test(text)) return '有墙体的承重性质还没核实，先到原始房况里逐项确认';
  if (/承重墙|外墙/.test(text)) return '承重墙与建筑外墙不能拆改，回方案里恢复保留';
  if (/净宽|通行|门洞/.test(text)) return '有门洞或过道净尺寸不足，回方案里调整';
  if (/未找到|不存在|已被上游|已变化|移除/.test(text)) return '有构件在最新底图里已经变化，需要在最新底图上重新指派';
  const cleaned = stripHandles(scrubInternal(text));
  // 兜底：中文说明直接用；剩下大片英文（多半是没预料到的服务端措辞）宁可给通用一句。
  const latinWords = (cleaned.match(/[A-Za-z]{2,}/g) || []).length;
  if (!cleaned || latinWords >= 2) return '本稿还有未满足的交付前条件，可在「检查」里看具体位置';
  return cleaned;
}

function findOutput(outputs, category, pattern) {
  return (Array.isArray(outputs) ? outputs : []).find(item => (
    item?.category === category && (!pattern || pattern.test(String(item?.kind ?? '')))
  )) || null;
}

function datasetName(datasets, datasetId) {
  const list = Array.isArray(datasets) ? datasets : [];
  const index = list.findIndex(item => item?.id === datasetId);
  if (index < 0) return '原始房况底图';
  if (index === 0) return '初版竣工图';
  if (list[index]?.sourcesCount) return '现场复测底图';
  return `第 ${index + 1} 版房况底图`;
}

function outputStatus(output) {
  if (!output) return '未生成';
  if (output.status === 'stale') return '待更新';
  return '已同步';
}

export function DeliverMode({
  state,
  view,
  actions,
  busy = '',
  floors = [],
  datasets = null
}) {
  const [exporting, setExporting] = useState('');
  const version = state.remote?.design?.version || view.version || null;
  const checks = state.remote?.design?.checks || null;
  const gate = state.remote?.design?.gate || null;
  const outputs = state.remote?.design?.outputs || [];
  const allDatasets = datasets || state.remote?.designs?.datasets || [];

  const confirmed = (version?.status || view.status) === 'confirmed';
  const checksOk = checks?.passed === true;
  const errorIssues = (checks?.issues || []).filter(item => item?.severity === 'error');
  const docOutput = findOutput(outputs, 'doc');
  const colorplanOutput = findOutput(outputs, 'render', /colorplan/i);
  const bundleOutput = findOutput(outputs, 'bundle');
  const snapshotOutput = findOutput(outputs, 'snapshot');
  const docsSynced = Boolean(docOutput && docOutput.status !== 'stale')
    && Boolean(colorplanOutput && colorplanOutput.status !== 'stale');
  const allPass = gate ? gate.deliverable === true : (confirmed && checksOk && docsSynced);

  const scheme = view.schemeId || state.route?.scheme;
  const seq = version?.seq ?? view.seq;

  const runDeliver = async (capability, label) => {
    if (!scheme || !Number.isInteger(seq)) return;
    setExporting(label);
    await actions.perform(capability, {scheme, seq, name: '交付'}, {label});
    setExporting('');
    await actions.refresh();
  };

  const gateRows = [
    {
      id: 'confirm',
      ok: confirmed,
      title: '当前方案已设为定稿',
      desc: confirmed
        ? `当前状态：${statusLabel('confirmed')}，对外图纸以本稿为准`
        : `当前状态：${statusLabel(version?.status || view.status)}，推敲中的草稿仅用于内部讨论`,
      action: confirmed ? null : {label: '设为定稿', run: () => actions.confirmVersion()}
    },
    {
      id: 'checks',
      ok: checksOk,
      title: '无拆改安全与通行尺寸问题',
      desc: checksOk
        ? '承重墙保护、改造说明与门洞通行检查均已通过'
        : (errorIssues[0]?.message ? scrubInternal(errorIssues[0].message) : '还有未通过的检查项，需要先回到方案里处理'),
      action: checksOk ? null : {label: '回方案修改', run: () => actions.setMode('design')}
    },
    {
      id: 'docs',
      ok: docsSynced,
      title: '配套图纸已更新到本稿',
      desc: docsSynced
        ? '拆改施工图与彩色平面图都与本稿一致'
        : '拆改施工图或彩色平面图还没有更新到本稿，需要重新生成一次',
      action: docsSynced ? null : {label: '一键更新图纸', run: () => actions.setGalleryTab('sheet')}
    }
  ];

  return (
    <section class="stage-col">
      <div class="stage-bar">
        <div class="stage-bar-left">
          <strong class="stage-title">
            出图交付清点 · {view.scheme ? `方案 ${schemeLetter(view.schemes, scheme)}` : '当前方案'}（{versionLabel(seq)}）
          </strong>
          <span class={`tag ${version?.status || view.status}`}>{statusLabel(version?.status || view.status)}</span>
        </div>
        <div class="stage-bar-right">
          {floors.length > 1 && (
            <select
              class="chip-ctrl"
              value={state.route?.floor || ''}
              onChange={(e) => actions.setFloor(e.currentTarget.value || null)}
              aria-label="选择楼层"
            >
              {floors.map(floor => (
                <option key={floor.id} value={floor.id}>{floor.name || floor.id}</option>
              ))}
            </select>
          )}
          <span class={`tag ${allPass ? 'confirmed' : 'stale'}`}>{allPass ? '已达标' : '尚有缺项'}</span>
        </div>
      </div>

      <div class="deliver-board">
        <div class="deliver-grid">
          <div class="gate-card">
            <div class="sec-title">
              <span class="gate-title">对外交付前清点（全部达标后可打包）</span>
              <span class={`tag ${allPass ? 'confirmed' : 'stale'}`}>{allPass ? '已达标' : '尚有缺项'}</span>
            </div>

            {gateRows.map((row, index) => (
              <div key={row.id} class="gate-row">
                <span class={`gate-dot ${row.ok ? 'ok' : 'no'}`}>{row.ok ? '✓' : index + 1}</span>
                <div class="gate-main">
                  <div class="gate-row-title">{row.title}</div>
                  <div class="gate-row-desc">{row.desc}</div>
                </div>
                {row.action && (
                  <button
                    class="btn sm"
                    type="button"
                    data-testid={`gate-fix-${row.id}`}
                    disabled={Boolean(busy)}
                    onClick={row.action.run}
                  >
                    {row.action.label}
                  </button>
                )}
              </div>
            ))}

            <div class="gate-actions">
              <button
                class="btn ok"
                type="button"
                data-testid="export-bundle"
                disabled={!allPass || Boolean(busy)}
                title={allPass ? '导出离线可双击打开的交付包' : '三项清点全部达标后才能打包'}
                onClick={() => runDeliver('bundle.export', '导出离线交付包')}
              >
                {exporting === '导出离线交付包' ? '正在打包…' : '导出离线交付包'}
              </button>
              <button
                class="btn"
                type="button"
                data-testid="export-snapshot"
                disabled={!allPass || Boolean(busy)}
                onClick={() => runDeliver('deliver.snapshot', '生成单网页预览')}
              >
                {exporting === '生成单网页预览' ? '正在生成…' : '生成单网页预览'}
              </button>
            </div>

            {gate && Array.isArray(gate.blockers) && gate.blockers.length > 0 && (
              <div class="gate-blockers" data-testid="gate-blockers">
                {[...new Set(gate.blockers.map(plainBlocker))].slice(0, 4).map((line, index) => (
                  <div key={`${index}-${line}`} class="gate-blocker">· {line}</div>
                ))}
              </div>
            )}
          </div>

          <div class="gate-card">
            <div class="sec-title"><span class="gate-title">包含的交付成果清单</span></div>
            <table class="data-tb">
              <thead>
                <tr><th>成果名称</th><th>对应稿次</th><th>状态</th></tr>
              </thead>
              <tbody>
                <tr>
                  <td>原始房况底图（{datasetName(allDatasets, view.datasetId)}）</td>
                  <td>基准底图</td>
                  <td><span class="tag confirmed">已核实</span></td>
                </tr>
                <tr>
                  <td>平面布局与拆改方案数据</td>
                  <td>{versionLabel(seq)}</td>
                  <td><span class={`tag ${version?.status || view.status}`}>{statusLabel(version?.status || view.status)}</span></td>
                </tr>
                <tr>
                  <td>墙体拆改施工图</td>
                  <td>{docOutput ? versionLabel(docOutput.seq ?? seq) : '—'}</td>
                  <td>{outputStatus(docOutput)}</td>
                </tr>
                <tr>
                  <td>彩色平面布置图</td>
                  <td>{colorplanOutput ? versionLabel(colorplanOutput.seq ?? seq) : '—'}</td>
                  <td>{outputStatus(colorplanOutput)}</td>
                </tr>
                <tr>
                  <td>离线可双击打开的交付包</td>
                  <td>{bundleOutput ? versionLabel(bundleOutput.seq ?? seq) : '未生成'}</td>
                  <td>{bundleOutput ? '已打包' : '待导出'}</td>
                </tr>
                <tr>
                  <td>单网页离线预览</td>
                  <td>{snapshotOutput ? versionLabel(snapshotOutput.seq ?? seq) : '未生成'}</td>
                  <td>{snapshotOutput ? '已生成' : '待导出'}</td>
                </tr>
              </tbody>
            </table>

            <div class="gate-foot">
              <button class="btn sm" type="button" onClick={() => actions.setMode('design')}>
                回方案修改
              </button>
              <button class="btn sm" type="button" disabled={Boolean(busy)} onClick={actions.checkNow}>
                重新复核
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function schemeLetter(schemes, schemeId) {
  const list = Array.isArray(schemes) ? schemes : [];
  const index = list.findIndex(item => item?.scheme === schemeId);
  return index < 0 ? '' : String.fromCharCode(65 + index);
}

export default DeliverMode;
