"""PDF / 图片 / DXF → 底图 PNG。只做栅格化，不做识别：识别交给 AI 或人。"""
from pathlib import Path
import argparse, json, math, sys
try:
    import pymupdf as fitz          # PyMuPDF ≥ 1.24 的新包名，避免 FutureWarning
except ImportError:                 # 老版本仍只有 fitz
    import fitz

PX_MM = 4.0  # DXF 底图：1 像素 = 4 mm（14m 的户型约 3500px，够 AI 看清又不过大）


def from_pdf(src, out_dir, dpi, page_no):
    doc = fitz.open(src)
    if page_no < 0 or page_no >= doc.page_count:
        return {'error': f'页码超出范围：{page_no}（共 {doc.page_count} 页）'}
    page = doc.load_page(page_no)
    pix = page.get_pixmap(dpi=dpi)
    target = out_dir / 'underlay.png'
    pix.save(target)
    return {'pages': doc.page_count, 'page': page_no, 'dpi': dpi, 'width': pix.width,
            'height': pix.height, 'mmPerPx': round(25.4 / dpi, 6), 'origin': [0, 0], 'output': str(target)}


def _dim_text_height(e, doc):
    try:
        return float(doc.dimstyles.get(e.dxf.dimstyle).dxf.get('dimtxt', 2.5))
    except Exception:
        return 2.5


def _linear_measure(e):
    d = e.dxf
    p2, p3 = d.get('defpoint2'), d.get('defpoint3')
    if p2 is None or p3 is None:
        return None
    dimtype = int(d.get('dimtype', 0)) & 7
    if dimtype in (0, 1):
        if dimtype == 0:
            ang = math.radians(d.get('angle', 0) or 0)
            ux, uy = math.cos(ang), math.sin(ang)
        else:
            dx, dy = p3.x - p2.x, p3.y - p2.y
            ln = math.hypot(dx, dy) or 1
            ux, uy = dx / ln, dy / ln
        return abs((p3.x - p2.x) * ux + (p3.y - p2.y) * uy)
    return math.hypot(p3.x - p2.x, p3.y - p2.y)


def _dim_geometry(e, doc):
    """从 DIMENSION 自身属性取几何与文字。不展开 *D 块：LibreDWG 转出的多条标注
    常共用同一个匿名块，按条展开会重复很多遍。"""
    d = e.dxf
    def pt(key):
        v = d.get(key)
        return (v.x, v.y) if v is not None else None
    p1, p2, p3 = pt('defpoint'), pt('defpoint2'), pt('defpoint3')
    measured = _linear_measure(e)
    num = f'{measured:.0f}' if measured is not None else ''
    raw = (d.get('text', '') or '').strip()
    text = raw.replace('<>', num) if raw not in ('', '<>') else num
    mid = pt('text_midpoint')
    at = mid or ((p2[0] + p3[0]) / 2, (p2[1] + p3[1]) / 2) if (p2 and p3) else (p2 or p1)
    return {'p1': p1, 'p2': p2, 'p3': p3, 'text': text, 'at': at, 'height': _dim_text_height(e, doc)}


def _offset_dims(g):
    """把量点连线平移到标注线（p1）所在的偏移上，画出真正的尺寸线而不是贴着墙。"""
    p1, p2, p3 = g['p1'], g['p2'], g['p3']
    if not (p1 and p2 and p3):
        return (p2, p3, None, None)
    ux, uy = p3[0] - p2[0], p3[1] - p2[1]
    ln = (ux * ux + uy * uy) ** 0.5
    if ln < 1e-6:
        return (p2, p3, None, None)
    ux, uy = ux / ln, uy / ln
    nx, ny = -uy, ux
    off = (p1[0] - p2[0]) * nx + (p1[1] - p2[1]) * ny
    a = (p2[0] + nx * off, p2[1] + ny * off)
    b = (p3[0] + nx * off, p3[1] + ny * off)
    return (a, b, p2, p3)


