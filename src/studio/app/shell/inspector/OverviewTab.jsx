// 方案概览页签：本稿指标卡 + 选中对象详情（墙体拆改、房间改名、门户与家具信息）。
// 面积与墙长全部来自领域纯函数（ringArea），这里只做格式化与交互。
import {h, Fragment} from 'preact';
import {ringArea} from '../../../../domain/geometry.mjs';
import {describeDatasetLabel, kindLabel, riskLabel, statusLabel, structureLabel, versionLabel} from '../../core/copy.js';

export const QUICK_BASIS = [
  '非承重轻质砖墙，业主确认打通',
  '已核对结构布置图，无暗柱剪力墙',
  '按现场实测尺寸调整，不影响承重'
];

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

const COLLECTION_KEYS = {wall: 'walls', column: 'columns', door: 'doors', window: 'windowOpenings', room: 'rooms', furniture: 'furniture', camera: 'cameras'};

export function findTarget(model, selection) {
  const key = COLLECTION_KEYS[selection?.kind];
  if (!selection?.id || !key) return null;
  for (const floor of Array.isArray(model?.floors) ? model.floors : []) {
    const hit = (Array.isArray(floor?.[key]) ? floor[key] : [])
      .find(item => String(item?.handle ?? item?.id ?? '') === String(selection.id));
    if (hit) return {floor, item: hit, key};
  }
  return null;
}

// 选中详情卡片的统一外壳：标题 + 取消选中，正文由调用方决定。
function Deselect({title, actions, children}) {
  return (
    <section class="sec-box">
      <div class="sec-title">
        <span>{title}</span>
        <button class="btn xs" type="button" onClick={() => actions.select(null)}>取消选中</button>
      </div>
      {children}
    </section>
  );
}

export function OverviewTab({
  state, view, model, merge, actions, busy = '',
  selection, datasets, basisDraft, setBasisDraft, roomDraft, setRoomDraft
}) {
  const floors = Array.isArray(model?.floors) ? model.floors : [];
  const floor = floors.find(item => item?.id === state.route?.floor) || floors[0] || null;
  const rooms = Array.isArray(floor?.rooms) ? floor.rooms : [];
  const walls = Array.isArray(floor?.walls) ? floor.walls : [];
  const selectionHit = findTarget(model, selection);
  const totalArea = rooms.reduce((sum, room) => sum + roomAreaM2(room), 0);
  const demolishMm = walls
    .filter(item => item?.action === 'demolish' || item?.demolition === true)
    .reduce((sum, item) => sum + segmentLength(item), 0);
  const newMm = walls
    .filter(item => item?.action === 'new' || item?.new === true)
    .reduce((sum, item) => sum + segmentLength(item), 0);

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

  if (!selection) {
    return (
      <Fragment>
        <section class="sec-box">
          <div class="sec-title">
            <span>本稿空间概览</span>
            <span class="sec-meta">{versionLabel(view.seq)}</span>
          </div>
          <div class="metric-grid">
            {[
              {lbl: `${floor?.name || '首层'}套内净面积`, val: `${totalArea.toFixed(1)} m²`},
              {lbl: '拆墙 / 新砌墙长', val: `${(demolishMm / 1000).toFixed(1)} / ${(newMm / 1000).toFixed(1)} m`},
              {lbl: '底图依据', val: describeDatasetLabel(datasets, view.datasetId), text: true},
              {lbl: '改动范围', val: riskLabel(merge?.risk), text: true}
            ].map(cell => (
              <div class="metric-cell" key={cell.lbl}>
                <div class="lbl">{cell.lbl}</div>
                <div class={cell.text ? 'val text' : 'val'}>{cell.val}</div>
              </div>
            ))}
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
    );
  }

  return (
    <Fragment>
      {!selectionHit && (
        <Deselect title={`已选中 · ${kindLabel(selection.kind)}`} actions={actions}>
          <div class="sec-text muted">该对象在当前稿里已经不存在，可能在上游房况里被改动过。</div>
        </Deselect>
      )}

      {selectionHit && selection.kind === 'wall' && (
        <Deselect
          title={<Fragment>{selectionHit.item.label || '墙体'} <span class="mono faint">{selectionHit.item.handle || selectionHit.item.id}</span></Fragment>}
          actions={actions}
        >
          <div class="kv">
            <span class="k">墙体尺寸</span>
            <span class="v mono">长 {Math.round(segmentLength(selectionHit.item))} mm · 厚 {selectionHit.item.thicknessMm ?? '—'} mm</span>
            <span class="k">墙体性质</span>
            <span class="v">{structureLabel(selectionHit.item.structure)}</span>
            <span class="k">本稿处理</span>
            <span class="v"><strong>{selectionHit.item.action === 'new' || selectionHit.item.new === true ? '本方案新砌' : selectionHit.item.action === 'demolish' || selectionHit.item.demolition === true ? '计划拆除' : '保留原墙'}</strong></span>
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
        </Deselect>
      )}

      {selectionHit && selection.kind === 'room' && (
        <Deselect title={`房间 · ${selectionHit.item.name || '未命名'}`} actions={actions}>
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
        </Deselect>
      )}

      {selectionHit && (selection.kind === 'door' || selection.kind === 'window') && (
        <Deselect title={selectionHit.item.label || kindLabel(selection.kind)} actions={actions}>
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
        </Deselect>
      )}

      {selectionHit && selection.kind === 'furniture' && (
        <Deselect title={selectionHit.item.label || kindLabel('furniture')} actions={actions}>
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
        </Deselect>
      )}

      {selectionHit && selection.kind === 'camera' && (
        <Deselect title={selectionHit.item.label || '室内视角'} actions={actions}>
          <div class="sec-text muted">切到三维或二三维同屏即可查看这个机位的室内透视。</div>
          <div class="sec-actions">
            <button class="btn sm" type="button" onClick={() => actions.setModality('split')}>去二三维同屏</button>
          </div>
        </Deselect>
      )}
    </Fragment>
  );
}

export default OverviewTab;
