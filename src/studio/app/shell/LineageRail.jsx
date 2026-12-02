// 设计工作台：左栏（256px）——当前房况底图、方案手风琴谱系、室内视角与配套图纸。
// 排版纪律：方案列表手风琴单展开，每稿上下双行（上行稿次与来源、下行完整改动说明），
// 绝不在一行里塞多个胶囊导致省略号截断；所有文案只说大白话。
import {h, Fragment} from 'preact';
import {
  actorLabel,
  datasetStatusLabel,
  statusLabel,
  versionLabel
} from '../core/copy.js';
import {selectNewerSurveyDataset} from '../core/store.js';

function datasetName(datasets, datasetId) {
  const list = Array.isArray(datasets) ? datasets : [];
  if (!datasetId) return '原始房况底图';
  const index = list.findIndex(item => item?.id === datasetId);
  if (index < 0) return '原始房况底图';
  if (index === 0) return '初版竣工图';
  if (list[index]?.sourcesCount) return '现场复测底图';
  return `第 ${index + 1} 版房况底图`;
}

function schemeTitle(schemes, schemeId) {
  const list = Array.isArray(schemes) ? schemes : [];
  const index = list.findIndex(item => item?.scheme === schemeId);
  if (index < 0) return '当前方案';
  return `方案 ${String.fromCharCode(65 + index)}`;
}

