// 设计工作台：原始房况模式——把标注画布、待核房况清单与几何索引收在同一个舞台里。
// 这里的修正属于「房子客观长什么样」，会同步给所有设计方案；方案设计视图绝不直接改房况。
import {h} from 'preact';
import {CanvasPanel} from '../canvas/editor.jsx';
import {GeometryIndex} from './baseline/GeometryIndex.jsx';
import {SurveyChecklist} from './baseline/SurveyChecklist.jsx';

const SUBVIEWS = [
  {id: 'canvas', label: '标注画布', testid: 'canvas-nav'},
  {id: 'confirm', label: '待核房况清单', testid: 'confirm-nav'},
  {id: 'index', label: '几何索引', testid: 'index-nav'}
];

function datasetsOf(project, state) {
  const fromDesigns = (state?.remote?.designs?.datasets || []).map(item => item.id);
  if (fromDesigns.length) return fromDesigns;
  const files = project?.files || [];
  return files
    .map(rel => /^data\/datasets\/([^/]+)\/dataset\.json$/.exec(rel))
    .filter(Boolean)
    .map(match => match[1])
    .sort();
}

export function BaselineMode({projectPath = '', project = null, state, actions, busy = ''}) {
  const subview = state.route?.subview || 'canvas';
  const datasets = datasetsOf(project, state);
  const dataset = state.route?.dataset || datasets[0] || null;

  const entryState = (datasets.length ? state.remote?.designs?.datasets : []) || [];
  const current = entryState.find(item => item?.id === dataset) || null;

  return (
    <section class="stage-col">
      <div class="stage-bar">
        <div class="stage-bar-left">
          <strong class="stage-title">核对原始房况</strong>
          <div class="base-tabs" role="tablist">
            {SUBVIEWS.map(item => (
              <button
                key={item.id}
                type="button"
                role="tab"
                class={`mod-tab ${subview === item.id ? 'on' : ''}`}
                data-testid={item.testid}
                aria-selected={subview === item.id}
                onClick={() => actions.navigate({workMode: 'baseline', dataset, subview: item.id})}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
        <div class="stage-bar-right">
          {datasets.length > 1 && (
            <select
              class="chip-ctrl"
              value={dataset || ''}
              onChange={(e) => actions.navigate({
                workMode: 'baseline',
                dataset: e.currentTarget.value,
                subview
              })}
              aria-label="选择房况底图"
            >
              {datasets.map((id, index) => (
                <option key={id} value={id}>
                  房况底图 {index + 1}{index === 0 ? '（初版竣工图）' : '（现场复测）'}
                </option>
              ))}
            </select>
          )}
          <span class={`tag ${current?.status === 'confirmed' ? 'confirmed' : 'draft'}`}>
            {current?.pendingConfirmations ? `${current.pendingConfirmations} 项待确认` : '尺寸与结构已核对'}
          </span>
        </div>
      </div>

      <div class="baseline-body">
        {subview === 'canvas' && (
          <div class="baseline-canvas">
            {project ? (
              <CanvasPanel
                projectPath={projectPath}
                project={project}
                activeDataset={dataset || ''}
                onDatasetChange={(next) => actions.navigate({workMode: 'baseline', dataset: next, subview: 'canvas'})}
              />
            ) : (
              <div class="stage-placeholder" data-testid="canvas-empty">
                <div class="placeholder-title">还没有打开项目</div>
                <div class="placeholder-desc">打开一个项目后，这里会显示标注画布。</div>
              </div>
            )}
          </div>
        )}
        {subview === 'confirm' && (
          <SurveyChecklist projectPath={projectPath} dataset={dataset} busy={busy} />
        )}
        {subview === 'index' && <GeometryIndex projectPath={projectPath} />}
      </div>
    </section>
  );
}

export default BaselineMode;
