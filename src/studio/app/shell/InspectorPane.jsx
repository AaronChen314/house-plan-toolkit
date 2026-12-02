// 设计工作台：右栏（332px）——下一步建议卡（文字在上、按钮独立在下）+ 三页签检视器。
// 页签：方案概览 / 选中详情 | 检查 | 改动与终端。
// 规则：面积与墙长全部来自领域纯函数（ringArea），界面只做格式化成米与平方米。
import {h, Fragment} from 'preact';
import {useState} from 'preact/hooks';
import {ringArea} from '../../../domain/geometry.mjs';
import {
  actorLabel,
  datasetStatusLabel,
  describeDatasetLabel,
  errorGuidance,
  kindLabel,
  riskLabel,
  statusLabel,
  structureLabel,
  versionLabel
} from '../core/copy.js';
import {selectNextStep} from '../core/store.js';
import {cliRecipesForVersion} from '../core/commands.js';

const TABS = [
  {id: 'overview', label: '方案概览'},
  {id: 'checks', label: '检查'},
  {id: 'changes', label: '改动与终端'}
];

const QUICK_BASIS = [
  '非承重轻质砖墙，业主确认打通',
  '已核对结构布置图，无暗柱剪力墙',
  '按现场实测尺寸调整，不影响承重'
];

function pickFloor(model, floorId) {
  const floors = Array.isArray(model?.floors) ? model.floors : [];
  if (!floors.length) return null;
  return floors.find(item => item?.id === floorId) || floors[0];
}

function segmentLength(item) {
  if (Array.isArray(item?.a) && Array.isArray(item?.b)) {
    return Math.hypot(item.b[0] - item.a[0], item.b[1] - item.a[1]);
  }
  const ring = item?.polygon?.outer || item?.ring || [];
  if (!Array.isArray(ring) || ring.length < 2) return 0;
  let longest = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    if (!Array.isArray(a) || !Array.isArray(b)) continue;
    longest = Math.max(longest, Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  return longest;
}

function roomAreaM2(room) {
  const ring = room?.ring || (Array.isArray(room?.polygon) ? room.polygon : room?.polygon?.outer);
  if (Array.isArray(ring) && ring.length >= 3) return Math.abs(ringArea(ring)) / 1e6;
  if (Array.isArray(room?.bounds) && room.bounds.length === 4) {
    return Math.abs((room.bounds[2] - room.bounds[0]) * (room.bounds[3] - room.bounds[1])) / 1e6;
  }
  return 0;
}

function collectionKey(kind) {
  if (kind === 'wall') return 'walls';
  if (kind === 'column') return 'columns';
  if (kind === 'door') return 'doors';
  if (kind === 'window') return 'windowOpenings';
  if (kind === 'room') return 'rooms';
  if (kind === 'furniture') return 'furniture';
  if (kind === 'camera') return 'cameras';
  return null;
}

function findTarget(model, selection) {
  if (!selection || !selection.kind || !selection.id) return null;
  const key = collectionKey(selection.kind);
  if (!key) return null;
  const floors = Array.isArray(model?.floors) ? model.floors : [];
  for (const floor of floors) {
    const list = Array.isArray(floor?.[key]) ? floor[key] : [];
    const hit = list.find(item => String(item?.handle ?? item?.id ?? '') === String(selection.id));
    if (hit) return {floor, item: hit, key};
  }
  return null;
}

function plainWallAction(item) {
  if (item?.action === 'new' || item?.new === true) return '本方案新砌';
  if (item?.action === 'demolish' || item?.demolition === true) return '计划拆除';
  return '保留原墙';
}

function copyText(text) {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      return navigator.clipboard.writeText(text).then(() => true).catch(() => false);
    }
  } catch {
    return Promise.resolve(false);
  }
  return Promise.resolve(false);
}

