// 2D 平面的浮动工具条：微调提示与家具预设、框选批量拆墙说明、状态提示、图元降级提示。
// 纯展示 + 回调，不持有任何状态；所有位置/配色沿用原 Plan2DView 的内联样式。
import {h, Fragment} from 'preact';

const CHIP = (active) => [
  'padding:2px 7px;font-size:11px;border-radius:3px;cursor:pointer',
  `border:1px solid ${active ? '#1d6fa5' : '#d5d0c2'}`,
  `background:${active ? 'rgba(29,111,165,0.12)' : '#fff'}`,
  `color:${active ? '#145580' : '#4c5560'}`
].join(';');

const NOTE_TONE = {
  warn: {
    box: 'rgba(192,57,46,0.10)',
    border: 'rgba(192,57,46,0.35)',
    ink: '#9c2d24'
  },
  ok: {
    box: 'rgba(29,111,165,0.10)',
    border: 'rgba(29,111,165,0.3)',
    ink: '#145580'
  },
  info: {
    box: 'rgba(24,32,42,0.86)',
    border: 'rgba(24,32,42,0.4)',
    ink: '#eef2f5'
  }
};

function toolHintOf(tool) {
  if (tool === 'demolish') return '点墙面切换拆除 / 保留';
  if (tool === 'newwall') return '点两下定出新隔墙';
  if (tool === 'furniture' || tool === 'island') return '点一下放家具，放完可拖动';
  return null;
}

// 微调态提示条：说明「改动只在草稿」，摆家具时同时给出预设尺度切换。
function EditStrip({tool, preset, presets, onPreset}) {
  const hint = toolHintOf(tool);
  const placing = tool === 'furniture' || tool === 'island';
  return (
    <div data-testid="plan2d-edit-strip"
      style="position:absolute;left:12px;top:12px;display:flex;align-items:center;gap:8px;padding:6px 10px;background:rgba(251,250,246,0.94);border:1px solid #d5d0c2;border-radius:4px;font-size:11.5px;color:#4c5560">
      <span style="font-weight:600;color:#22303e">微调中</span>
      <span>改动只存在本地草稿</span>
      {placing && (
        <span style="display:flex;align-items:center;gap:4px">
          {presets.map(item => (
            <button key={item.id} type="button"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={() => onPreset(item.id)}
              style={CHIP(preset === item.id)}>
              {item.label}
            </button>
          ))}
        </span>
      )}
      {hint && <span style="color:#8a8474">{hint}</span>}
    </div>
  );
}

// 框选非承重隔墙后的批量动作条：填一句改造说明，一次性标记拆除。
function BatchBar({batch, basis, onBasis, onApply, onCancel}) {
  return (
    <div data-testid="plan2d-batch-bar"
      style="position:absolute;left:50%;transform:translateX(-50%);bottom:18px;display:flex;align-items:center;gap:8px;padding:8px 12px;background:rgba(251,250,246,0.97);border:1px solid #cfc7b6;border-radius:5px;box-shadow:0 6px 18px rgba(24,32,42,0.12);font-size:12px;color:#3b4550">
      <span style="font-weight:600;white-space:nowrap">已框选 {batch.handles.length} 面非承重隔墙</span>
      <input type="text" placeholder="统一填一句改造说明" value={basis}
        onPointerDown={(event) => event.stopPropagation()}
        onInput={(event) => onBasis(event.currentTarget.value)}
        style="width:220px;padding:4px 8px;font-size:12px;border:1px solid #d5d0c2;border-radius:3px;background:#fff" />
      <button type="button" onClick={onApply}
        onPointerDown={(event) => event.stopPropagation()}
        style="padding:4px 10px;font-size:12px;border-radius:3px;border:1px solid #c0392e;background:rgba(192,57,46,0.1);color:#9c2d24;cursor:pointer;white-space:nowrap">
        批量标拆除
      </button>
      <button type="button" onClick={onCancel}
        onPointerDown={(event) => event.stopPropagation()}
        style="padding:4px 10px;font-size:12px;border-radius:3px;border:1px solid #d5d0c2;background:#fff;color:#5b6b7b;cursor:pointer">
        取消
      </button>
    </div>
  );
}

export function PlanToolbar({
  editing = false,
  tool = 'select',
  preset = 'island',
  presets = [],
  batch = null,
  batchBasis = '',
  note = null,
  cadLod = false,
  cadRaw = false,
  onPreset,
  onBatchBasis,
  onApplyBatch,
  onCancelBatch
}) {
  const tone = note ? (NOTE_TONE[note.tone] || NOTE_TONE.info) : null;
  return (
    <Fragment>
      {editing && (
        <EditStrip tool={tool} preset={preset} presets={presets} onPreset={onPreset} />
      )}

      {batch && batch.handles?.length > 0 && (
        <BatchBar
          batch={batch}
          basis={batchBasis}
          onBasis={onBatchBasis}
          onApply={onApplyBatch}
          onCancel={onCancelBatch}
        />
      )}

      {note && (
        <div data-testid="plan2d-note"
          style={`position:absolute;left:12px;bottom:14px;max-width:320px;padding:6px 10px;border-radius:4px;font-size:11.5px;line-height:1.5;pointer-events:none;background:${tone.box};border:1px solid ${tone.border};color:${tone.ink}`}>
          {note.text}
        </div>
      )}

      {cadLod && cadRaw && (
        <div style={{position: 'absolute', right: '12px', top: '46px', fontSize: '10.5px', color: '#8a8474'}}>
          图元过多，已改用细框概览
        </div>
      )}
    </Fragment>
  );
}

export default PlanToolbar;
