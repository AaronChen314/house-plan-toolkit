"""Source-preserving DXF inspection. No semantic recolouring or bearing inference."""
from pathlib import Path
import argparse,json,hashlib,math
import ezdxf
from ezdxf import path as dp,bbox


def _dim_text_height(e,doc):
 try: return float(doc.dimstyles.get(e.dxf.dimstyle).dxf.get('dimtxt',2.5))
 except Exception: return 2.5

def _linear_measure(e):
 "DIMENSION 实体上通常没有 actual_measurement（42），只能按量点与角度算。"
 d=e.dxf;p2=d.get('defpoint2');p3=d.get('defpoint3')
 if p2 is None or p3 is None: return None
 dimtype=int(d.get('dimtype',0))&7
 if dimtype in (0,1):
  if dimtype==0:
   ang=math.radians(d.get('angle',0) or 0);ux,uy=math.cos(ang),math.sin(ang)
  else:
   dx,dy=p3.x-p2.x,p3.y-p2.y;L=math.hypot(dx,dy) or 1;ux,uy=dx/L,dy/L
  return abs((p3.x-p2.x)*ux+(p3.y-p2.y)*uy)
 return math.hypot(p3.x-p2.x,p3.y-p2.y)

def _dimension_row(e,doc):
 """DIMENSION → 可画的行。不展开 *D 块：LibreDWG 转出的 87 条标注常共用同一个匿名块，
 按条展开会重复 87 遍，几何必须从 DIMENSION 自身属性算。"""
 d=e.dxf
 def pt(key):
  p=d.get(key)
  return [round(p.x,3),round(-p.y,3)] if p is not None else None
 p1=pt('defpoint');p2=pt('defpoint2');p3=pt('defpoint3')
 measured=_linear_measure(e)
 raw=(d.get('text','') or '').strip()
 num=f'{measured:.0f}' if measured is not None else ''
 text=raw.replace('<>',num) if raw not in ('','<>') else num
 at=pt('text_midpoint') or ([round((p2[0]+p3[0])/2,3),round((p2[1]+p3[1])/2,3)] if p2 and p3 else p2 or p1)
 return {
  'points':[p for p in (p2,p3) if p],
  'dimLine':[p for p in (p1,p2,p3) if p],
  'text':text,'at':at,'height':round(_dim_text_height(e,doc),3),
  'measurement':round(measured,3) if measured is not None else None,
  'dimtype':int(d.get('dimtype',0))&7
 }

