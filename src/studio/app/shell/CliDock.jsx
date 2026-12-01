// 设计工作台：底栏（40px 常驻条 + 上拉 196px 运行记录抽屉）。
// 常驻条只放四件事：终端实时连接、正在跑的作业进度、刚落盘的最新产物、毫米坐标。
// 详细日志、文件来源与底层字段全部收进抽屉。
import {h, Fragment} from 'preact';
import {actorLabel} from '../core/copy.js';
import {fileUrl} from '../core/transport.js';

const CAP_LABELS = {
  'design.create': '新建方案',
  'design.patch': '保存方案稿',
  'design.confirm': '设为定稿',
  'design.fork': '复制方案',
  'design.rebase': '套用最新实测底图',
  'design.version': '新增一稿',
  'program.check': '空间校验',
  'doc.wall-demolition': '拆改施工图',
  'doc.check': '交付清单复核',
  'render.colorplan': '彩色平面图',
  'bundle.export': '交付包打包',
  'deliver.snapshot': '单网页预览',
  'annotation.confirm': '房况参数确认',
  'annotation.trace': '描图提议',
  'cad.convert': '图纸转换',
  'model.convert': '三维模型转换'
};

const OP_LABELS = {
  'design.create': '新建了设计方案',
  'design.patch': '保存了新的方案稿',
  'design.version': '新增了一稿',
  'design.confirm': '把一稿设为了定稿',
  'design.stale': '有稿次需要重新核对',
  'design.fork': '复制了设计方案',
  'design.rebase': '套用了最新实测底图',
  'annotation.confirm': '确认了一项房况参数',
  'annotation.assign': '指派了未识别图元',
  'annotation.trace': '提交了描图提议',
  'annotation.mark': '标记了存疑区域',
  'dataset.build': '整理了房况底图',
  'dataset.correct': '校正了房况底图',
  'program.check': '运行了空间校验',
  'doc.wall-demolition': '生成了拆改施工图',
  'doc.check': '复核了交付清单',
  'render.colorplan': '生成了彩色平面图',
  'bundle.export': '打包了交付成果',
  'deliver.snapshot': '生成了单网页预览'
};

function opLabel(op) {
  const key = String(op || '');
  return OP_LABELS[key] || '更新了项目文件';
}

function capLabel(capability) {
  const key = String(capability || '');
  return CAP_LABELS[key] || '后台作业';
}

function timeOf(at) {
  const ts = Date.parse(at || '');
  if (!Number.isFinite(ts)) return '';
  const date = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function previewLabel(preview) {
  return preview?.title || capLabel(preview?.capability) || '刚生成的文件';
}

export function CliDock({state, projectPath = '', actions, busy = ''}) {
  const runtime = state.runtime || {};
  const connected = runtime.connected === true;
  const job = runtime.activeJob || null;
  const previews = Array.isArray(runtime.previews) ? runtime.previews : [];
  const latestPreview = previews.length ? previews[previews.length - 1] : null;
  const events = Array.isArray(runtime.events) ? runtime.events : [];
  const expanded = state.ui?.dockExpanded === true;
  const cursor = Array.isArray(state.ui?.cursorMm) ? state.ui.cursorMm : null;
  const percent = job && Number.isFinite(Number(job.percent)) ? Math.max(0, Math.min(100, Number(job.percent))) : null;
  const lock = runtime.lock?.locked === true;

  const openPreview = (preview) => {
    if (!preview?.path) return;
    if (typeof window === 'undefined' || !window.open) return;
    window.open(fileUrl(projectPath, preview.path), '_blank', 'noopener');
  };

  return (
    <footer class="clidock">
      <div class="clidock-bar">
        <div class="dock-left">
          <span class={`sse-badge ${connected ? 'on' : 'off'}`} data-testid="sse-state">
            <span class="dot-live" />
            {connected ? '终端实时连接' : '连接已断开，正在重连'}
          </span>

          {job && (
            <span class="job-prog-wrap">
              <strong>{capLabel(job.capability)}</strong>
              <span class="prog-track">
                <span class="prog-fill" style={{width: `${percent ?? 8}%`}} />
              </span>
              <span class="mono">{percent === null ? '进行中' : `${percent}%`}</span>
              <span class="job-step">{job.step || job.title || '正在执行'}</span>
            </span>
          )}

          {!job && lock && <span class="dock-note">终端正在写入项目文件，写操作稍后可继续</span>}

          {!job && !lock && latestPreview && (
            <button class="preview-chip" type="button" onClick={() => openPreview(latestPreview)}>
              ✦ 最新生成：{previewLabel(latestPreview)} · 点击查看
            </button>
          )}

          {!job && !lock && !latestPreview && (
            <span class="dock-note">
              {busy ? `正在执行：${busy}` : '在终端运行 space 命令，这里会实时显示进度与产物'}
            </span>
          )}
        </div>

        <div class="dock-right">
          <span class="mono dock-coord" data-testid="dock-coord">
            坐标 {cursor ? `${Math.round(cursor[0])}, ${Math.round(cursor[1])}` : '—, —'} mm
          </span>
          <button class="btn dark xs" type="button" data-testid="toggle-dock" onClick={actions.toggleDock}>
            {expanded ? '收起运行记录 ▾' : '运行记录 ▴'}
          </button>
        </div>
      </div>

      {expanded && (
        <div class="clidock-drawer">
          <div class="log-stream" data-testid="dock-logs">
            {events.length === 0 && <div class="log-line empty">还没有终端活动记录。</div>}
            {events.slice().reverse().map((event, index) => (
              <div key={`${event.seq ?? index}-${index}`} class="log-line">
                <span class="ts">{timeOf(event.at)}</span>
                <span class={`actor ${String(event.actor || '').startsWith('agent') ? 'ai' : ''}`}>
                  {actorLabel(event.actor)}
                </span>
                <span class="msg">{opLabel(event.op)}</span>
              </div>
            ))}
          </div>
          <div class="dock-artifacts" data-testid="dock-artifacts">
            <div class="artifacts-title">刚生成的图纸与预览</div>
            {previews.length === 0 && <div class="dock-note">暂时还没有新产物。</div>}
            {previews.slice().reverse().map((preview, index) => (
              <div
                key={`${preview.jobId ?? 'p'}-${index}`}
                class="nav-item"
                role="button"
                tabindex="0"
                onClick={() => openPreview(preview)}
              >
                <span class="nav-label">📄 {previewLabel(preview)}</span>
                <span class="nav-state ok">打开 ▸</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </footer>
  );
}

export default CliDock;
