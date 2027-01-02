#!/usr/bin/env node
// Checks every street and junction of a city. Put in tools/ and run: node tools/roadcheck.js kosice
'use strict';
const fs=require('fs'),path=require('path'),vm=require('vm');const ROOT=path.join(__dirname,'..');
const city=process.argv[2]||'zilina';
const ctx={console,Math,Date,JSON,Map,Set,Float32Array,Float64Array,Int32Array,Uint8Array,Uint32Array,atob:s=>Buffer.from(s,'base64').toString('latin1'),localStorage:{getItem:()=>null,setItem(){},removeItem(){}},location:{protocol:'file:'}};
ctx.window=ctx;ctx.globalThis=ctx;vm.createContext(ctx);const load=f=>vm.runInContext(fs.readFileSync(path.join(ROOT,f),'utf8'),ctx,{filename:f});
load(`data/${city}.js`);for(const f of ['util','terrain','city','trains','signals','overhead','transit','game'])load(`js/${f}.js`);
vm.runInContext(`var Render={removeVehicle(){},recolor(){}};var UI={toast(m){}};var CITY='${city}';`,ctx);
vm.runInContext('('+check.toString()+')()',ctx);

function check(){
const map=CITY_MAPS[CITY];Terrain.load(map);City.load(map);City.buildDemand();
const B=map.bbox;const ll=(x,z)=>(B[2]-z/110574).toFixed(5)+','+(B[1]+x/(111320*Math.cos((B[0]+B[2])/2*Math.PI/180))).toFixed(5);
const E=City.edges,N=City.nodes,cn=(e)=>ROADS[e.cls][0];const edgeOfMap=(n)=>n.x<60||n.z<60||n.x>Terrain.W-60||n.z>Terrain.D-60;
const rep=(t,l,f,k=6)=>{console.log(`[${t}] ${l.length}`);l.slice(0,k).forEach(x=>console.log('    '+f(x)));};
const nm=e=>(e.name||'(unnamed)')+' ['+cn(e)+' #'+e.id+(e.bridge?' bridge':'')+(e.tunnel?' tunnel':'')+(e.oneway?' 1way':'')+']';const mid=e=>{const q=e.poly.at(e.len/2);return ll(q.x,q.z)};
const isR=e=>e.cls!==PED&&e.cls!==TRAMWAY;
console.log('## '+CITY,'edges',E.length,'road',E.filter(isR).length,'nodes',N.length,'sig ctl',Signals.ctls.length, 'track0',E.filter(e=>e.track0||e.tramOnly).length);
// 1 grade: sampled 10 m
const gr=(e)=>{let g=0;const n=Math.max(1,Math.round(e.len/10));let py=null;for(let k=0;k<=n;k++){const s=e.len*k/n,y=e.bridge||e.tunnel?e.poly.at(s).y:City.profY(e,s);if(py!==null)g=Math.max(g,Math.abs(y-py)/(e.len/n));py=y;}return g;};
for(const e of E)e._g=gr(e);
const lim=[.07,.08,.10,.10,.12,.15,.20,.20,.3,.1,.22,.09];
const off=p=>p.x<30||p.z<30||p.x>Terrain.W-30||p.z>Terrain.D-30;console.log('[streets running past the edge of the ground]',E.filter(e=>isR(e)&&e.pts.some(p=>p.x<0||p.z<0||p.x>Terrain.W||p.z>Terrain.D)).length);
const st=E.filter(e=>e.len>15&&!e.pts.some(off)&&isR(e)&&!e.tunnel&&e._g>lim[e.cls]+.01).sort((a,b)=>b._g/lim[b.cls]-a._g/lim[a.cls]);
const by={};st.forEach(e=>by[cn(e)+(e.bridge?' bridge':'')]=(by[cn(e)+(e.bridge?' bridge':'')]||0)+1);console.log('steep by class',JSON.stringify(by));
rep('too steep',st,e=>nm(e)+' '+(e._g*100).toFixed(0)+'% len '+e.len.toFixed(0)+' '+mid(e),8);
// 2 height step at nodes
const endY=(j)=>{const e=j.e,s=j.fwd?0:e.len;return e.bridge||e.tunnel?e.poly.at(s).y:City.profY(e,s)};
const steps=[];for(const n of N){const a=n.adj.filter(j=>isR(j.e)&&!j.e.tunnel);if(a.length<2)continue;const y=a.map(endY),d=Math.max(...y)-Math.min(...y);if(d>.25)steps.push([d,n,a]);}
steps.sort((a,b)=>b[0]-a[0]);rep('height step between arms at a node >0.25m',steps,([d,n,a])=>d.toFixed(2)+'m '+ll(n.x,n.z)+' '+a.map(j=>nm(j.e)).join(' / '));
// junction tilt: height difference between points 12m out vs node
const tilt=[];for(const n of N){const a=n.adj.filter(j=>isR(j.e)&&!j.e.tunnel&&j.e.len>14);if(n.adj.filter(j=>isR(j.e)).length<3||a.length<3)continue;const g=a.map(j=>{const e=j.e,s=j.fwd?12:e.len-12;const y=e.bridge?e.poly.at(s).y:City.profY(e,s);return (y-endY(j))/12});const m=Math.max(...g.map(Math.abs)),spread=Math.max(...g)-Math.min(...g);if(m>.12)tilt.push([m,n,a]);}
tilt.sort((a,b)=>b[0]-a[0]);rep('junction arms steeper than 12% in first 12 m',tilt,([d,n,a])=>(d*100).toFixed(0)+'% '+ll(n.x,n.z)+' '+a.map(j=>nm(j.e)).join(' / '));
// 3 width jump for straight-through same-name/class
const wj=[];for(const n of N){const a=n.adj.filter(j=>isR(j.e)&&!j.e.tunnel);if(a.length!==2)continue;const [p,q]=a;const d=Math.abs(p.e.width-q.e.width);if(d>=3&&p.e.cls===q.e.cls&&p.e.oneway===q.e.oneway)wj.push([d,n,p,q]);}
wj.sort((a,b)=>b[0]-a[0]);rep('width jump >=3m mid-road',wj,([d,n,p,q])=>p.e.width.toFixed(1)+' -> '+q.e.width.toFixed(1)+' '+nm(p.e)+' '+ll(n.x,n.z));
// 4 dead ends of bigger roads
const de=N.filter(n=>{const a=n.adj.filter(j=>isR(j.e));return a.length===1&&a[0].e.cls<=4&&!edgeOfMap(n)});rep('dead end, class<=4, away from map edge',de,n=>nm(n.adj.find(j=>isR(j.e)).e)+' '+ll(n.x,n.z),8);
// oneway traps
const tr=N.filter(n=>{const a=n.adj.filter(j=>isR(j.e));if(a.length<2||edgeOfMap(n))return false;const inn=a.some(j=>!j.e.oneway||!j.fwd),out=a.some(j=>!j.e.oneway||j.fwd);return !inn||!out});rep('one-way trap (only in or only out)',tr,n=>n.adj.map(j=>nm(j.e)).join(' / ')+' '+ll(n.x,n.z));
const cut=E.filter(e=>isR(e)&&!e.mainRoad);const cl=cut.filter(e=>e.cls<=6).reduce((a,e)=>a+e.len,0),al=E.filter(e=>isR(e)&&e.cls<=6).reduce((a,e)=>a+e.len,0);console.log(`[cut off from bus network] ${cut.length} streets; ${(cl/1000).toFixed(1)} of ${(al/1000).toFixed(0)} km`);
// not near boundary
rep('cut off, class<=5, interior',cut.filter(e=>e.cls<=5&&!edgeOfMap(e.a)&&!edgeOfMap(e.b)).sort((a,b)=>b.len-a.len),e=>nm(e)+' '+e.len.toFixed(0)+'m '+mid(e));
// 5 crossing at grade without a node
const cells=new Map(),segs=[];for(const e of E){if(!isR(e)||e.tunnel)continue;for(let i=1;i<e.pts.length;i++){const a=e.pts[i-1],b=e.pts[i];const id=segs.push({e,a,b,s:e.poly.cum[i-1]})-1;const x0=Math.floor(Math.min(a.x,b.x)/40),x1=Math.floor(Math.max(a.x,b.x)/40),z0=Math.floor(Math.min(a.z,b.z)/40),z1=Math.floor(Math.max(a.z,b.z)/40);for(let x=x0;x<=x1;x++)for(let z=z0;z<=z1;z++){const k=x*1e5+z;(cells.get(k)||cells.set(k,[]).get(k)).push(id);}}}
const seen=new Set(),cr=[],low=[];for(const l of cells.values())for(let i=0;i<l.length;i++)for(let j=i+1;j<l.length;j++){const p=segs[l[i]],q=segs[l[j]];if(p.e===q.e||p.e.a===q.e.a||p.e.a===q.e.b||p.e.b===q.e.a||p.e.b===q.e.b)continue;const k=Math.min(p.e.id,q.e.id)+'-'+Math.max(p.e.id,q.e.id);if(seen.has(k))continue;const rx=p.b.x-p.a.x,rz=p.b.z-p.a.z,sx=q.b.x-q.a.x,sz=q.b.z-q.a.z,D=rx*sz-rz*sx;if(Math.abs(D)<1e-6)continue;const t=((q.a.x-p.a.x)*sz-(q.a.z-p.a.z)*sx)/D,u=((q.a.x-p.a.x)*rz-(q.a.z-p.a.z)*rx)/D;if(t<0||t>1||u<0||u>1)continue;seen.add(k);const Y=(o,t)=>{const s=o.s+t*Math.hypot(o.b.x-o.a.x,o.b.z-o.a.z);return o.e.bridge?o.e.poly.at(s).y:City.profY(o.e,s)};const d=Math.abs(Y(p,t)-Y(q,u)),x=p.a.x+rx*t,z=p.a.z+rz*t;if(!p.e.bridge&&!q.e.bridge)cr.push([d,p.e,q.e,x,z]);else if(d<4.2)low.push([d,p.e,q.e,x,z]);}
rep('roads crossing with no junction and no bridge',cr,([d,p,q,x,z])=>nm(p)+' x '+nm(q)+' dy '+d.toFixed(1)+' '+ll(x,z));
rep('bridge clearance over road <4.2 m',low.sort((a,b)=>a[0]-b[0]),([d,p,q,x,z])=>d.toFixed(1)+'m '+nm(p)+' x '+nm(q)+' '+ll(x,z),8);
// 6 bends: radius over ~12 m chord inside main roads
// 7 roads through buildings
const bl=map.buildings.filter(b=>map.bclasses[b[0]]!==undefined).map(b=>{const P=[];for(let i=2;i<b.length;i+=2)P.push([b[i]/10,b[i+1]/10]);return P;});const bg=new Map();bl.forEach((P,i)=>{const xs=P.map(p=>p[0]),zs=P.map(p=>p[1]);for(let x=Math.floor(Math.min(...xs)/40);x<=Math.floor(Math.max(...xs)/40);x++)for(let z=Math.floor(Math.min(...zs)/40);z<=Math.floor(Math.max(...zs)/40);z++){const k=x*1e5+z;(bg.get(k)||bg.set(k,[]).get(k)).push(i);}});
const ins=(P,x,z)=>{let c=false;for(let i=0,j=P.length-1;i<P.length;j=i++)if((P[i][1]>z)!==(P[j][1]>z)&&x<(P[j][0]-P[i][0])*(z-P[i][1])/(P[j][1]-P[i][1])+P[i][0])c=!c;return c;};
const hit=(x,z)=>(bg.get(Math.floor(x/40)*1e5+Math.floor(z/40))||[]).some(i=>!(City.open&&City.open.has(i))&&ins(bl[i],x,z));         // (not those with an opening for the street, or a roof on posts)
const th=[],ed=[];for(const e of E){if(!isR(e)||e.tunnel||e.bridge)continue;let c=0,w=0;for(let s=1;s<e.len;s+=2){const q=e.poly.at(s);if(hit(q.x,q.z))c+=2;else for(const sd of[-1,1])if(hit(q.x-q.dz*sd*(e.width/2-.3),q.z+q.dx*sd*(e.width/2-.3))){w+=2;break;}}if(c>=4)th.push([c,e]);if(w>=6)ed.push([w,e]);}
th.sort((a,b)=>b[0]-a[0]);ed.sort((a,b)=>b[0]-a[0]);rep('street centre runs through a building >=4m',th,([c,e])=>c+'m '+nm(e)+' '+mid(e));console.log('   of class<=6:',th.filter(t=>t[1].cls<=6).length);rep('asphalt edge cuts into buildings >=6m',ed,([c,e])=>c+'m w='+e.width.toFixed(1)+' '+nm(e)+' '+mid(e));console.log('   of class<=6:',ed.filter(t=>t[1].cls<=6).length);
// ---------- intersections
// roundabouts: closed loops of oneway edges, perimeter 40..260, turning one way
const inLoop=new Map(),rb=[];for(const e0 of E){if(!e0.oneway||!isR(e0)||inLoop.has(e0))continue;const path=[e0];let n=e0.b,L=e0.len,ok=false;for(let g=0;g<24&&L<280;g++){if(n===e0.a){ok=true;break;}const l=path[path.length-1],d=City.leaveDir(l,false);let b=null,bd=-9;for(const j of n.adj){if(!j.fwd||!j.e.oneway||!isR(j.e))continue;const v=City.leaveDir(j.e,true),ux=-d[0],uz=-d[1];const cross=ux*v[1]-uz*v[0],dot=ux*v[0]+uz*v[1];const a=Math.atan2(-cross,dot);if(a>-.35&&a>bd&&a<1.9){bd=a;b=j;}}if(!b||path.includes(b.e))break;path.push(b.e);L+=b.e.len;n=b.to;}
 if(!ok||L<40)continue;let A=0;const P=path.flatMap(e=>e.pts.slice(1));P.forEach((p,i)=>{const q=P[(i+1)%P.length];A+=p.x*q.z-q.x*p.z});const comp=4*Math.PI*Math.abs(A/2)/(L*L);if(comp<.8)continue;path.forEach(e=>inLoop.set(e,1));const ns=path.map(e=>e.a);const sg=ns.filter(n=>Signals.byNode.has(n));rb.push({L,ns,sg,path,x:P.reduce((a,p)=>a+p.x,0)/P.length,z:P.reduce((a,p)=>a+p.z,0)/P.length,ext:ns.reduce((a,n)=>a+n.adj.filter(j=>isR(j.e)&&!path.includes(j.e)).length,0)});}
console.log('[roundabouts found]',rb.length,'with traffic lights on them:',rb.filter(r=>r.sg.length).length);rb.filter(r=>r.sg.length).slice(0,8).forEach(r=>console.log('    diam '+(r.L/Math.PI).toFixed(0)+'m lit nodes '+r.sg.length+' '+nm(r.path[0])+' '+ll(r.x,r.z)));
// signals: closeness of controllers
const C=Signals.ctls;let close=[];for(let i=0;i<C.length;i++)for(let j=i+1;j<C.length;j++){const d=Math.hypot(C[i].x-C[j].x,C[i].z-C[j].z);if(d<60&&C[i].sync!==C[j].sync)close.push([d,C[i],C[j]]);}rep('separate traffic lights <60 m apart, not coordinated',close.sort((a,b)=>a[0]-b[0]),([d,a,b])=>d.toFixed(0)+'m '+ll(a.x,a.z),4);
const big=C.filter(c=>c.nodes.length>=6||c.nodes.some(n=>Math.hypot(n.x-c.x,n.z-c.z)>60));rep('one controller sprawling over a huge area (>=6 nodes or >60 m from middle)',big.sort((a,b)=>b.nodes.length-a.nodes.length),c=>c.nodes.length+' nodes, '+c.appr.length+' approaches '+ll(c.x,c.z));
// lights: three-or-more-way phase conflicts: two approaches in the same phase crossing at an angle (not opposite, not same)
const conf=[];for(const c of C){let w=0,pr;for(const a of c.appr)for(const b of c.appr){if(a===b||a.phase!==b.phase)continue;let d=Math.abs(Math.atan2(Math.sin(a.ang-b.ang),Math.cos(a.ang-b.ang)));d=Math.min(d,Math.PI-d);if(d>w){w=d;pr=[a,b];}}if(w>.9)conf.push([w,c,pr]);}rep('crossing approaches green at the same time (>52 deg)',conf.sort((a,b)=>b[0]-a[0]),([w,c,p])=>(w*57.3).toFixed(0)+' deg '+nm(p[0].e)+' & '+nm(p[1].e)+' '+ll(c.x,c.z));
// stop line beyond street length / inside neighbour
const sb=[];for(const c of C)for(const a of c.appr)if(a.node.stopBack>a.e.len-3)sb.push([a,c]);rep('approach shorter than its stop line: light never applies',sb,([a,c])=>nm(a.e)+' len '+a.e.len.toFixed(0)+' stop '+a.node.stopBack.toFixed(0)+' '+ll(a.node.x,a.node.z),4);
const tcount=C.filter(c=>c.nodes.length===1&&c.nodes[0].adj.filter(j=>isR(j.e)).length===3).length;console.log('lights at plain 3-way junctions:',tcount,'of',C.length);
// real unsignalled priority: count junctions >=3 without lights
console.log('junctions (3+ roads):',N.filter(n=>n.adj.filter(j=>isR(j.e)).length>=3).length,' without lights',N.filter(n=>n.adj.filter(j=>isR(j.e)).length>=3&&!Signals.byNode.has(n)).length);
// acute angles
const ac=[];for(const n of N){const a=n.adj.filter(j=>isR(j.e)&&j.e.len>12);for(let i=0;i<a.length;i++)for(let k=i+1;k<a.length;k++){if(a[i].e===a[k].e)continue;const u=City.leaveDir(a[i].e,a[i].fwd),v=City.leaveDir(a[k].e,a[k].fwd),d=Math.acos(Math.max(-1,Math.min(1,u[0]*v[0]+u[1]*v[1])))*57.3;if(d<8)ac.push([d,n,a[i].e,a[k].e]);}}rep('two streets leave a junction nearly on top of each other (<8 deg)',ac.sort((a,b)=>a[0]-b[0]),([d,n,p,q])=>d.toFixed(0)+' deg '+nm(p)+' & '+nm(q)+' '+ll(n.x,n.z));
// tiny edges between junctions
const ti=E.filter(e=>isR(e)&&e.len<Math.min(8,e.width)&&e.a.adj.length>=3&&e.b.adj.length>=3&&e.cls<=6);rep('junctions closer than the road is wide (surfaces overlap)',ti,e=>nm(e)+' len '+e.len.toFixed(1)+' w '+e.width.toFixed(1)+' '+mid(e),4);
// 8 bus U-turns: random mainroad routes
let R=mulberry32(5),legs=0,ut=0,sh=0,det=0,exs=[],exd=[];const M=E.filter(e=>e.mainRoad&&e.cls>=2&&e.cls<=6&&e.len>40);for(let i=0;i<400;i++){const a=M[Math.floor(R()*M.length)],p=a.poly.at(a.len/2);const near=M.filter(f=>{const q=f.a;const d=Math.hypot(q.x-p.x,q.z-p.z);return d>350&&d<600});if(near.length<2)continue;const b=near[Math.floor(R()*near.length)],c=near[Math.floor(R()*near.length)];if(b===c)continue;const P=e=>({e,s:e.len/2,x:e.poly.at(e.len/2).x,z:e.poly.at(e.len/2).z});const q=(e,n)=>({...P(e),name:n});const pl=Net.planLine('bus',[q(b,'b'),q(a,'a'),q(c,'c')],'solo');const r1=City.route('bus',P(b),P(a),{wire:()=>true,track:()=>false});if(!r1||!pl.ok)continue;legs++;
 // (the whole line planned as the game does: does it turn back at the stop in the middle, and could it do otherwise?)
 if(pl.dirs.some(d=>d.spans.some((s,k)=>k&&d.spans[k-1].e===s.e&&d.spans[k-1].fwd!==s.fwd))){ut++;if(!pl.spins.length)exs.push(a);}
 const r=r1;for(let k=1;k<r.length;k++){const u=City.leaveDir(r[k-1].e,r[k-1].s1<r[k-1].s0),v=City.leaveDir(r[k].e,r[k].s1>r[k].s0);if(u[0]*v[0]+u[1]*v[1]>.94){sh++;break;}}
 const L=r1.reduce((s,q)=>s+Math.abs(q.s1-q.s0),0),B0=P(b),A0=P(a),D=Math.hypot(B0.x-A0.x,B0.z-A0.z);if(L>3*D&&L>D+800)exd.push([L/D,L,b,a]);}
console.log('[bus lines sampled]',legs,'lines turning round on the spot at the middle stop:',ut,'of those with another way:',exs.length,'; hairpin >160 deg at a junction:',sh,'; detour >3x:',exd.length);exd.sort((a,b)=>b[0]-a[0]).slice(0,4).forEach(([k,L,b,a])=>console.log('    '+k.toFixed(1)+'x '+L.toFixed(0)+'m '+nm(b)+' -> '+nm(a)+' '+mid(a)));

}
