// 设计工作台：右栏（332px）——下一步建议卡（文字在上、按钮独立在下）+ 三页签检视器。
// 页签：方案概览 / 选中详情 | 检查 | 改动与终端。三页内容分别由 inspector/ 下的子面板承载。
import {h} from 'preact';
import {useState} from 'preact/hooks';
import {datasetStatusLabel, describeDatasetLabel, errorGuidance} from '../core/copy.js';
import {selectNextStep} from '../core/store.js';
import {ChecksTab, ChangesTab} from './inspector/ChecksAndChangesTabs.jsx';
import {OverviewTab} from './inspector/OverviewTab.jsx';

const TABS = [
  {id: 'overview', label: '方案概览'},
  {id: 'checks', label: '检查'},
  {id: 'changes', label: '改动与终端'}
];

export function InspectorPane({state, view, model, merge, issues, actions, busy = '', projectPath = ''}) {
  const [basisDraft, setBasisDraft] = useState({id: '', text: ''});
  const [roomDraft, setRoomDraft] = useState({id: '', text: ''});

  const mode = state.route?.workMode || 'design';
  const tab = state.ui?.inspectorTab || 'overview';
  const selection = state.ui?.selection || null;
  const next = selectNextStep(state);
  const datasets = state.remote?.designs?.datasets || [];
  const errorText = state.remote?.error || null;

  if (state.ui?.rightCollapsed) {
    return (
      <div class="collapsed-strip right" role="button" tabindex="0" title="展开详情面板" onClick={actions.toggleRight}>
        <span>◂ 展开详情面板</span>
      </div>
    );
  }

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

        {tab === 'overview' && (
          <OverviewTab
            state={state} view={view} model={model} merge={merge} actions={actions} busy={busy}
            selection={selection} datasets={datasets}
            basisDraft={basisDraft} setBasisDraft={setBasisDraft}
            roomDraft={roomDraft} setRoomDraft={setRoomDraft}
          />
        )}
        {tab === 'checks' && (
          <ChecksTab issues={issues || []} blockers={blockers} merge={merge} actions={actions} busy={busy} />
        )}
        {tab === 'changes' && (
          <ChangesTab state={state} view={view} model={model} projectPath={projectPath} />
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

export default InspectorPane;
