// L1/L4 共享：白模几何构建器。
// 只有纯 Three.js 逻辑，不碰 DOM、不读全局，可在 Node 里直接构造几何体做断言。
// 离线白模（viewers/white-model/viewer.js）与设计工作台三维舞台（studio/app/views/stage3d）共用同一套构建规则。
import * as THREE from 'three';
import {prepareModel} from '../../domain/model.mjs';
import {furnitureHeight, resolveLevels} from '../../domain/levels.mjs';

const MM = 1000;

// 设计语义配色：原建筑素白、后砌浅青、拆除幽灵朱砂红、问题与选中单独描框。
export const WHITE_MODEL_PALETTE = {
  wall: 0xfafaf7,
  slab: 0xbec7cd,
  edge: 0x646f76,
  newWall: 0xdceaf2,
  newEdge: 0x1a5fb4,
  ghost: 0xb3261e,
  ghostEdge: 0xb3261e,
  glass: 0xc8d4da,
  furniture: 0xe5e1d9,
  selected: 0x2f8fd8,
  error: 0xb3261e
};

// 多边形（毫米，平面坐标 y 向下）转 Three.js 形状（米，y 翻转，与白模既有约定一致）。
export function shapeFromPolygon(polygon) {
  const ring = Array.isArray(polygon) ? polygon : polygon?.outer;
  if (!Array.isArray(ring) || ring.length < 3) return null;
  const points = ring.filter(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
  if (points.length < 3) return null;
  const shape = new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x / MM, -y / MM)));
  for (const hole of polygon?.holes ?? []) {
    if (!Array.isArray(hole) || hole.length < 3) continue;
    shape.holes.push(new THREE.Path(hole.map(([x, y]) => new THREE.Vector2(x / MM, -y / MM))));
  }
  return shape;
}

export function rectPolygon(x0, y0, x1, y1) {
  return {outer: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], holes: []};
}

// 拉伸一块多边形：baseMm 是底标高（相对本层完成面），heightMm 是拉伸高度。
export function extrudePolygon({
  group,
  polygon,
  baseMm = 0,
  heightMm,
  material,
  edgeMaterial = null,
  name = '',
  centerMm = [0, 0],
  outline = true
}) {
  if (!group || !material || !(heightMm > 0)) return null;
  const shape = shapeFromPolygon(polygon);
  if (!shape) return null;
  const geometry = new THREE.ExtrudeGeometry(shape, {depth: heightMm / MM, bevelEnabled: false, curveSegments: 8});
  geometry.rotateX(-Math.PI / 2);
  geometry.translate(-centerMm[0] / MM, baseMm / MM, -centerMm[1] / MM);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  group.add(mesh);
  if (!outline || !edgeMaterial) return mesh;
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 25), edgeMaterial);
  edges.name = `${name}边线`;
  group.add(edges);
  return mesh;
}

// 释放一棵场景子树占用的显存。
// geometries:false 只清线框/标记；materials:false 保留模块级共享材质（离线白模复用同一批材质）。
// userData.assetGeometry 是 GLB 缓存里的共享几何，userData.shared 是外部共享材质，二者都不能释放。
export function disposeGroupResources(group, options = {}) {
  const {geometries = true, materials = true} = options || {};
  const seenGeometry = new Set();
  const seenMaterial = new Set();
  const textureKeys = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'alphaMap', 'aoMap', 'lightMap', 'envMap'];

  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (geometries && node.geometry && !node.userData?.assetGeometry && !seenGeometry.has(node.geometry)) {
      seenGeometry.add(node.geometry);
      node.geometry.dispose();
    }
    if (materials && node.material) {
      const list = Array.isArray(node.material) ? node.material : [node.material];
      for (const material of list) {
        if (!material || seenMaterial.has(material) || material.userData?.shared === true) continue;
        seenMaterial.add(material);
        for (const key of textureKeys) {
          const texture = material[key];
          if (texture && typeof texture.dispose === 'function') texture.dispose();
        }
        material.dispose();
      }
    }
    for (const child of node.children ?? []) walk(child);
  };

  walk(group);
  return {geometries: seenGeometry.size, materials: seenMaterial.size};
}