def inspect(source,box=None,expand=True):
 doc=ezdxf.readfile(source);rows=[];issues=[]
 # 块必须展开：装修图把家具/门扇塞进块里，不展开就丢掉带语义图层的东西
 # （实测一张户型图的 1317 个图元全在匿名块 *U 里）。
 # 但嵌套块会爆炸，所以三重设限：深度、同一 INSERT 链不重复、总行数上限。
 MAX_DEPTH=1;MAX_ROWS=20000;MAX_BLOCK=500;truncated=[False];EXPAND=[expand]
 def capped(identity,reason,hard=True):
  # 行数上限才算截断；嵌套块只记一条说明，不当作数据缺失。
  if not hard: issues.append({'id':identity,'message':reason});return
  if not truncated[0]:issues.append({'id':identity,'message':reason})
  truncated[0]=True
 def visit(e,chain=(),layer='0',color=7,depth=0,block_names=()):
  handle=e.dxf.get('handle') or ('virtual-'+str(len(rows)));identity='/'.join((*chain,handle))
  effective_layer=e.dxf.layer if e.dxf.layer!='0' else layer
  aci=e.dxf.get('color',256);resolved=doc.layers.get(effective_layer).color if aci==256 and effective_layer in doc.layers else color if aci==0 else aci
  if e.dxftype()=='INSERT':
   if not EXPAND[0]:
    row={'id':identity,'handle':handle,'blockPath':list(chain),'type':'INSERT','layer':e.dxf.layer,'effectiveLayer':effective_layer,'aci':aci,'resolvedAci':resolved,'linetype':e.dxf.get('linetype','BYLAYER'),'insert':[round(e.dxf.insert.x,3),round(-e.dxf.insert.y,3)],'block':e.dxf.name};rows.append(row);return
   if depth>=MAX_DEPTH: capped(identity,'Nested block kept as reference (depth limit %d)'%MAX_DEPTH,hard=False);return
   # 自引用块（DWG 转换常见：匿名块 *U 里又插入 *U）按名字判环，不能靠 handle。
   if e.dxf.name in block_names:
    capped(identity,'Cyclic block reference %r (not expanded)'%e.dxf.name,hard=False)
    row={'id':identity,'handle':handle,'blockPath':list(chain),'type':'INSERT','layer':e.dxf.layer,'effectiveLayer':effective_layer,'aci':aci,'resolvedAci':resolved,'linetype':e.dxf.get('linetype','BYLAYER'),'insert':[round(e.dxf.insert.x,3),round(-e.dxf.insert.y,3)],'block':e.dxf.name,'cyclic':True};rows.append(row);return
   if handle in chain: capped(identity,'Cyclic block reference');return
   # 图库块：一个块里塞几百上千个符号（实测 3416×1866mm 里有 1317 个图元），
   # 展开只会把家具库当成平面图内容画出来，所以只记引用。
   block_size=len(doc.blocks[e.dxf.name]) if e.dxf.name in doc.blocks else 0
   if block_size>MAX_BLOCK:
    capped(identity,'Block %r kept as reference (library block, %d entities)'%(e.dxf.name,block_size),hard=False)
    row={'id':identity,'handle':handle,'blockPath':list(chain),'type':'INSERT','layer':e.dxf.layer,'effectiveLayer':effective_layer,'aci':aci,'resolvedAci':resolved,'linetype':e.dxf.get('linetype','BYLAYER'),'insert':[round(e.dxf.insert.x,3),round(-e.dxf.insert.y,3)],'block':e.dxf.name,'library':True,'blockSize':block_size};rows.append(row);return
   if len(rows)>=MAX_ROWS: capped(identity,'Entity limit reached (%d)'%MAX_ROWS);return
   # Pair originals with transformed entities when possible; keep block instance path.
   originals=list(doc.blocks[e.dxf.name]);virtual=list(e.virtual_entities(skipped_entity_callback=lambda ent,reason:issues.append({'id':identity,'message':reason})))
   for i,v in enumerate(virtual):
    if len(rows)>=MAX_ROWS: capped(identity,'Entity limit reached (%d)'%MAX_ROWS);break
    original=originals[i].dxf.handle if len(originals)==len(virtual) else 'virtual-'+str(i)
    v.dxf.handle=original;visit(v,(*chain,handle),effective_layer,resolved,depth+1,(*block_names,e.dxf.name))
   for attr in e.attribs:visit(attr,(*chain,handle),effective_layer,resolved,depth+1,(*block_names,e.dxf.name))
   return
  b=bbox.extents([e]);
  if box and b.has_data and (b.extmax.x<box[0] or b.extmin.x>box[2] or b.extmax.y<box[1] or b.extmin.y>box[3]):return
  row={'id':identity,'handle':handle,'blockPath':list(chain),'type':e.dxftype(),'layer':e.dxf.layer,'effectiveLayer':effective_layer,'aci':aci,'resolvedAci':resolved,'linetype':e.dxf.get('linetype','BYLAYER')}
  try:
   if e.dxftype()=='DIMENSION':
    row.update(_dimension_row(e,doc))
    if not row['points'] and not row['at']:
     row['unrenderedReason']='dimension without definition points'
   elif e.dxftype() in ['TEXT','MTEXT','ATTRIB','ATTDEF']:
    p=e.dxf.insert;row.update(text=e.plain_text() if hasattr(e,'plain_text') else e.dxf.text,at=[p.x,-p.y],height=(e.dxf.get('char_height',100) if e.dxftype()=='MTEXT' else e.dxf.get('height',100)),rotation=-e.dxf.get('rotation',0))
   else:row['points']=[[float(p.x),float(-p.y)] for p in dp.make_path(e).flattening(.5)]
  except (TypeError,ValueError,AttributeError) as exc:
   row['unrenderedReason']=str(exc);issues.append({'id':identity,'type':e.dxftype(),'message':'Retained in index; preview geometry unsupported'})
  rows.append(row)
 for e in sorted(doc.modelspace(), key=lambda x: 1 if x.dxftype()=='INSERT' else 0):visit(e)
 return {'schema':'cad-source/v1','truncated':truncated[0],'source':{'file':Path(source).name,'sha256':hashlib.sha256(Path(source).read_bytes()).hexdigest(),'insunits':doc.units},'coordinateSystem':{'x':'right','y':'down','units':'source drawing units','transform':'x=CAD.x; y=-CAD.y; block transforms resolved'},'cropCad':box,'entities':rows,'issues':issues}

if __name__=='__main__':
 p=argparse.ArgumentParser(description=__doc__);p.add_argument('source');p.add_argument('--out',required=True);p.add_argument('--box',nargs=4,type=float);p.add_argument('--no-blocks',action='store_true',help='只索引顶层，不展开块内图元（默认展开顶层块，嵌套块不递归）');a=p.parse_args()
 out=Path(a.out);out.mkdir(parents=True,exist_ok=True)
 data=inspect(a.source,a.box,expand=not a.no_blocks)
 (out/'source.json').write_text(json.dumps(data,ensure_ascii=False,indent=2))
 print(json.dumps({'entities':len(data['entities']),'issues':len(data['issues']),'truncated':data.get('truncated',False),'output':str(out/'source.json')}))