def from_dxf(src, out_dir):
    import ezdxf
    from ezdxf import path as ezpath
    doc = ezdxf.readfile(src)
    msp = doc.modelspace()
    make_path = getattr(ezpath, 'make_path', None) or getattr(ezpath, 'from_entity')
    lines, texts, dims = [], [], []
    MAX_BLOCK = 500

    def visit(e, depth=0, chain=()):
        t = e.dxftype()
        if t == 'INSERT':
            # 与 read.py 同一条规则：展开一层，跳过图库块与自引用块。
            if depth >= 1 or e.dxf.name in chain:
                return
            if e.dxf.name in doc.blocks and len(doc.blocks[e.dxf.name]) > MAX_BLOCK:
                return
            try:
                for v in e.virtual_entities():
                    visit(v, depth + 1, (*chain, e.dxf.name))
            except Exception:
                pass
            for a in getattr(e, 'attribs', []):
                visit(a, depth + 1, (*chain, e.dxf.name))
            return
        if t in ('TEXT', 'MTEXT', 'ATTRIB', 'ATTDEF'):
            # make_path 画不了文字，之前整段丢失，底图上就没有字。
            try:
                p = e.dxf.insert
                txt = e.plain_text() if hasattr(e, 'plain_text') else e.dxf.text
                h = e.dxf.get('char_height', 2.5) if t == 'MTEXT' else e.dxf.get('height', 2.5)
                rot = -(e.dxf.get('rotation', 0) or 0)
                if txt and str(txt).strip():
                    texts.append(((p.x, p.y), str(txt), h, rot))
            except Exception:
                pass
            return
        if t == 'DIMENSION':
            dims.append(e)
            return
        try:
            path = make_path(e)
            pts = [(v.x, v.y) for v in path.flattening(1.0)]
            for a, b in zip(pts, pts[1:]):
                lines.append((a, b))
        except Exception:
            pass

    for e in msp:
        visit(e)

    if not lines and not texts and not dims:
        return {'error': 'DXF 里没有可画的线'}

    xs, ys = [], []
    for a, b in lines:
        xs += [a[0], b[0]]; ys += [a[1], b[1]]
    for (p, _, _, _) in texts:
        xs.append(p[0]); ys.append(p[1])
    for e in dims:
        g = _dim_geometry(e, doc)
        for key in ('p1', 'p2', 'p3', 'at'):
            if g[key]:
                xs.append(g[key][0]); ys.append(g[key][1])
    minx, maxx, miny, maxy = min(xs), max(xs), min(ys), max(ys)
    # 外扩一圈，避免贴边的尺寸文字被裁掉；origin 跟着外扩，贴图坐标才不会偏。
    pad = max(800.0, 0.02 * max(maxx - minx, maxy - miny))
    minx, maxx, miny, maxy = minx - pad, maxx + pad, miny - pad, maxy + pad
    w_pt, h_pt = (maxx - minx) / PX_MM, (maxy - miny) / PX_MM
    page = fitz.open().new_page(width=w_pt, height=h_pt)

    # y 轴翻转：DXF 向上为正，图片向下为正
    def to_pt(x, y):
        return fitz.Point((x - minx) / PX_MM, (maxy - y) / PX_MM)

    for a, b in lines:
        page.draw_line(to_pt(*a), to_pt(*b), color=(0, 0, 0), width=1.0)

    # 文字：制图单位按 4mm/px 直接折算；再按图幅兜一个下限，避免样式里 2.5 的字小到看不见。
    # 含中文时用 PyMuPDF 的内置中文字体，否则中文会整段消失。
    floor_pt = 0.012 * min(w_pt, h_pt)
    for (p, txt, h, rot) in texts:
        size = max(7.0, min(48.0, max((h or 2.5) / PX_MM, floor_pt)))
        snap = int(round(rot / 90.0)) * 90 % 360 if rot else 0
        font = "china-s" if any(ord(c) > 127 for c in txt) else "helv"
        page.insert_text(to_pt(*p), txt, fontsize=size, color=(0, 0, 0), fontname=font,
                         rotate=snap if snap in (0, 90, 180, 270) else 0)

    # 尺寸：量点连线平移到标注线，加 45° 建筑斜标记与数字
    tick = PX_MM * 3
    for e in dims:
        g = _dim_geometry(e, doc)
        (a, b, e1, e2) = _offset_dims(g)
        if a and b:
            page.draw_line(to_pt(*a), to_pt(*b), color=(0, 0, 0), width=0.8)
            if e1 and e2:
                page.draw_line(to_pt(*e1), to_pt(*a), color=(0, 0, 0), width=0.5)
                page.draw_line(to_pt(*e2), to_pt(*b), color=(0, 0, 0), width=0.5)
            for p in (a, b):
                page.draw_line(to_pt(p[0] - tick, p[1] - tick), to_pt(p[0] + tick, p[1] + tick), color=(0, 0, 0), width=0.8)
        if g['text'] and g['at']:
            size = max(7.0, min(48.0, max(g['height'] / PX_MM, floor_pt)))
            pt = to_pt(*g['at'])
            width = 0.55 * size * len(g['text'])
            vertical = bool(a and b) and abs(b[1] - a[1]) > abs(b[0] - a[0])
            if vertical:
                page.insert_text(fitz.Point(pt.x + size / 2, pt.y + width / 2), g['text'], fontsize=size, color=(0, 0, 0), rotate=90)
            else:
                page.insert_text(fitz.Point(pt.x - width / 2, pt.y + size / 2), g['text'], fontsize=size, color=(0, 0, 0))

    pix = page.get_pixmap(dpi=72)  # 1pt = 1px
    target = out_dir / 'underlay.png'
    pix.save(target)
    return {'pages': 1, 'page': 0, 'dpi': 72, 'width': pix.width, 'height': pix.height,
            'mmPerPx': PX_MM, 'origin': [round(minx, 3), round(-maxy, 3)], 'output': str(target),
            'segments': len(lines), 'texts': len(texts), 'dimensions': len(dims)}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('source')
    p.add_argument('--out', required=True)
    p.add_argument('--dpi', type=int, default=200)
    p.add_argument('--page', type=int, default=0)
    a = p.parse_args()
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    suffix = Path(a.source).suffix.lower()
    info = from_dxf(a.source, out) if suffix == '.dxf' else from_pdf(a.source, out, a.dpi, a.page)
    print(json.dumps(info, ensure_ascii=False))
    if info.get('error'):
        sys.exit(2)


if __name__ == '__main__':
    main()
