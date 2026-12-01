// 设计工作台：顶栏（56px）——品牌与项目名、三阶段切换、跟随终端开关与阶段主按钮。
// 文案一律走 core/copy.js 的大白话字典：这里绝不拼接数据集 id、方案 id 或版本号。
import {h, Fragment} from 'preact';
import {modeLabel} from '../core/copy.js';

const MODES = ['baseline', 'design', 'deliver'];
const MODE_TESTID = {
  baseline: 'mode-baseline',
  design: 'mode-design',
  deliver: 'mode-deliver'
};

function projectTitle(project) {
  const info = project?.project;
  if (!info) return '';
  return info.name || info.title || info.id || '';
}

export function TopModeBar({state, project, view, actions, busy = ''}) {
  const mode = state?.route?.workMode || 'design';
  const follow = state?.runtime?.followCli !== false;
  const title = projectTitle(project);
  const lock = view?.lock?.locked === true;
  const editing = Boolean(view?.editing);
  const versionBehind = Number.isInteger(view?.seq) && Number.isInteger(view?.latestSeq) && view.seq < view.latestSeq;

  return (
    <header class="topbar">
      <div class="top-left">
        <div class="brand">
          <span class="brand-mark">SP</span>
          <span class="brand-name">户型设计工作台</span>
        </div>
        {title && <span class="proj-name">{title}</span>}
      </div>

      <nav class="mode-stepper" aria-label="工作阶段">
        {MODES.map(item => (
          <button
            key={item}
            type="button"
            class={`mode-btn ${mode === item ? 'on' : ''}`}
            data-testid={MODE_TESTID[item]}
            aria-current={mode === item ? 'step' : undefined}
            onClick={() => actions.setMode(item)}
          >
            <span class="mode-dot" />
            {modeLabel(item)}
          </button>
        ))}
      </nav>

      <div class="top-right">
        <button
          type="button"
          class={`follow-toggle ${follow ? 'on' : ''}`}
          data-testid="toggle-follow"
          aria-pressed={follow}
          title="开启后自动展示终端与 AI 助手刚保存的方案与图纸"
          onClick={actions.toggleFollow}
        >
          <span class="dot-live" />
          跟随终端更新：{follow ? '开启' : '关闭'}
        </button>

        {mode === 'design' && !editing && (
          <button
            type="button"
            class="btn dark sm"
            data-testid="btn-edit"
            disabled={Boolean(busy) || lock}
            title={lock ? '终端正在写入项目数据，稍后即可继续微调' : '进入微调，改完后存为新一稿'}
            onClick={actions.enterEdit}
          >
            {versionBehind ? `基于第 ${view.seq} 稿继续改` : '微调本稿'}
          </button>
        )}

        {!editing && view?.status !== 'confirmed' && (mode === 'design' || mode === 'deliver') && (
          <button
            type="button"
            class="btn ok sm"
            data-testid="btn-confirm"
            disabled={Boolean(busy) || lock}
            title="通过拆改与通行检查后设为定稿"
            onClick={actions.confirmVersion}
          >
            设为定稿
          </button>
        )}

        {mode === 'deliver' && view?.status === 'confirmed' && (
          <button
            type="button"
            class="btn dark sm"
            data-testid="btn-back-design"
            onClick={() => actions.setMode('design')}
          >
            回方案修改
          </button>
        )}

        {mode === 'design' && editing && (
          <button
            type="button"
            class="btn primary sm"
            data-testid="btn-commit"
            disabled={Boolean(busy) || lock}
            title={lock ? '终端正在写入项目数据，稍后即可保存' : '把当前微调保存为新一稿'}
            onClick={() => actions.commitDraft()}
          >
            {busy === '存为新一稿' ? '正在保存…' : `存为第 ${view?.nextSeq ?? 1} 稿`}
          </button>
        )}

        {mode === 'baseline' && (
          <button
            type="button"
            class="btn primary sm"
            data-testid="btn-finish-baseline"
            onClick={() => actions.setMode('design')}
          >
            完成核对 · 回方案设计
          </button>
        )}
      </div>
    </header>
  );
}

export default TopModeBar;