function plainWhen(at) {
  const ts = Date.parse(at || '');
  if (!Number.isFinite(ts)) return '';
  const date = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function findOutput(outputs, category, pattern) {
  return (Array.isArray(outputs) ? outputs : []).find(item => (
    item?.category === category && (!pattern || pattern.test(String(item?.kind ?? '')))
  )) || null;
}

function outputState(output) {
  if (!output) return {text: '未生成', tone: 'faint'};
  if (output.status === 'stale') return {text: '待更新', tone: 'warn'};
  return {text: '已同步', tone: 'ok'};
}

export function LineageRail({state, project, view, actions}) {
  const datasets = state.remote?.designs?.datasets || [];
  const schemes = state.remote?.designs?.schemes || [];
  const outputs = state.remote?.design?.outputs || [];
  const cameras = state.remote?.model?.cameras || [];
  const newerSurvey = selectNewerSurveyDataset(state);
  const activeSchemeId = view.schemeId || state.route?.scheme || null;
  const activeDatasetId = view.datasetId || state.route?.dataset || null;
  const currentDataset = datasets.find(item => item?.id === activeDatasetId) || null;

  if (state.ui?.leftCollapsed) {
    return (
      <div class="collapsed-strip" role="button" tabindex="0" title="展开方案与图纸" onClick={actions.toggleLeft}>
        <span>▸ 展开方案与图纸</span>
      </div>
    );
  }

  const docOutput = findOutput(outputs, 'doc');
  const colorplanOutput = findOutput(outputs, 'render', /colorplan/i);
  const visualOutput = findOutput(outputs, 'render', /^(?!.*colorplan)/i);
  const bundleOutput = findOutput(outputs, 'bundle');

  return (
    <aside class="rail">
      <div class="rail-sec">
        <div class="rail-hd">
          <span>当前房况底图</span>
          <button class="rail-link" type="button" onClick={() => actions.setMode('baseline')}>去核对房况 ▸</button>
        </div>
        <div class="base-bar">
          <span class="base-bar-name">{datasetName(datasets, activeDatasetId)}</span>
          <span class={`tag ${currentDataset?.status === 'confirmed' ? 'confirmed' : 'draft'}`}>
            {datasetStatusLabel(currentDataset?.status || 'draft')}
          </span>
        </div>

        {newerSurvey && state.route?.workMode !== 'baseline' && (
          <div class="survey-notice">
            <div class="sn-title">发现最新复测底图</div>
            <div class="sn-desc">
              {newerSurvey.floors?.length
                ? `现场实测尺寸与当前底图存在差异，共有 ${newerSurvey.floors.length} 个楼层可套用。`
                : '现场实测尺寸与当前底图存在差异，可一键套用到本方案。'}
            </div>
            <button
              class="btn dark xs block"
              type="button"
              onClick={() => actions.openRebase(newerSurvey.id)}
            >
              套用最新实测尺寸
            </button>
          </div>
        )}
      </div>

      <div class="rail-sec">
        <div class="rail-hd">
          <span>设计方案</span>
          {schemes.length ? (
            <button class="btn dark xs" type="button" onClick={actions.forkScheme}>+ 复制新方案</button>
          ) : (
            <button class="btn dark xs" type="button" onClick={actions.createScheme}>+ 新建方案</button>
          )}
        </div>

        {!schemes.length && (
          <div class="rail-empty">
            还没有设计方案。核对完原始房况后，新建一套方案开始推敲墙体拆改与家具布局。
          </div>
        )}

        {schemes.map(scheme => {
          const isActive = scheme.scheme === activeSchemeId;
          const versions = Array.isArray(scheme.versions) ? [...scheme.versions] : [];
          const latest = versions.reduce((best, item) => (
            !best || Number(item?.seq) > Number(best?.seq) ? item : best
          ), null);
          return (
            <div key={scheme.scheme} class={`scheme-card ${isActive ? 'on' : ''}`}>
              <div
                class="scheme-head"
                role="button"
                tabindex="0"
                onClick={() => (isActive ? null : actions.goScheme(scheme.scheme))}
              >
                <div class="scheme-row1">
                  <span class="scheme-title">{schemeTitle(schemes, scheme.scheme)}</span>
                  <span class={`tag ${latest?.status || 'draft'}`}>{statusLabel(latest?.status)}</span>
                </div>
                <div class="scheme-sub">
                  {isActive
                    ? `共 ${versions.length} 稿 · 最近改动 ${plainWhen(latest?.at) || '刚刚'}`
                    : (latest?.summary || '点开查看这稿的改动')}
                </div>
              </div>

              {isActive && (
                <div class="ver-timeline">
                  {versions.length === 0 && <div class="rail-empty">这个方案还没有任何稿次。</div>}
                  {versions.slice().reverse().map(version => {
                    const isCurrent = Number(version.seq) === Number(view.seq);
                    return (
                      <div
                        key={version.seq}
                        class={`ver-card ${isCurrent ? 'on' : ''}`}
                        role="button"
                        tabindex="0"
                        data-testid={`version-${version.seq}`}
                        onClick={() => actions.goVersion(scheme.scheme, version.seq)}
                      >
                        <div class="ver-top">
                          <span class="ver-num">{versionLabel(version.seq)}</span>
                          <span class={`tag ${String(version.actor || '').startsWith('agent') ? 'ai' : 'human'}`}>
                            {actorLabel(version.actor)}
                          </span>
                          <span class={`tag ${version.status || 'draft'} right-tag`}>{statusLabel(version.status)}</span>
                        </div>
                        <div class="ver-desc">{version.note || version.summary || '未做拆改'}</div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div class="rail-sec">
        <div class="rail-hd"><span>{cameras.length > 0 ? '室内视角与配套图纸' : '配套图纸'}</span></div>

        {/* 暂未提供在三维里保存机位的交互，仅在方案已带机位数据时展示室内视角列表
        {cameras.length === 0 && <div class="rail-empty">还没有保存的室内视角，在三维里定好机位即可存为视角。</div>}
        */}
        {cameras.map(camera => (
          <div
            key={camera.id || camera.label}
            class={`nav-item ${state.ui?.stage3dOptions?.activeCam === camera.id ? 'on' : ''}`}
            role="button"
            tabindex="0"
            onClick={() => {
              actions.select({kind: 'camera', id: camera.id});
              actions.setModality('split');
            }}
          >
            <span class="nav-label">📷 {camera.label || '室内视角'}</span>
            <span class="nav-state">看三维</span>
          </div>
        ))}

        {cameras.length > 0 && <div class="nav-gap" />}

        <div
          class={`nav-item ${state.route?.modality === 'sheets' ? 'on' : ''}`}
          role="button"
          tabindex="0"
          onClick={() => actions.setGalleryTab('sheet')}
        >
          <span class="nav-label">📐 拆改施工图</span>
          <span class={`nav-state ${outputState(docOutput).tone}`}>{outputState(docOutput).text}</span>
        </div>
        <div
          class="nav-item"
          role="button"
          tabindex="0"
          onClick={() => actions.setGalleryTab('colorplan')}
        >
          <span class="nav-label">🎨 彩色平面图</span>
          <span class={`nav-state ${outputState(colorplanOutput).tone}`}>{outputState(colorplanOutput).text}</span>
        </div>
        {/* 室内效果图（render.interior）、水电点位图（doc.mep）、定制家具图（doc.furniture）尚未实现，暂先注释减少工作台复杂度
        <div
          class="nav-item"
          role="button"
          tabindex="0"
          onClick={() => actions.setGalleryTab('geolock')}
        >
          <span class="nav-label">🖼 室内效果图比对</span>
          <span class={`nav-state ${outputState(visualOutput).tone}`}>{outputState(visualOutput).text}</span>
        </div>
        <div class="nav-item disabled" title="待水电点位数据开放后自动启用">
          <span class="nav-label">⚡ 水电点位图</span>
          <span class="nav-state">暂未开放</span>
        </div>
        <div class="nav-item disabled" title="待定制家具契约开放后自动启用">
          <span class="nav-label">🪑 定制家具图</span>
          <span class="nav-state">暂未开放</span>
        </div>
        */}

        {bundleOutput && (
          <div class="nav-note">最近一次交付包：{plainWhen(bundleOutput.at) || '刚刚'} 导出</div>
        )}
      </div>

      <div class="rail-foot">
        <button class="btn dark xs" type="button" onClick={actions.toggleLeft}>收起侧栏 ◂</button>
      </div>
    </aside>
  );
}

export default LineageRail;
