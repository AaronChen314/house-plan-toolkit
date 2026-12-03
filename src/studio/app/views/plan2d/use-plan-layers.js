// 2D 平面的外部图层取数：L0 栅格底图（元数据 + 图片）与 L1 CAD 图元（可见包围盒折线）。
// 取数 100% 走 core/transport.js 的统一通道，本文件不出现任何私有请求实现。
import {useEffect, useMemo, useRef, useState} from 'preact/hooks';
import {fileUrl, loadGeometry, loadOptionalJson} from '../../core/transport.js';
import {underlayOverlapsBox} from '../../../../domain/underlay.mjs';

const CAD_LIMIT = 5000;
const CAD_DEBOUNCE_MS = 180;
const CAD_LOD_NODES = 6000;

// 栅格底图：默认关闭；打开后才按需读元数据并加载图片，缺文件就安静回落成「没有底图」。
function useUnderlay({projectPath, enabled, contentBox, onWarn}) {
  const [underlay, setUnderlay] = useState(null);
  const warn = useRef(onWarn);
  warn.current = onWarn;
  // 只在打开底图或换项目时重新取：换楼层只影响提醒用的包围盒，不重新下载图片。
  const box = useRef(contentBox);
  box.current = contentBox;

  useEffect(() => {
    if (!enabled || !projectPath) {
      setUnderlay(null);
      return undefined;
    }
    let dead = false;
    (async () => {
      const meta = await loadOptionalJson(projectPath, 'output/cad/underlay.json');
      const spec = meta?.underlay || meta;
      if (!spec || !(Number(spec.mmPerPx) > 0)) return;
      const image = new Image();
      await new Promise((resolve, reject) => {
        image.onload = () => resolve(true);
        image.onerror = () => reject(new Error('底图读取失败'));
        image.src = fileUrl(projectPath, 'output/cad/underlay.png');
      });
      if (dead) return;
      setUnderlay({meta: spec, image});
      const size = {width: image.naturalWidth || image.width, height: image.naturalHeight || image.height};
      if (box.current && !underlayOverlapsBox(spec, size, box.current)) {
        warn.current?.('底图坐标偏离当前图纸范围，建议重新栅格化或两点校准');
      }
    })().catch(() => {
      if (!dead) setUnderlay(null);
    });
    return () => { dead = true; };
  }, [enabled, projectPath]);

  return underlay;
}

// CAD 图元：只按当前可见包围盒取，视图停下 180ms 后才发请求；节点过多时降级成细框概览。
function useCadRows({projectPath, enabled, view}) {
  const [state, setState] = useState({rows: null, lod: false});

  const box = useMemo(() => {
    if (!enabled || !view) return '';
    return [view.x, view.y, view.x + view.w, view.y + view.h].map(value => Math.round(value)).join(',');
  }, [enabled, view]);

  useEffect(() => {
    if (!box || !projectPath) {
      setState({rows: null, lod: false});
      return undefined;
    }
    let dead = false;
    const timer = setTimeout(() => {
      const bounds = box.split(',').map(Number);
      loadGeometry(projectPath, bounds, {limit: CAD_LIMIT}).then((data) => {
        if (dead) return;
        const rows = Array.isArray(data?.rows) ? data.rows : [];
        let nodes = 0;
        for (const row of rows) nodes += Array.isArray(row?.points) ? row.points.length : 0;
        setState({rows, lod: nodes > CAD_LOD_NODES});
      }).catch(() => {
        if (!dead) setState({rows: null, lod: false});
      });
    }, CAD_DEBOUNCE_MS);
    return () => { dead = true; clearTimeout(timer); };
  }, [box, projectPath]);

  return state;
}

export function usePlanExternalLayers({projectPath = '', layers = {}, view = null, contentBox = null, onWarn}) {
  const underlay = useUnderlay({projectPath, enabled: layers?.underlay, contentBox, onWarn});
  const cad = useCadRows({projectPath, enabled: layers?.cadRaw, view});
  return {underlay, cadRows: cad.rows, cadLod: cad.lod};
}