export function InspectorPane({state, project, projectPath = '', view, model, merge, issues, actions, busy = ''}) {
  const [copied, setCopied] = useState(false);
  const [basisDraft, setBasisDraft] = useState({id: '', text: ''});
  const [roomDraft, setRoomDraft] = useState({id: '', text: ''});

  const mode = state.route?.workMode || 'design';
  const tab = state.ui?.inspectorTab || 'overview';
  const selection = state.ui?.selection || null;
  const next = selectNextStep(state);
  const floor = pickFloor(model, state.route?.floor);
  const rooms = Array.isArray(floor?.rooms) ? floor.rooms : [];
  const walls = Array.isArray(floor?.walls) ? floor.walls : [];
  const selectionHit = findTarget(model, selection);
  const datasets = state.remote?.designs?.datasets || [];
  const payload = state.draft?.payload ?? state.remote?.design?.version?.payload ?? null;
  const errorText = state.remote?.error || null;

  if (state.ui?.rightCollapsed) {
    return (
      <div class="collapsed-strip right" role="button" tabindex="0" title="展开详情面板" onClick={actions.toggleRight}>
        <span>◂ 展开详情面板</span>
      </div>
    );
  }

  const totalArea = rooms.reduce((sum, room) => sum + roomAreaM2(room), 0);
  const demolishMm = walls
    .filter(item => item?.action === 'demolish' || item?.demolition === true)
    .reduce((sum, item) => sum + segmentLength(item), 0);
  const newMm = walls
    .filter(item => item?.action === 'new' || item?.new === true)
    .reduce((sum, item) => sum + segmentLength(item), 0);
  const errorIssues = (issues || []).filter(item => item?.severity === 'error');
  const blockers = Array.isArray(state.remote?.design?.gate?.blockers) ? state.remote.design.gate.blockers : [];

  const nextActionMap = {
    'draft.rebaseToLatest': () => actions.rebaseDraftToLatest(),
    'design.commit': () => actions.commitDraft(),
    'inspector.checks': () => actions.setTab('checks'),
    'design.openRebase': () => actions.openRebase(),
    'design.confirm': () => actions.confirmVersion(),
    'route.deliver': () => actions.setMode('deliver'),
    'route.design': () => actions.setMode('design'),
    'design.create': () => actions.createScheme()
  };
  const runNext = nextActionMap[next.actionId] || (() => actions.setTab('checks'));

  const nextCard = (
    <div class={`next-card ${toneClass(next.tone)}`}>
      <div class="nc-top">
        <span class="nc-label">{next.label}</span>
        <button class="nc-collapse" type="button" title="收起右栏" onClick={actions.toggleRight}>收起 ▸</button>
      </div>
      <div class="nc-title">{next.title}</div>
      <div class="nc-desc">{next.desc}</div>
      <div class="nc-actions">
        <button
          class={`btn sm ${next.tone === 'danger' ? 'primary' : ''}`}
          type="button"
          data-testid="next-step-action"
          disabled={Boolean(busy)}
          onClick={runNext}
        >
          {next.actionLabel}
        </button>
      </div>
    </div>
  );

  // 原始房况模式不使用方案设计的三个页签：画布的属性 / 未识别 / 图层抽屉
  // 通过插槽挂进这一栏，屏幕上不再并排出现第二个边栏。
  const subview = state.route?.subview || 'canvas';
  if (mode === 'baseline') {
    const baselineDataset = datasets.find(item => item?.id === (state.route?.dataset || datasets[0]?.id)) || null;
    const baselineDatasetId = baselineDataset?.id || state.route?.dataset || datasets[0]?.id;
    const gotoBaseline = (nextSubview) => actions.navigate({workMode: 'baseline', dataset: baselineDatasetId, subview: nextSubview});

    return (
      <aside class="inspector">
        {nextCard}
        {subview === 'canvas' ? (
          <div id="studio-baseline-inspector-slot" class="baseline-inspector-slot" data-testid="baseline-inspector-slot" />
        ) : (
          <div class="insp-body">
            {errorText && (
              <section class="sec-box warn-box">
                <div class="sec-title"><span>{errorGuidance(errorText).title}</span></div>
                <div class="sec-text">{errorGuidance(errorText).detail}</div>
              </section>
            )}
            <section class="sec-box">
              <div class="sec-title">
                <span>原始房况核对</span>
                {baselineDataset && (
                  <span class={`tag ${baselineDataset.status === 'confirmed' ? 'confirmed' : 'draft'}`}>
                    {datasetStatusLabel(baselineDataset.status)}
                  </span>
                )}
              </div>
              <div class="sec-text">当前底图：{describeDatasetLabel(datasets, baselineDatasetId)}</div>
              {!baselineDataset && <div class="sec-text muted">还没有导入房况底图。</div>}
              {baselineDataset && (
                <div class="kv">
                  <span class="k">待确认参数</span>
                  <span class="v mono">{baselineDataset.pendingConfirmations || 0} 项</span>
                  <span class="k">未识别内容</span>
                  <span class="v mono">{baselineDataset.unrecognizedCount || 0} 处</span>
                  <span class="k">当前子视图</span>
                  <span class="v">{subview === 'confirm' ? '逐项确认参数' : '几何索引'}</span>
                </div>
              )}
              <div class="sec-text muted">
                {subview === 'confirm'
                  ? '一次只确认一项，必须写清依据；这里的修正会同步给所有设计方案。'
                  : '几何索引只读：按视口范围取图元，用来核对图纸识别覆盖率。'}
              </div>
              <div class="sec-actions">
                <button class="btn sm" type="button" onClick={() => gotoBaseline('canvas')}>去标注画布核对</button>
                {subview === 'confirm'
                  ? <button class="btn sm" type="button" onClick={() => gotoBaseline('index')}>看几何索引</button>
                  : <button class="btn sm" type="button" onClick={() => gotoBaseline('confirm')}>逐项确认参数</button>}
              </div>
            </section>
            <section class="sec-box">
              <div class="sec-title"><span>核对完成后</span></div>
              <div class="sec-text muted">房况核实清楚后回到方案设计，拆改与出图都会使用同一份实测尺寸。</div>
            </section>
          </div>
        )}
      </aside>
    );
  }

  const summaryRows = buildChangeRows(payload, model, view);

  function applyWallAction(target, item) {
    const isDemolished = item?.action === 'demolish' || item?.demolition === true;
    const basis = (basisDraft.id === selection.id && basisDraft.text.trim())
      ? basisDraft.text.trim()
      : (item?.basis || '');
    actions.mutate((draft) => {
      const list = Array.isArray(draft.walls) ? draft.walls.filter(row => row.handle !== selection.id) : [];
      if (!isDemolished) list.push({handle: selection.id, action: 'demolish', basis});
      draft.walls = list;
      return draft;
    });
    if (!isDemolished) actions.setTab('changes');
  }

  function commitBasis(target, explicitText = null) {
    const text = typeof explicitText === 'string'
      ? explicitText.trim()
      : (basisDraft.id === selection.id ? basisDraft.text.trim() : '');
    if (!text) return;
    actions.mutate((draft) => {
      const list = Array.isArray(draft.walls) ? draft.walls : [];
      const hit = list.find(row => row.handle === selection.id);
      if (hit) hit.basis = text;
      draft.walls = list;
      return draft;
    });
  }

  function renameRoom(target) {
    const text = roomDraft.id === selection.id ? roomDraft.text.trim() : '';
    if (!text) return;
    actions.mutate((draft) => {
      const list = Array.isArray(draft.rooms) ? draft.rooms.filter(row => row.id !== selection.id) : [];
      list.push({id: selection.id, name: text, use: target?.use});
      draft.rooms = list;
      return draft;
    });
  }

  const cliRecipes = cliRecipesForVersion({
    project: projectPath || '<project.json>',
    scheme: view.schemeId || state.route?.scheme,
    seq: view.version?.seq ?? state.route?.seq,
    dataset: view.datasetId
  });
  const cliBlock = [
    cliRecipes.patch,
    cliRecipes.check,
    cliRecipes.docRender,
    cliRecipes.colorplan,
    cliRecipes.bundle
  ].filter(Boolean).join('\n');

  const overviewLabel = selection ? '选中详情' : '方案概览';
  const tabDefs = TABS.map(item => (
    item.id === 'overview' ? {...item, label: overviewLabel} : item
  ));

  return (
    <aside class="inspector">
      {nextCard}

      <div class="insp-tabs" role="tablist">
          {tabDefs.map(item => (
            <button
              key={item.id}
              type="button"
              role="tab"
              class={`insp-tab ${tab === item.id ? 'on' : ''}`}
              data-testid={`insp-tab-${item.id}`}
              aria-selected={tab === item.id}
              onClick={() => actions.setTab(item.id)}
            >
              {item.label}
              {item.id === 'checks' && issues.length > 0 && (
                <span class={`tag ${errorIssues.length ? 'stale' : 'draft'} tight`}>{issues.length}</span>
              )}
            </button>
          ))}
      </div>

      <div class="insp-body">
        {errorText && (
          <section class="sec-box warn-box">
            <div class="sec-title"><span>{errorGuidance(errorText).title}</span></div>
            <div class="sec-text">{errorGuidance(errorText).detail}</div>
          </section>
        )}

        {mode !== 'baseline' && tab === 'overview' && !selection && (
          <Fragment>
            <section class="sec-box">
              <div class="sec-title">
                <span>本稿空间概览</span>
                <span class="sec-meta">{versionLabel(view.seq)}</span>
              </div>
              <div class="metric-grid">
                <div class="metric-cell">
                  <div class="lbl">{floor?.name || '首层'}套内净面积</div>
                  <div class="val">{totalArea.toFixed(1)} m²</div>
                </div>
                <div class="metric-cell">
                  <div class="lbl">拆墙 / 新砌墙长</div>
                  <div class="val">{(demolishMm / 1000).toFixed(1)} / {(newMm / 1000).toFixed(1)} m</div>
                </div>
                <div class="metric-cell">
                  <div class="lbl">底图依据</div>
                  <div class="val text">{describeDatasetLabel(datasets, view.datasetId)}</div>
                </div>
                <div class="metric-cell">
                  <div class="lbl">改动范围</div>
                  <div class="val text">{riskLabel(merge?.risk)}</div>
                </div>
              </div>
            </section>

            <section class="sec-box">
              <div class="sec-title"><span>本稿改动</span></div>
              <div class="sec-text">{merge?.summary || '本稿未做拆改'}</div>
              {view.status && (
                <div class="sec-actions">
                  <span class={`tag ${view.status}`}>{statusLabel(view.status)}</span>
                  {view.editing && <span class="tag draft">微调中 · 已改 {view.changeCount} 处</span>}
                </div>
              )}
            </section>

            <section class="sec-box">
              <div class="sec-title"><span>操作提示</span></div>
              <div class="sec-text muted">
                点击画布上的墙体、房间、家具或机位，即可在这里查看尺寸、改拆改决定或调整房间名称。
              </div>
            </section>
          </Fragment>
        )}

        {mode !== 'baseline' && tab === 'overview' && selection && (
          <Fragment>
            {!selectionHit && (
              <section class="sec-box">
                <div class="sec-title">
                  <span>已选中 · {kindLabel(selection.kind)}</span>
                  <button class="btn xs" type="button" onClick={() => actions.select(null)}>取消选中</button>
                </div>
                <div class="sec-text muted">该对象在当前稿里已经不存在，可能在上游房况里被改动过。</div>
              </section>
            )}

            {selectionHit && selection.kind === 'wall' && (
              <section class="sec-box">
                <div class="sec-title">
                  <span>
                    {selectionHit.item.label || '墙体'}{' '}
                    <span class="mono faint">{selectionHit.item.handle || selectionHit.item.id}</span>
                  </span>
                  <button class="btn xs" type="button" onClick={() => actions.select(null)}>取消选中</button>
                </div>
                <div class="kv">
                  <span class="k">墙体尺寸</span>
                  <span class="v mono">长 {Math.round(segmentLength(selectionHit.item))} mm · 厚 {selectionHit.item.thicknessMm ?? '—'} mm</span>
                  <span class="k">墙体性质</span>
                  <span class="v">{structureLabel(selectionHit.item.structure)}</span>
                  <span class="k">本稿处理</span>
                  <span class="v"><strong>{plainWallAction(selectionHit.item)}</strong></span>
                </div>
                <div class="sec-actions">
                  {(selectionHit.item.action === 'new' || selectionHit.item.new === true) ? (
                    <span class="sec-text muted">这段是方案里新砌的墙，删改请在平面视口里处理。</span>
                  ) : (
                    <button
                      class={`btn sm ${selectionHit.item.action === 'demolish' ? '' : 'primary'}`}
                      type="button"
                      disabled={Boolean(busy)}
                      onClick={() => applyWallAction(selectionHit.item, selectionHit.item)}
                    >
                      {selectionHit.item.action === 'demolish' ? '恢复保留这面墙' : '在本方案中拆除'}
                    </button>
                  )}
                  <button class="btn sm" type="button" onClick={() => actions.setMode('baseline')}>
                    原图画错了？去改房况
                  </button>
                </div>

                {(selectionHit.item.action === 'demolish' || selectionHit.item.demolition === true) && (
                  <div class="basis-block">
                    <div class="basis-label">改造说明（施工图引注必填）</div>
                    <input
                      class="field-input"
                      type="text"
                      value={basisDraft.id === selection.id ? basisDraft.text : (selectionHit.item.basis || '')}
                      placeholder="例如：120mm 轻质砖隔墙，打通增加采光"
                      onInput={(e) => setBasisDraft({id: selection.id, text: e.currentTarget.value})}
                      onBlur={() => commitBasis(selectionHit.item)}
                    />
                    <div class="quick-pills">
                      {QUICK_BASIS.map(text => (
                        <button
                          key={text}
                          class="btn xs"
                          type="button"
                          onClick={() => {
                            setBasisDraft({id: selection.id, text});
                            commitBasis(selectionHit.item, text);
                          }}
                        >
                          填入：{text.slice(0, 8)}…
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </section>
            )}

            {selectionHit && selection.kind === 'room' && (
              <section class="sec-box">
                <div class="sec-title">
                  <span>房间 · {selectionHit.item.name || '未命名'}</span>
                  <button class="btn xs" type="button" onClick={() => actions.select(null)}>取消选中</button>
                </div>
                <div class="kv">
                  <span class="k">净面积</span>
                  <span class="v mono">{roomAreaM2(selectionHit.item).toFixed(2)} m²</span>
                  <span class="k">所在楼层</span>
                  <span class="v">{selectionHit.floor?.name || '本层'}</span>
                </div>
                <div class="basis-block">
                  <div class="basis-label">在本方案中的房间名称</div>
                  <input
                    class="field-input"
                    type="text"
                    value={roomDraft.id === selection.id ? roomDraft.text : (selectionHit.item.name || '')}
                    onInput={(e) => setRoomDraft({id: selection.id, text: e.currentTarget.value})}
                    onBlur={() => renameRoom(selectionHit.item)}
                  />
                </div>
              </section>
            )}

            {selectionHit && (selection.kind === 'door' || selection.kind === 'window') && (
              <section class="sec-box">
                <div class="sec-title">
                  <span>{selectionHit.item.label || kindLabel(selection.kind)}</span>
                  <button class="btn xs" type="button" onClick={() => actions.select(null)}>取消选中</button>
                </div>
                <div class="kv">
                  <span class="k">洞口宽度</span>
                  <span class="v mono">{selectionHit.item.widthMm ?? '—'} mm</span>
                  <span class="k">洞口高度</span>
                  <span class="v mono">
                    {selection.kind === 'door'
                      ? `${selectionHit.item.heightMm ?? 2100} mm`
                      : `${selectionHit.item.sillMm ?? 900} ~ ${selectionHit.item.headMm ?? 2100} mm`}
                  </span>
                  <span class="k">本稿处理</span>
                  <span class="v">{selectionHit.item.action === 'seal' ? '已封洞' : selectionHit.item.action === 'new' ? '本方案新增' : '保留原位'}</span>
                </div>
              </section>
            )}

            {selectionHit && selection.kind === 'furniture' && (
              <section class="sec-box">
                <div class="sec-title">
                  <span>{selectionHit.item.label || kindLabel('furniture')}</span>
                  <button class="btn xs" type="button" onClick={() => actions.select(null)}>取消选中</button>
                </div>
                <div class="kv">
                  <span class="k">家具尺寸</span>
                  <span class="v mono">
                    {Array.isArray(selectionHit.item.bounds)
                      ? `${Math.round(selectionHit.item.bounds[2] - selectionHit.item.bounds[0])} × ${Math.round(selectionHit.item.bounds[3] - selectionHit.item.bounds[1])} mm`
                      : '—'}
                  </span>
                  {Number.isFinite(selectionHit.item.heightMm) && (
                    <Fragment>
                      <span class="k">离地 / 高度</span>
                      <span class="v mono">{Math.round(selectionHit.item.baseMm ?? 0)} / {Math.round(selectionHit.item.heightMm)} mm</span>
                    </Fragment>
                  )}
                  <span class="k">来源</span>
                  <span class="v">
                    {selectionHit.item.action === 'move'
                      ? '本方案移动'
                      : (selectionHit.item.provenance === 'design' && !(selectionHit.item.sourceHandles?.length) ? '本方案新增' : '原图已有')}
                  </span>
                </div>
              </section>
            )}

            {selectionHit && selection.kind === 'camera' && (
              <section class="sec-box">
                <div class="sec-title">
                  <span>{selectionHit.item.label || '室内视角'}</span>
                  <button class="btn xs" type="button" onClick={() => actions.select(null)}>取消选中</button>
                </div>
                <div class="sec-text muted">切到三维或二三维同屏即可查看这个机位的室内透视。</div>
                <div class="sec-actions">
                  <button class="btn sm" type="button" onClick={() => actions.setModality('split')}>去二三维同屏</button>
                </div>
              </section>
            )}
          </Fragment>
        )}

        {mode !== 'baseline' && tab === 'checks' && (
          <Fragment>
            <section class="sec-box">
              <div class="sec-title">
                <span>拆改安全与通行检查</span>
                <span class={`tag ${errorIssues.length ? 'stale' : 'confirmed'}`}>
                  {errorIssues.length ? `${errorIssues.length} 处需处理` : '全部通过'}
                </span>
              </div>
              {(issues || []).length === 0 && (
                <div class="sec-text ok-text">✓ 未发现承重墙误拆、缺漏说明或通行过窄的问题</div>
              )}
              {(issues || []).map((issue, index) => (
                <div
                  key={`${issue.object || index}-${issue.code || index}`}
                  class={`issue-row ${issue.severity === 'error' ? 'err' : 'warn'}`}
                  role="button"
                  tabindex="0"
                  onClick={() => {
                    if (issue.object) actions.select({kind: guessKind(issue.object), id: issue.object});
                    actions.setTab('overview');
                  }}
                >
                  <div class="issue-top">
                    <strong>{issue.title || issue.code || '检查问题'}</strong>
                    <span class={`tag ${issue.severity === 'error' ? 'stale' : 'draft'}`}>
                      {issue.severity === 'error' ? '必须处理' : '建议优化'}
                    </span>
                  </div>
                  <div class="issue-text">{issue.message || issue.text || ''}</div>
                </div>
              ))}
              <div class="sec-actions">
                <button class="btn sm" type="button" disabled={Boolean(busy)} onClick={actions.checkNow}>
                  重新运行空间校验
                </button>
              </div>
            </section>

            {blockers.length > 0 && (
              <section class="sec-box">
                <div class="sec-title"><span>定稿与交付前还差</span></div>
                {blockers.map((blocker, index) => (
                  <div key={`${blocker.code}-${index}`} class="row-line">
                    <div class="row-main">
                      <strong>{blocker.gate === 'deliver' ? '交付前清点' : '定稿前检查'}</strong>
                      <span class="row-sub">{blocker.message}</span>
                    </div>
                  </div>
                ))}
              </section>
            )}

            {Array.isArray(merge?.rejected) && merge.rejected.length > 0 && (
              <section class="sec-box">
                <div class="sec-title"><span>需要在最新底图上重挂的改动</span></div>
                {merge.rejected.map((item, index) => (
                  <div key={`${item.target}-${index}`} class="row-line">
                    <div class="row-main">
                      <strong>{kindLabel(item.kind)}</strong>
                      <span class="row-sub">{item.reason}</span>
                    </div>
                  </div>
                ))}
              </section>
            )}
          </Fragment>
        )}

        {mode !== 'baseline' && tab === 'changes' && (
          <Fragment>
            <section class="sec-box">
              <div class="sec-title">
                <span>{view.editing ? '当前微调内容' : `${versionLabel(view.seq)}的改动明细`}</span>
                {view.editing && <span class="tag draft tight">已改 {view.changeCount} 处</span>}
              </div>
              {summaryRows.length === 0 && (
                <div class="sec-text muted">本稿相对上一稿没有新增改动。</div>
              )}
              {summaryRows.map((row, index) => (
                <div key={`${row.group}-${index}`} class="diff-row">
                  <div class="diff-top">
                    <span class="tag neutral tight">{row.group}</span>
                    <strong>{row.title}</strong>
                  </div>
                  {row.desc && <div class="diff-desc">{row.desc}</div>}
                </div>
              ))}
            </section>

            <details class="tech-fold">
              <summary>终端同步命令与底层详情</summary>
              <div class="cli-card">
                <div class="cli-head">
                  <span>复制给终端或 AI 助手即可执行完全相同的操作</span>
                  <button
                    class="btn dark xs"
                    type="button"
                    onClick={async () => {
                      const ok = await copyText(cliBlock);
                      setCopied(ok);
                      setTimeout(() => setCopied(false), 2400);
                    }}
                  >
                    {copied ? '已复制' : '复制命令'}
                  </button>
                </div>
                <pre>{cliBlock}</pre>
                <div class="cli-foot">
                  <span>本稿状态：{statusLabel(view.status)}</span>
                  <span>改动来源：{actorLabel(state.remote?.design?.version?.payload?.actor || 'human')}</span>
                </div>
              </div>
            </details>
          </Fragment>
        )}
      </div>
    </aside>
  );
}

function toneClass(tone) {
  if (tone === 'danger') return 'err';
  if (tone === 'success' || tone === 'ready') return 'ok';
  if (tone === 'warn') return 'warn';
  return 'info';
}

function guessKind(objectId) {
  const text = String(objectId || '');
  if (/^D-F/i.test(text)) return 'furniture';
  if (/^D-D/i.test(text)) return 'door';
  if (/^D-/.test(text)) return 'wall';
  if (/^R\d/i.test(text)) return 'room';
  if (/^D\d/i.test(text)) return 'door';
  if (/^W\d/i.test(text)) return 'window';
  return 'wall';
}

// 把 payload 翻成设计师看得懂的改动清单；句柄只在「底层详情」里出现。
function plainKind(key) {
  if (key === 'windowOpenings') return 'window';
  if (key === 'walls') return 'wall';
  if (key === 'columns') return 'column';
  if (key === 'doors') return 'door';
  if (key === 'rooms') return 'room';
  if (key === 'furniture') return 'furniture';
  return 'element';
}

function buildChangeRows(payload, model, view) {
  if (!payload) return [];
  const rows = [];
  const floors = Array.isArray(model?.floors) ? model.floors : [];
  const lookupLabel = (handle) => {
    for (const floor of floors) {
      for (const key of ['walls', 'columns', 'doors', 'windowOpenings', 'furniture', 'rooms']) {
        const hit = (Array.isArray(floor?.[key]) ? floor[key] : [])
          .find(item => String(item?.handle ?? item?.id ?? '') === String(handle));
        if (hit) return hit.label || hit.name || kindLabel(plainKind(key));
      }
    }
    return '相关构件';
  };

  for (const action of Array.isArray(payload.walls) ? payload.walls : []) {
    if (action?.action !== 'demolish') continue;
    rows.push({
      group: '拆改',
      title: `拆除${lookupLabel(action.handle)}`,
      desc: action.basis || '尚未填写改造说明'
    });
  }
  for (const item of Array.isArray(payload.openings) ? payload.openings : []) {
    const label = lookupLabel(item.handle);
    const verb = item.action === 'seal' ? '封堵' : item.action === 'flip' ? '改开向' : '改洞口尺寸';
    rows.push({group: '门窗', title: `${verb} · ${label}`, desc: item.basis || ''});
  }
  for (const item of Array.isArray(payload.additions) ? payload.additions : []) {
    rows.push({
      group: '新砌',
      title: item.label || `${kindLabel(item.kind)}新增`,
      desc: item.basis || ''
    });
  }
  for (const item of Array.isArray(payload.rooms) ? payload.rooms : []) {
    rows.push({group: '房间', title: `房间改名为「${item.name}」`, desc: item.use ? `用途：${item.use}` : ''});
  }
  for (const item of Array.isArray(payload.furniture) ? payload.furniture : []) {
    const verb = item.op === 'add' ? '新添' : item.op === 'move' ? '移动' : item.op === 'replace' ? '替换' : '隐藏';
    rows.push({group: '家具', title: `${verb}${item.label || kindLabel('furniture')}`, desc: item.basis || ''});
  }
  for (const item of Array.isArray(payload.cameras) ? payload.cameras : []) {
    rows.push({group: '视角', title: item.label || '室内视角', desc: '固定机位与三维、效果图共用'});
  }
  return rows;
}

export default InspectorPane;
