// 设计工作台：双向可寻址 Hash 路由（纯函数，零 DOM 依赖）。
// 路由格式：
//   #/baseline/:dataset/:subview
//   #/design/:scheme/:seq/:modality?floor=ground
//   #/design/:scheme/:seq/compare/:rightScheme/:rightSeq
//   #/deliver/:scheme/:seq

export const BASELINE_SUBVIEWS = ['canvas', 'confirm', 'index'];
export const DESIGN_MODALITIES = ['plan2d', 'stage3d', 'split', 'compare', 'sheets'];

const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function defaultRoute() {
  return {
    workMode: 'design',
    scheme: null,
    seq: null,
    modality: 'plan2d',
    floor: null
  };
}

function decodeSegment(raw) {
  if (typeof raw !== 'string' || !raw.length) return null;
  try {
    const value = decodeURIComponent(raw);
    return SAFE_SEGMENT.test(value) ? value : null;
  } catch {
    return null;
  }
}

function parseSeq(raw) {
  if (raw === 'latest') return 'latest';
  if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function formatSeq(seq) {
  if (seq === 'latest') return 'latest';
  const n = Number(seq);
  return Number.isSafeInteger(n) && n > 0 ? String(n) : null;
}

function encodeSegment(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  return SAFE_SEGMENT.test(text) ? encodeURIComponent(text) : null;
}

function parseFloorQuery(queryString) {
  if (!queryString) return null;
  try {
    const params = new URLSearchParams(queryString);
    const floor = params.get('floor');
    if (!floor) return null;
    return SAFE_SEGMENT.test(floor) ? floor : null;
  } catch {
    return null;
  }
}

export function parseHash(hashString) {
  if (typeof hashString !== 'string') return defaultRoute();
  const trimmed = hashString.trim();
  if (!trimmed) return defaultRoute();

  const body = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed;
  if (!body.startsWith('/')) return defaultRoute();

  const qIndex = body.indexOf('?');
  const pathPart = qIndex >= 0 ? body.slice(0, qIndex) : body;
  const queryPart = qIndex >= 0 ? body.slice(qIndex + 1) : '';
  const segments = pathPart.split('/').filter(Boolean);
  if (!segments.length) return defaultRoute();

  const head = segments[0];

  if (head === 'baseline') {
    if (segments.length < 2 || segments.length > 3) return defaultRoute();
    const dataset = decodeSegment(segments[1]);
    if (!dataset) return defaultRoute();
    const subview = segments[2] === undefined ? 'canvas' : segments[2];
    if (!BASELINE_SUBVIEWS.includes(subview)) return defaultRoute();
    return {workMode: 'baseline', dataset, subview};
  }

  if (head === 'design') {
    if (segments.length < 3) return defaultRoute();
    const scheme = decodeSegment(segments[1]);
    const seq = parseSeq(segments[2]);
    if (!scheme || seq === null) return defaultRoute();
    const floor = parseFloorQuery(queryPart);

    if (segments.length === 3) {
      return {workMode: 'design', scheme, seq, modality: 'plan2d', floor};
    }

    const modality = segments[3];
    if (!DESIGN_MODALITIES.includes(modality)) return defaultRoute();

    if (modality === 'compare' && segments.length === 6) {
      const rightScheme = decodeSegment(segments[4]);
      const rightSeq = parseSeq(segments[5]);
      if (!rightScheme || rightSeq === null) return defaultRoute();
      return {
        workMode: 'design',
        scheme,
        seq,
        modality: 'compare',
        rightScheme,
        rightSeq,
        floor
      };
    }

    if (segments.length !== 4) return defaultRoute();
    return {workMode: 'design', scheme, seq, modality, floor};
  }

  if (head === 'deliver') {
    if (segments.length !== 3) return defaultRoute();
    const scheme = decodeSegment(segments[1]);
    const seq = parseSeq(segments[2]);
    if (!scheme || seq === null) return defaultRoute();
    return {workMode: 'deliver', scheme, seq};
  }

  return defaultRoute();
}

export function formatHash(routeObj) {
  if (!routeObj || typeof routeObj !== 'object') return '#/design';
  const mode = routeObj.workMode;

  if (mode === 'baseline') {
    const dataset = encodeSegment(routeObj.dataset);
    if (!dataset) return '#/design';
    const subview = BASELINE_SUBVIEWS.includes(routeObj.subview) ? routeObj.subview : 'canvas';
    return `#/baseline/${dataset}/${subview}`;
  }

  if (mode === 'deliver') {
    const scheme = encodeSegment(routeObj.scheme);
    const seq = formatSeq(routeObj.seq);
    if (!scheme || !seq) return '#/design';
    return `#/deliver/${scheme}/${seq}`;
  }

  if (mode === 'design') {
    const scheme = encodeSegment(routeObj.scheme);
    const seq = formatSeq(routeObj.seq);
    if (!scheme || !seq) return '#/design';
    const modality = DESIGN_MODALITIES.includes(routeObj.modality) ? routeObj.modality : 'plan2d';
    const floor = encodeSegment(routeObj.floor);
    const query = floor ? `?floor=${floor}` : '';

    if (modality === 'compare') {
      const rightScheme = encodeSegment(routeObj.rightScheme);
      const rightSeq = formatSeq(routeObj.rightSeq);
      if (rightScheme && rightSeq) {
        return `#/design/${scheme}/${seq}/compare/${rightScheme}/${rightSeq}${query}`;
      }
    }
    return `#/design/${scheme}/${seq}/${modality}${query}`;
  }

  return '#/design';
}
