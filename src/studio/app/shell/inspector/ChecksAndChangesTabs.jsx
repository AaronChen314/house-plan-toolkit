// 「检查」与「改动与终端」两个页签：检查结论/门禁阻断项，以及本稿改动摘要与等价 CLI。
import {h, Fragment} from 'preact';
import {useState} from 'preact/hooks';
import {actorLabel, kindLabel, statusLabel, versionLabel} from '../../core/copy.js';
import {cliRecipesForVersion} from '../../core/commands.js';

function copyText(text) {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      return navigator.clipboard.writeText(text).then(() => true).catch(() => false);
    }
  } catch {
    return Promise.resolve(false);
  }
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

export function buildChangeRows(payload, model) {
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

export function ChecksTab({issues = [], blockers = [], merge = null, actions, busy = ''}) {
  const errorIssues = issues.filter(item => item?.severity === 'error');
  return (
    <Fragment>
      <section class="sec-box">
        <div class="sec-title">
          <span>拆改安全与通行检查</span>
          <span class={`tag ${errorIssues.length ? 'stale' : 'confirmed'}`}>
            {errorIssues.length ? `${errorIssues.length} 处需处理` : '全部通过'}
          </span>
        </div>
        {issues.length === 0 && (
          <div class="sec-text ok-text">✓ 未发现承重墙误拆、缺漏说明或通行过窄的问题</div>
        )}
        {issues.map((issue, index) => (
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
  );
}

export function ChangesTab({state, view, model, projectPath = ''}) {
  const [copied, setCopied] = useState(false);
  const payload = state.draft?.payload ?? state.remote?.design?.version?.payload ?? null;
  const summaryRows = buildChangeRows(payload, model);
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

  return (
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
  );
}

export default ChecksTab;