function createMaterials(data) {
  const surface = (params) => new THREE.MeshStandardMaterial({...params, side: THREE.DoubleSide});
  const line = (params) => new THREE.LineBasicMaterial(params);
  return {
    wall: surface({color: WHITE_MODEL_PALETTE.wall, roughness: 0.9, metalness: 0}),
    slab: surface({color: data.view?.floorFinish ?? WHITE_MODEL_PALETTE.slab, roughness: 1}),
    newWall: surface({color: WHITE_MODEL_PALETTE.newWall, roughness: 0.86, metalness: 0}),
    ghost: surface({color: WHITE_MODEL_PALETTE.ghost, roughness: 0.7, transparent: true, opacity: 0.22, depthWrite: false}),
    glass: surface({color: WHITE_MODEL_PALETTE.glass, roughness: 0.2, transparent: true, opacity: 0.22, depthWrite: false}),
    furniture: surface({color: WHITE_MODEL_PALETTE.furniture, roughness: 0.95}),
    edge: line({color: WHITE_MODEL_PALETTE.edge, transparent: true, opacity: 0.55}),
    newEdge: line({color: WHITE_MODEL_PALETTE.newEdge, transparent: true, opacity: 0.9}),
    ghostEdge: line({color: WHITE_MODEL_PALETTE.ghostEdge, transparent: true, opacity: 0.75}),
    selectedLine: line({color: WHITE_MODEL_PALETTE.selected, transparent: true, opacity: 1}),
    errorLine: line({color: WHITE_MODEL_PALETTE.error, transparent: true, opacity: 1})
  };
}

function normalizeModelData(modelData) {
  if (!modelData || !Array.isArray(modelData.floors) || !modelData.floors.length) {
    throw new Error('白模需要包含楼层的空间数据');
  }
  if (Array.isArray(modelData.view?.centerMm)) return modelData;
  return prepareModel(modelData);
}

function normalizeOptions(options = {}) {
  const errorIds = options.errorIds instanceof Set
    ? new Set([...options.errorIds].map(String))
    : new Set((options.errorIds ?? []).map(String));
  return {
    cutWallLow: options.cutWallLow !== false,
    exploded: options.exploded === true,
    ghostDemolish: options.ghostDemolish !== false,
    selectedId: options.selectedId ?? null,
    errorIds,
    furniture: options.furniture !== false,
    showRoof: options.showRoof === true,
    cutWallMm: Number.isFinite(options.cutWallMm) ? options.cutWallMm : null,
    floorId: options.floorId == null ? null : String(options.floorId)
  };
}

// 沿两点做一条有厚度的墙片（门洞这类只有铰链与关闭端的构件用得上）。
export function segmentPolygon(a, b, thicknessMm = 100) {
  if (!Array.isArray(a) || !Array.isArray(b)) return null;
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (!length) return null;
  const nx = -(b[1] - a[1]) / length * thicknessMm / 2;
  const ny = (b[0] - a[0]) / length * thicknessMm / 2;
  return {
    outer: [
      [a[0] + nx, a[1] + ny],
      [b[0] + nx, b[1] + ny],
      [b[0] - nx, b[1] - ny],
      [a[0] - nx, a[1] - ny]
    ],
    holes: []
  };
}

function polygonsOf(item) {
  const list = [];
  // 墙与柱在空间数据里本身就是多边形（可带 demolition / action 标记）。
  if (Array.isArray(item?.outer) && item.outer.length >= 3) list.push(item);
  if (item?.polygon) list.push(item.polygon);
  if (Array.isArray(item?.footprint)) list.push(...item.footprint);
  else if (item?.footprint && Array.isArray(item.footprint.outer)) list.push(item.footprint);
  if (!list.length && Array.isArray(item?.bounds) && item.bounds.length === 4) {
    const [x0, y0, x1, y1] = item.bounds;
    list.push(rectPolygon(x0, y0, x1, y1));
  }
  if (!list.length && Array.isArray(item?.hinge) && Array.isArray(item?.closedEnd)) {
    const leaf = segmentPolygon(item.hinge, item.closedEnd, Number(item.thicknessMm ?? 100));
    if (leaf) list.push(leaf);
  }
  return list.filter(p => p && Array.isArray(p.outer ?? p));
}

