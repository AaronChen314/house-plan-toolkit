// 设计工作台：二三维同屏。
// 左边平面直接组合 Plan2DView；外部若仍传 renderPlan2D 回调则优先用它（兼容旧接线与单测）。
import {h, Fragment} from 'preact';
import {useEffect, useMemo, useState} from 'preact/hooks';
import {kindLabel} from '../../core/copy.js';
import {Plan2DView} from '../plan2d/Plan2DView.jsx';
import {Stage3DView} from '../stage3d/Stage3DView.jsx';

function cameraOf(cameras, selection) {
  if (!selection || typeof selection !== 'object' || selection.kind !== 'camera') return null;
  const id = String(selection.id ?? '');
  return (cameras ?? []).find((camera) => String(camera?.id ?? '') === id) || null;
}

// 机位可能挂在方案上、也可能挂在楼层上，两边都认。
function collectCameras(model, cameras) {
  const list = [];
  const seen = new Set();
  const push = (camera) => {
    const id = String(camera?.id ?? '');
    if (!id || seen.has(id)) return;
    seen.add(id);
    list.push(camera);
  };
  for (const camera of Array.isArray(cameras) ? cameras : []) push(camera);
  for (const floor of Array.isArray(model?.floors) ? model.floors : []) {
    for (const camera of Array.isArray(floor?.cameras) ? floor.cameras : []) push(camera);
  }
  for (const camera of Array.isArray(model?.cameras) ? model.cameras : []) push(camera);
  return list;
}

export function SplitSyncView(props) {
  const {
    renderPlan2D = null,
    selection = null,
    cameras = [],
    model = null,
    compact = false
  } = props;
  const [cameraSpec, setCameraSpec] = useState(null);
  const cameraList = useMemo(() => collectCameras(model, cameras), [model, cameras]);

  // 平面里点机位图标，右边立体同步飞过去；点墙/柜则靠 selection 高亮。
  useEffect(() => {
    const camera = cameraOf(cameraList, selection);
    if (!camera) return;
    setCameraSpec({...camera});
  }, [selection, cameraList]);

  // 平面自己也会直接报机位 id；两条路都能让右边飞过去。
  const planCameraSelect = (id) => {
    const camera = cameraOf(cameraList, {kind: 'camera', id});
    if (camera) setCameraSpec({...camera});
    if (typeof props.onCameraSelect === 'function') props.onCameraSelect(id);
  };

  const planProps = {...props, cameras: cameraList, compact: true, onCameraSelect: planCameraSelect};
  const planSlot = typeof renderPlan2D === 'function'
    ? renderPlan2D(planProps)
    : <Plan2DView {...planProps} />;

  const selected = selection && typeof selection === 'object' && selection.id
    ? `${kindLabel(selection.kind)} ${selection.label ?? selection.id}`
    : '';

  return (
    <div class="split-sync-view" style={{display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0}}>
      <div class="split-sync-bar" style={{display: 'flex', alignItems: 'center', gap: '10px', padding: '6px 10px', borderBottom: '1px solid #e3e8ec', fontSize: '12px', color: '#4a5560'}}>
        <strong style={{fontSize: '13px', color: '#243039'}}>平面与立体同屏</strong>
        <span>左边点一处，右边立刻亮起来；点机位图标，右边会飞进那个房间。</span>
        {selected && <span style={{marginLeft: 'auto', color: '#2f6d9e'}}>当前：{selected}</span>}
      </div>
      <div
        class="split-sync-body"
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: compact ? 'column' : 'row',
          alignItems: 'stretch'
        }}
      >
        <div class="split-sync-plan" style={{flex: '1 1 50%', minWidth: 0, minHeight: 0, overflow: 'hidden', borderRight: compact ? 'none' : '1px solid #e3e8ec', display: 'flex', flexDirection: 'column'}}>
          <div style={{padding: '4px 10px', fontSize: '12px', color: '#6b7783'}}>平面</div>
          <div style={{flex: 1, minHeight: 0, position: 'relative', overflow: 'hidden'}}>{planSlot}</div>
        </div>
        <div class="split-sync-stage" style={{flex: '1 1 50%', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column'}}>
          <Stage3DView
            {...props}
            compact
            title="立体"
            cameras={cameraList}
            cameraSpec={cameraSpec}
            selection={selection}
            onSelect={props.onSelect}
          />
        </div>
      </div>
    </div>
  );
}

export default SplitSyncView;
