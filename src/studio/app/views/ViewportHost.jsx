// 设计工作台：多模态视口宿主（ViewportHost）。
//
// 唯一职责：把 DesignMode 传进来的标准 ViewportProps 按 modality 组装成具体视口。
// 这里不做业务判断、不拼能力参数、不写项目文件：
//   - 2D/3D/分屏/对比/图纸五个模态共用同一份合并模型与同一套选中状态；
//   - 分屏与对比的平面一律通过 renderPlan2D 插槽注入 Plan2DView，视口之间不互相 import；
//   - 三维只走 stage3d/singleton.js 的全局唯一 WebGL 舞台，任何时刻最多一个 WebGL canvas；
//   - 对比右侧模型只读 GET /api/model，绝不落盘、绝不写 output/。
import {h, Fragment} from 'preact';
import {useEffect, useMemo, useState} from 'preact/hooks';
import {fileUrl, getJson} from '../core/transport.js';
import {modalityLabel, versionLabel} from '../core/copy.js';
import {Plan2DView} from './plan2d/Plan2DView.jsx';
import {Stage3DView} from './stage3d/Stage3DView.jsx';
import {SplitSyncView} from './split/SplitSyncView.jsx';
import {CompareView} from './compare/CompareView.jsx';
import {SheetViewer} from './gallery/SheetViewer.jsx';
import {GeometryLockView} from './gallery/GeometryLockView.jsx';

const IMAGE_RE = /\.(png|jpe?g|webp)$/i;
const SVG_RE = /\.svg$/i;
const LOCK_TABS = new Set(['lock', 'geolock', 'visual']);

function camerasOf(model) {
  const list = [];
  const seen = new Set();
  const push = (camera) => {
    const id = String(camera?.id ?? camera?.label ?? '');
    if (!id || seen.has(id)) return;
    seen.add(id);
    list.push(camera);
  };
  for (const camera of Array.isArray(model?.cameras) ? model.cameras : []) push(camera);
  for (const floor of Array.isArray(model?.floors) ? model.floors : []) {
    for (const camera of Array.isArray(floor?.cameras) ? floor.cameras : []) push(camera);
  }
  return list;
}

// 待高亮的问题构件：检查结论里的 handle / object / id 三种写法都认。
function errorIdsOf(issues) {
  return (Array.isArray(issues) ? issues : [])
    .map((item) => item?.handle ?? item?.object ?? item?.id ?? null)
    .filter(Boolean)
    .map(String);
}