function itemBoundsOf(item, polys) {
  if (Array.isArray(item?.bounds) && item.bounds.length === 4 && item.bounds.every(Number.isFinite)) {
    return item.bounds;
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const poly of polys || []) {
    const ring = Array.isArray(poly) ? poly : poly?.outer;
    for (const p of ring || []) {
      if (!Array.isArray(p) || p.length < 2) continue;
      if (p[0] < minX) minX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] > maxY) maxY = p[1];
    }
  }
  return Number.isFinite(minX) ? [minX, minY, maxX, maxY] : null;
}

// 选中/问题构件加一个包围框。只画框，不改材质语义，避免把「原墙」染成别的颜色造成误读。
function addMarker(mesh, material, suffix) {
  if (!mesh?.parent || !material) return null;
  mesh.geometry.computeBoundingBox();
  const box = mesh.geometry.boundingBox;
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);
  const temp = new THREE.BoxGeometry(Math.max(size.x, 0.02), Math.max(size.y, 0.02), Math.max(size.z, 0.02));
  const geometry = new THREE.EdgesGeometry(temp);
  temp.dispose();
  const marker = new THREE.LineSegments(geometry, material);
  marker.position.copy(center);
  marker.name = `${mesh.name}${suffix}`;
  marker.userData = {marker: suffix};
  mesh.parent.add(marker);
  return marker;
}

/**
 * 按空间数据把一层层白模体块填进 rootGroup。
 * @returns {{groups: THREE.Group[], pickables: THREE.Mesh[], materials: object, levels: object}}
 */
