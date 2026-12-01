// 设计工作台：套用最新实测底图的确认弹窗。
// 打开先做一次 dryRun 预演（design.rebase · dryRun），用大白话说明「哪些改动原样保留、哪处会自动调整」，
// 用户点「确认套用」后才真正写入新稿（design.rebase · dropRejected）。
import {h, Fragment} from 'preact';
import {useState, useEffect} from 'preact/hooks';
import {errorGuidance, plainRebaseSummary, versionLabel} from '../core/copy.js';

export function RebaseModal({
  projectPath = '',
  scheme = null,
  fromSeq = null,
  toDataset = null,
  datasetLabel = '现场复测底图',
  runAction,
  onClose = () => {},
  onDone = () => {}
}) {
  const [state, setState] = useState({loading: true, error: '', preview: null});
  const [applying, setApplying] = useState(false);

  useEffect(() => {
    let dead = false;
    if (!projectPath || !scheme || !toDataset || typeof runAction !== 'function') {
      setState({loading: false, error: '缺少必要的方案或底图信息', preview: null});
      return undefined;
    }
    setState({loading: true, error: '', preview: null});
    runAction(projectPath, 'design.rebase', {
      scheme,
      toDataset,
      ...(Number.isInteger(fromSeq) ? {fromSeq} : {}),
      dryRun: true
    }).then((result) => {
      if (dead) return;
      const data = result?.data || {};
      setState({loading: false, error: '', preview: data});
    }).catch((e) => {
      if (dead) return;
      setState({loading: false, error: e?.message || '预演失败', preview: null});
    });
    return () => { dead = true; };
  }, [projectPath, scheme, toDataset, fromSeq, runAction]);

  const summary = state.preview
    ? plainRebaseSummary({applied: state.preview.applied, rejected: state.preview.rejected})
    : null;

  const confirm = async () => {
    if (typeof runAction !== 'function') return;
    setApplying(true);
    setState(prev => ({...prev, error: ''}));
    try {
      const result = await runAction(projectPath, 'design.rebase', {
        scheme,
        toDataset,
        ...(Number.isInteger(fromSeq) ? {fromSeq} : {}),
        dropRejected: true
      });
      setApplying(false);
      onDone(result);
    } catch (e) {
      setApplying(false);
      setState(prev => ({...prev, error: e?.message || '套用失败'}));
    }
  };

  const nextLabel = Number.isInteger(fromSeq) ? versionLabel(fromSeq + 1) : '最新一稿';

  return (
    <div class="modal-mask" role="dialog" aria-modal="true" aria-label="套用最新实测底图">
      <div class="modal-box">
        <h3 class="modal-title">把当前方案套用到「{datasetLabel}」</h3>
        <p class="modal-desc">
          系统会把当前方案的设计内容自动匹配到最新实测尺寸，之前的历史稿次仍会完整保留，不会丢失。
        </p>

        {state.loading && <div class="modal-loading">正在预演套用结果…</div>}

        {!state.loading && state.error && (
          <div class="modal-error">
            <strong>{errorGuidance(state.error).title}</strong>
            <div>{state.error}</div>
          </div>
        )}

        {!state.loading && summary && (
          <Fragment>
            <section class="sec-box">
              <div class="sec-title"><span>套用后会发生什么</span></div>
              <div class="sec-text strong">{summary.headline}</div>
              <div class="sec-text ok-text">✓ {summary.keptText}</div>
              {summary.adjustedItems.map((item, index) => (
                <div key={`${item.kind}-${item.target}-${index}`} class="sec-text warn-text">
                  ⚠ {item.text}
                </div>
              ))}
              {summary.adjustedItems.length === 0 && (
                <div class="sec-text ok-text">✓ 所有墙体改动都与新底图兼容，无需额外调整</div>
              )}
            </section>

            <section class="sec-box">
              <div class="sec-title"><span>接下来会发生</span></div>
              <div class="sec-text muted">
                确认后会生成一稿新的设计版本（{nextLabel}），基准尺寸换成本次实测底图，
                原来的稿次仍然可以随时点开查看。
              </div>
            </section>
          </Fragment>
        )}

        <div class="modal-actions">
          <button class="btn" type="button" onClick={onClose} disabled={applying}>暂不套用</button>
          <button
            class="btn primary"
            type="button"
            data-testid="confirm-rebase"
            disabled={applying || state.loading || Boolean(state.error)}
            onClick={confirm}
          >
            {applying ? '正在套用…' : `确认套用并存为${nextLabel}`}
          </button>
        </div>
      </div>
    </div>
  );
}

export default RebaseModal;