// 舞台是 flex 容器；视口组件要靠这一层撑满宽高，否则对比/图纸这类 auto 宽度会缩成半屏。
function slot(children) {
  return (
    <div
      data-testid="viewport-slot"
      style={{flex: '1 1 auto', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', position: 'relative'}}
    >
      {children}
    </div>
  );
}

function emptyState(title, detail) {
  return (
    <div style={{flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '8px', padding: '24px', textAlign: 'center', color: '#59697a', background: '#f6f4ee'}}>
      <div style={{fontSize: '15px', fontWeight: 650, color: '#18222d'}}>{title}</div>
      <div style={{fontSize: '13px', lineHeight: 1.65, maxWidth: '420px'}}>{detail}</div>
    </div>
  );
}

export function ViewportHost(props) {
  const {
    projectPath = '',
    project = null,
    modality = 'plan2d',
    scheme = null,
    seq = null,
    floor = null,
    layers = {},
    stage3dOptions = {},
    compareOptions = {},
    galleryOptions = {},
    model = null,
    merge = null,
    confidence = null,
    issues = [],
    outputs = [],
    selection = null,
    editing = false,
    tool = 'select',
    pulseHandles = [],
    onSelect = null,
    onMutatePayload = null,
    onCursorMove = null,
    onCameraSelect = null
  } = props || {};

  const [rightModel, setRightModel] = useState(null);
  const [rightError, setRightError] = useState('');

  const targetScheme = compareOptions?.targetScheme ?? null;
  const targetSeq = Number.isInteger(compareOptions?.targetSeq) ? compareOptions.targetSeq : null;

  // 对比右侧：按目标稿次单独取一次合并模型（只读端点，不落盘）。
  useEffect(() => {
    if (modality !== 'compare' || !projectPath || !targetScheme || !targetSeq) {
      setRightModel(null);
      setRightError('');
      return undefined;
    }
    let dead = false;
    setRightError('');
    const query = new URLSearchParams({project: projectPath, scheme: targetScheme, seq: String(targetSeq)});
    getJson(`/api/model?${query.toString()}`)
      .then((data) => {
        if (!dead) setRightModel(data?.model ?? null);
      })
      .catch((error) => {
        if (!dead) {
          setRightModel(null);
          setRightError(error?.message || '对比稿读取失败');
        }
      });
    return () => { dead = true; };
  }, [modality, projectPath, targetScheme, targetSeq]);

  const cameras = useMemo(() => camerasOf(model), [model]);
  const errorIds = useMemo(() => errorIdsOf(issues), [issues]);

  // DesignMode 的开关名是 cutLow，三维舞台读 cutWallLow；在宿主这一层统一对齐后往下传。
  const stageOptions = useMemo(() => {
    const raw = stage3dOptions || {};
    return {
      ...raw,
      cutWallLow: raw.cutLow ?? raw.cutWallLow ?? true,
      exploded: raw.exploded === true,
      ghostDemolish: raw.ghostDemolish === true
    };
  }, [stage3dOptions]);

  const planProps = {
    projectPath,
    scheme,
    seq,
    floor,
    layers,
    model,
    confidence,
    issues,
    selection,
    editing,
    tool,
    pulseHandles,
    onSelect,
    onMutatePayload,
    onCursorMove,
    onCameraSelect
  };

  const renderPlan2D = (subProps) => <Plan2DView {...subProps} />;

  // 图纸清单：按当前画廊页签把对应图种排在前面（图纸 / 彩平），其余仍可切换查看。
  const sheets = useMemo(() => {
    const wanted = galleryOptions?.tab === 'colorplan' ? 'colorplan' : 'doc';
    const list = (Array.isArray(outputs) ? outputs : [])
      .filter((item) => (item?.category === 'doc' || item?.category === 'render') && SVG_RE.test(String(item?.file ?? '')))
      .map((item) => ({
        file: item.file,
        kind: item.kind,
        stale: item.status === 'stale',
        updatedAt: item.updatedAt ?? null
      }));
    const rank = (item) => {
      const isColorplan = /colorplan/i.test(String(item.kind ?? ''));
      if (wanted === 'colorplan') return isColorplan ? 0 : 1;
      return isColorplan ? 1 : 0;
    };
    return list.slice().sort((a, b) => rank(a) - rank(b));
  }, [outputs, galleryOptions?.tab]);

  const renderImages = useMemo(() => (
    (Array.isArray(outputs) ? outputs : [])
      .filter((item) => item?.category === 'render' && IMAGE_RE.test(String(item?.file ?? '')))
      .map((item) => ({
        src: projectPath ? fileUrl(projectPath, item.file) : '',
        label: item.title || item.kind || '渲染图',
        file: item.file
      }))
      .filter((item) => item.src)
  ), [outputs, projectPath]);

  if (!model && modality !== 'sheets') {
    return slot(emptyState(
      '这一稿的空间数据还没到',
      '先在左上角选一稿方案；数据取回后，平面与三维会立刻出现在这里。'
    ));
  }

  if (modality === 'plan2d') {
    return slot(<Plan2DView {...planProps} />);
  }

  if (modality === 'stage3d') {
    return slot(
      <Stage3DView
        model={model}
        floor={floor}
        stage3dOptions={stageOptions}
        selection={selection}
        errorIds={errorIds}
        cameras={cameras}
        onSelect={onSelect}
        compact={false}
        title="立体白模"
      />
    );
  }

  if (modality === 'split') {
    return slot(
      <SplitSyncView
        {...planProps}
        cameras={cameras}
        errorIds={errorIds}
        stage3dOptions={stageOptions}
        renderPlan2D={renderPlan2D}
      />
    );
  }

  if (modality === 'compare') {
    if (!targetScheme || !targetSeq) {
      return slot(emptyState(
        '先选一稿来对比',
        '在舞台顶条右侧选一稿别的版本，这里会把两稿并排放好，并把面积与拆改的差别列在下面。'
      ));
    }
    if (!rightModel) {
      return slot(emptyState(
        rightError ? '对比稿暂时读不出来' : '正在读取对比稿…',
        rightError || '这一稿的空间数据取回后，两边会立刻并排显示。'
      ));
    }
    return slot(
      <CompareView
        diff={compareOptions?.compareData ?? null}
        style={compareOptions?.style === 'overlay' ? 'overlay' : 'side'}
        renderPlan2D={renderPlan2D}
        onSelect={onSelect}
        onCameraSelect={onCameraSelect}
        left={{
          ...planProps,
          model,
          floor,
          layers,
          scheme,
          seq,
          label: `当前稿 · ${versionLabel(seq)}`,
          summary: merge?.summary ?? ''
        }}
        right={{
          ...planProps,
          model: rightModel,
          floor,
          layers,
          scheme: targetScheme,
          seq: targetSeq,
          editing: false,
          label: `对比稿 · ${versionLabel(targetSeq)}`,
          summary: ''
        }}
      />
    );
  }

  if (modality === 'sheets') {
    const tab = String(galleryOptions?.tab ?? 'sheet');
    if (LOCK_TABS.has(tab)) {
      const base = renderImages.find((item) => /(base|white|mask|底图)/i.test(String(item.file ?? ''))) ?? null;
      const styled = renderImages.find((item) => item !== base) ?? null;
      return slot(
        <GeometryLockView
          baseImage={base}
          styleImage={styled}
          renders={renderImages}
          cameraLabel={cameras[0]?.label ?? ''}
          onOpenGallery={null}
        />
      );
    }
    return slot(
      <SheetViewer
        project={project}
        projectPath={projectPath}
        sheets={sheets.length ? sheets : null}
        scheme={scheme}
        seq={Number.isInteger(seq) ? seq : null}
      />
    );
  }

  return slot(emptyState(
    `${modalityLabel(modality)}还没接上`,
    '换一个视图（平面 / 三维 / 二三维 / 对比 / 图纸·效果图）继续看这一稿。'
  ));
}

export default ViewportHost;