export function populateWhiteModelScene(rootGroup, modelData, options = {}) {
  if (!rootGroup || typeof rootGroup.add !== 'function') throw new Error('需要一个 THREE.Group 作为白模根节点');
  const data = normalizeModelData(modelData);
  const opts = normalizeOptions(options);
  const resolved = resolveLevels(data, data.defaults?.slab);
  const centerMm = data.view.centerMm;
  const cutWallMm = opts.cutWallMm ?? Number(data.view?.cutWallMm ?? 1400);
  const explodeGapMm = Number(data.view?.explodeGapMm ?? 3500);
  const materials = createMaterials(data);
  const groups = [];
  const pickables = [];
  const assetSlots = [];

  const selected = opts.selectedId;
  const isSelected = (kind, id) => {
    if (!selected) return false;
    if (typeof selected === 'string') return selected === id || selected === `${kind}:${id}`;
    if (typeof selected !== 'object') return false;
    const wanted = String(selected.id ?? '');
    if (wanted !== id) return false;
    return !selected.kind || selected.kind === kind;
  };
  const isError = (kind, id) => opts.errorIds.has(id) || opts.errorIds.has(`${kind}:${id}`);

  const place = (parent, {polygon, baseMm = 0, heightMm, material, edgeMaterial, name, kind, id}) => {
    const mesh = extrudePolygon({group: parent, polygon, baseMm, heightMm, material, edgeMaterial, name, centerMm, outline: true});
    if (!mesh) return null;
    mesh.userData.pickTarget = {kind, id};
    mesh.userData.pickKey = `${kind}:${id}`;
    pickables.push(mesh);
    if (isSelected(kind, id)) {
      mesh.userData.selected = true;
      addMarker(mesh, materials.selectedLine, '选中框');
    }
    if (isError(kind, id)) {
      mesh.userData.problem = true;
      addMarker(mesh, materials.errorLine, '问题框');
    }
    return mesh;
  };

  for (let index = 0; index < data.floors.length; index += 1) {
    const floor = data.floors[index];
    const level = resolved.levels[index];
    const group = new THREE.Group();
    group.name = floor.name || floor.id;
    group.userData = {floor: floor.id, elevationMm: level.elevation, clearHeightMm: level.clearHeight};
    group.position.y = level.elevation / MM + (opts.exploded ? index * explodeGapMm / MM : 0);
    if (opts.floorId) group.visible = opts.floorId === String(floor.id) || opts.floorId === 'all';
    rootGroup.add(group);
    groups.push(group);

    const clearHeight = Number(level.clearHeight);
    const wallTop = Math.min(Number(level.wallHeight ?? clearHeight), clearHeight);
    const visibleHeight = opts.cutWallLow ? Math.min(cutWallMm, wallTop) : wallTop;
    const slabMm = Number(level.slab) || 0;

    for (const polygon of floor.slab ?? []) {
      extrudePolygon({group, polygon, baseMm: -slabMm, heightMm: slabMm, material: materials.slab, edgeMaterial: materials.edge, name: '楼板', centerMm});
    }
    for (const polygon of floor.outdoor ?? []) {
      extrudePolygon({group, polygon, baseMm: -slabMm, heightMm: slabMm, material: materials.slab, edgeMaterial: materials.edge, name: '室外地面', centerMm});
    }
    if (opts.showRoof) {
      for (const polygon of floor.roofSlab ?? []) {
        extrudePolygon({group, polygon, baseMm: clearHeight, heightMm: slabMm, material: materials.slab, edgeMaterial: materials.edge, name: '顶板', centerMm});
      }
    }

    for (const [wallIndex, wall] of (floor.walls ?? []).entries()) {
      const id = String(wall.id ?? wall.handle ?? `${floor.id}-wall-${wallIndex + 1}`);
      const demolished = wall.demolition === true || wall.demolish === true || wall.action === 'demolish';
      const isNew = wall.new === true || wall.action === 'new';
      // 拆改幽灵开关：关掉时直接不生成拆除墙，看到的是砸墙之后的通透空间。
      if (demolished && !opts.ghostDemolish) continue;
      const material = demolished ? materials.ghost : isNew ? materials.newWall : materials.wall;
      const edgeMaterial = demolished ? materials.ghostEdge : isNew ? materials.newEdge : materials.edge;
      const height = isNew && Number.isFinite(wall.heightMm)
        ? Math.min(wall.heightMm, visibleHeight)
        : visibleHeight;
      const name = String(wall.label ?? '墙体');
      for (const polygon of polygonsOf(wall)) {
        place(group, {polygon, heightMm: height, material, edgeMaterial, name, kind: 'wall', id});
      }
    }

    for (const [columnIndex, column] of (floor.columns ?? []).entries()) {
      const id = String(column.id ?? column.handle ?? `${floor.id}-column-${columnIndex + 1}`);
      const isNew = column.new === true || column.action === 'new';
      const name = String(column.label ?? '柱体');
      for (const polygon of polygonsOf(column)) {
        place(group, {
          polygon,
          heightMm: visibleHeight,
          material: isNew ? materials.newWall : materials.wall,
          edgeMaterial: isNew ? materials.newEdge : materials.edge,
          name,
          kind: 'column',
          id
        });
      }
    }

    for (const [windowIndex, opening] of (floor.windowOpenings ?? []).entries()) {
      const id = String(opening.id ?? opening.handle ?? `${floor.id}-window-${windowIndex + 1}`);
      const sill = Math.min(Number(opening.sillMm ?? 0), visibleHeight);
      const head = Math.min(Number(opening.headMm ?? visibleHeight), visibleHeight);
      const name = String(opening.label ?? '窗洞');
      for (const polygon of polygonsOf(opening)) {
        if (sill > 0) place(group, {polygon, heightMm: sill, material: materials.wall, edgeMaterial: materials.edge, name: `${name}窗下墙`, kind: 'window', id});
        if (head > sill) place(group, {polygon, heightMm: head - sill, baseMm: sill, material: materials.glass, edgeMaterial: materials.edge, name: `${name}玻璃`, kind: 'window', id});
        if (visibleHeight > head) place(group, {polygon, heightMm: visibleHeight - head, baseMm: head, material: materials.wall, edgeMaterial: materials.edge, name: `${name}窗上墙`, kind: 'window', id});
      }
    }

    for (const [doorIndex, door] of (floor.doors ?? []).entries()) {
      const id = String(door.id ?? door.handle ?? `${floor.id}-door-${doorIndex + 1}`);
      const head = Math.min(Number(door.heightMm ?? visibleHeight), visibleHeight);
      const name = String(door.label ?? '门洞');
      for (const polygon of polygonsOf(door)) {
        // 门槛薄片只为在三维里点得中门洞；门扇不做开启弧，避免和平面图对不上。
        place(group, {polygon, heightMm: 20, material: materials.furniture, edgeMaterial: materials.edge, name: `${name}门槛`, kind: 'door', id});
        if (visibleHeight > head) {
          place(group, {polygon, baseMm: head, heightMm: visibleHeight - head, material: materials.wall, edgeMaterial: materials.edge, name: `${name}门头墙`, kind: 'door', id});
        }
      }
    }

    for (const guard of floor.guards ?? []) {
      const a = guard?.a, b = guard?.b;
      if (!Array.isArray(a) || !Array.isArray(b)) continue;
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (!length) continue;
      const nx = -(b[1] - a[1]) / length * 20;
      const ny = (b[0] - a[0]) / length * 20;
      const top = Math.min(Number(guard.heightMm ?? 1100), visibleHeight);
      const rail = {
        outer: [
          [a[0] + nx, a[1] + ny],
          [b[0] + nx, b[1] + ny],
          [b[0] - nx, b[1] - ny],
          [a[0] - nx, a[1] - ny]
        ],
        holes: []
      };
      extrudePolygon({group, polygon: rail, baseMm: Math.max(top - 60, 0), heightMm: Math.min(60, Math.max(top, 1)), material: materials.wall, edgeMaterial: materials.edge, name: '栏杆', centerMm});
    }

    if (opts.furniture) {
      for (const [itemIndex, item] of (floor.furniture ?? []).entries()) {
        const id = String(item.id ?? `${floor.id}-furniture-${itemIndex + 1}`);
        const name = String(item.label ?? '家具');
        const baseMm = Number(item.baseMm ?? 0);
        let heightMm = Number(item.heightMm ?? 0);
        if (!(heightMm > 0)) {
          try {
            heightMm = Number(furnitureHeight(data, floor, item, resolved));
          } catch {
            heightMm = 0;
          }
        }
        if (!(heightMm > 0)) continue;
        const cut = opts.cutWallLow && item.kind === 'cabinet' ? Math.min(heightMm, cutWallMm) : heightMm;
        const fallbackGroup = new THREE.Group();
        fallbackGroup.name = `${name}白模`;
        group.add(fallbackGroup);

        const hasParts = Array.isArray(item.parts) && item.parts.length > 0;
        if (hasParts) {
          for (const piece of item.parts) {
            const pPolys = polygonsOf(piece);
            if (!pPolys.length) continue;
            let pBase = baseMm;
            let pHeight = 0;
            if (Number.isFinite(piece.heightMm) && piece.heightMm > 0) {
              pBase = baseMm + (Number.isFinite(piece.baseMm) ? piece.baseMm : 0);
              pHeight = piece.heightMm;
            } else if (Number.isFinite(piece.bottom) && Number.isFinite(piece.top) && piece.top > piece.bottom) {
              pBase = baseMm + piece.bottom * heightMm;
              pHeight = (piece.top - piece.bottom) * heightMm;
            }
            const clampedTop = Math.min(pBase + pHeight, baseMm + cut);
            const finalH = clampedTop - pBase;
            if (!(finalH > 0)) continue;
            const partMat = piece.finish === 'glass' ? materials.glass : materials.furniture;
            for (const polygon of pPolys) {
              place(fallbackGroup, {
                polygon,
                baseMm: pBase,
                heightMm: finalH,
                material: partMat,
                edgeMaterial: materials.edge,
                name: piece.name ? `${name}·${piece.name}` : name,
                kind: 'furniture',
                id
              });
            }
          }
        } else {
          for (const polygon of polygonsOf(item)) {
            place(fallbackGroup, {
              polygon,
              baseMm,
              heightMm: cut,
              material: materials.furniture,
              edgeMaterial: materials.edge,
              name,
              kind: 'furniture',
              id
            });
          }
        }

        if (typeof item.assetId === 'string' && item.assetId.trim()) {
          const bounds = itemBoundsOf(item, polygonsOf(item));
          if (bounds) {
            assetSlots.push({
              id,
              assetId: item.assetId.trim(),
              label: name,
              floorGroup: group,
              fallbackGroup,
              bounds,
              baseMm,
              heightMm: cut,
              facing: Number.isFinite(item.facing) ? item.facing : null,
              rotationDeg: Number.isFinite(item.rotationDeg) ? item.rotationDeg : 0,
              centerMm: centerMm.slice()
            });
          }
        }
      }
    }
  }

  return {groups, pickables, materials, levels: resolved, centerMm, assetSlots};
}
