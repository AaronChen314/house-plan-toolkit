const data=JSON.parse(document.querySelector('#model-data').textContent),svg=document.querySelector('#svg'),ns=svg.namespaceURI;let selected=data.floors[0],box,initial,drag;
document.querySelector('#title').textContent=data.name;document.title=data.name;
function path(p){return [p.outer,...(p.holes||[])].map(r=>'M'+r.map(p=>p.join(',')).join('L')+'Z').join(' ')}
function add(d,fill,meta,stroke='#667d70'){const el=document.createElementNS(ns,'path');el.setAttribute('d',d);el.setAttribute('fill',fill);el.setAttribute('stroke',stroke);el.setAttribute('stroke-width','8');el.setAttribute('fill-rule','evenodd');el.onclick=()=>{document.querySelector('#info').textContent=JSON.stringify(meta,null,2)};svg.append(el);}
function update(){svg.setAttribute('viewBox',box.join(' '))}
function render(){svg.replaceChildren();const all=[];
 for(const [key,fill] of [['slab','#eef0ed'],['walls','#444f49'],['columns','#77877b'],['windows','#a5d4db']])for(const p of selected[key]||[]){add(path(p),fill,{floor:selected.id,kind:key});all.push(...p.outer)}
 for(const it of selected.furniture||[])for(const p of it.footprint)add(path(p),'#e5d8c1',{id:it.id,label:it.label,sourceHandles:it.sourceHandles,heightMm:it.heightMm,heightFrom:it.heightFrom});
 for(const d of selected.doors||[]){
  const leaf = Array.isArray(d.openEnd) ? 'M'+d.hinge.join(',')+'L'+d.openEnd.join(',') : '';
  add('M'+d.hinge.join(',')+'L'+d.closedEnd.join(',')+leaf,'none',d,'#bd7955');
 }
 if(document.querySelector('#trace').checked)for(const t of selected.trace||[]){add('M'+t.points.map(p=>p.join(',')).join('L'),'none',t.source||{sourceHandle:t.handle},'#859791');all.push(...t.points)}
 for(const t of selected.texts||[]){const el=document.createElementNS(ns,'text');el.setAttribute('x',t.at[0]);el.setAttribute('y',t.at[1]);el.setAttribute('font-size',t.height||100);el.setAttribute('fill','#34483b');el.setAttribute('transform',`rotate(${t.rotation||0} ${t.at.join(' ')})`);el.textContent=t.text;el.onclick=()=>document.querySelector('#info').textContent=JSON.stringify(t,null,2);svg.append(el);all.push(t.at)}
 if(!all.length)all.push([0,0],[1000,1000]);const x=all.map(p=>p[0]),y=all.map(p=>p[1]);const min=xs=>xs.reduce((a,b)=>Math.min(a,b),Infinity),max=xs=>xs.reduce((a,b)=>Math.max(a,b),-Infinity);box=[min(x)-200,min(y)-200,max(x)-min(x)+400,max(y)-min(y)+400];initial=[...box];update();}
for(const f of data.floors){const b=document.createElement('button');b.textContent=f.name;b.onclick=()=>{selected=f;render()};document.querySelector('#floors').append(b)}
svg.onwheel=e=>{e.preventDefault();const k=e.deltaY>0?1.1:1/1.1;box=[box[0]+box[2]*(1-k)/2,box[1]+box[3]*(1-k)/2,box[2]*k,box[3]*k];update()};svg.onpointerdown=e=>{drag=[e.clientX,e.clientY,...box];svg.setPointerCapture(e.pointerId)};svg.onpointermove=e=>{if(!drag)return;box[0]=drag[2]-(e.clientX-drag[0])*box[2]/svg.clientWidth;box[1]=drag[3]-(e.clientY-drag[1])*box[3]/svg.clientHeight;update()};svg.onpointerup=svg.onpointercancel=()=>drag=null;
document.querySelector('#fit').onclick=()=>{box=[...initial];update()};document.querySelector('#trace').onchange=render;document.querySelector('#export').onclick=()=>{const a=document.createElement('a'),u=URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)],{type:'image/svg+xml'}));a.href=u;a.download=data.projectId+'-'+selected.id+'.svg';a.click();setTimeout(()=>URL.revokeObjectURL(u),1000)};render();window.spaceDrawing={data};
