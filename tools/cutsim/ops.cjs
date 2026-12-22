const fs=require('fs'),cp=require('child_process');globalThis.window=globalThis;const log=console.log;console.log=console.warn=()=>{};
const B=require('./.bundle.cjs');
const P=(id,v)=>({id,type:'polyline',closed:true,vertices:v.map(([x,y,b])=>({x,y,bulge:b||0}))}),C=(id,x,y,r)=>({id,type:'circle',center:{x,y},radius:r});
const rect=(id,x,y,w,h)=>P(id,[[x,y],[x+w,y],[x+w,y+h],[x,y+h]]);
const expl=es=>es.flatMap(e=>e.vertices.map((v,i)=>({id:e.id+'_'+i,type:'line',start:{x:v.x,y:v.y},end:(({x,y})=>({x,y}))(e.vertices[(i+1)%e.vertices.length])})));
const Cshape=P('c',[[0,0],[60,0],[60,15],[15,15],[15,45],[60,45],[60,60],[0,60]]);
const bell=P('b',[[0,0],[30,0],[30,12],[50,12],[50,0],[80,0],[80,30],[50,30],[50,18],[30,18],[30,30],[0,30]]);
const sq=rect('s',0,0,60,40);
// name, op, ents, params, goal: {in:[ents] region to clear, keep:[ents], depth}
const T=[
 ['pocket square (defaults)','pocket',[sq],{},'in'],
 ['pocket square, finish off','pocket',[sq],{finishPass:false},'in'],
 ['pocket with round island','pocket',[sq,C('i',30,20,8)],{},'in'],
 ['pocket two separate squares','pocket',[rect('a',0,0,40,30),rect('b',60,0,30,30)],{},'in'],
 ['pocket C shape','pocket',[Cshape],{},'in'],
 ['pocket dumbbell (6mm neck)','pocket',[bell],{},'in'],
 ['pocket exploded square+island','pocket',expl([sq,rect('i',22,14,14,12)]),{},'in'],
 ['pocket rest 1/4 after 1/2','pocket',[sq],{restMachining:true,previousToolDiameter:12.7},'rest'],
 ['adaptive square','adaptive',[sq],{},'in'],
 ['adaptive with island','adaptive',[sq,C('i',30,20,8)],{},'in'],
 ['contour outside','contour',[Cshape],{},'keep'],
 ['contour outside arc lead-in','contour',[Cshape],{leadInStyle:'arc'},'keep'],
 ['contour inside','contour',[sq],{cutSide:'inside'},'inline'],
 ['contour inside arc lead-in','contour',[sq],{cutSide:'inside',leadInStyle:'arc'},'inline'],
 ['contour inside 5mm hole, 1/4 bit','contour',[C('h',0,0,2.5)],{cutSide:'inside'},'inline'],
 ['contour outside, exploded lines','contour',expl([sq]),{},'keepX'],
 ['contour outside tabs','contour',[sq],{tabs:true},'keep'],
 ['bore 20mm hole','bore',[C('h',0,0,10)],{},'in'],
 ['circular pocket 40mm','circular',[C('h',0,0,20)],{},'in'],
 ['face','face',[sq],{},null],
 ['contour outside keepDown both+tabs','contour',[Cshape],{climb:'both',keepDown:true,tabs:true,totalDepth:9},'keep'],
 ['contour inside dmd tabs','contour',[sq],{cutSide:'inside',tabs:true,tabProfile:'dmd'},'inline'],
 ['pocket helical, both, center','pocket',[sq,C('i',30,20,8)],{leadInStyle:'helical',climb:'both',startFromCenter:true},'in'],
 ['pocket ramp conventional','pocket',[Cshape],{leadInStyle:'ramp',climb:false},'in'],
 ['pocket boss, no stock','pocket',[sq],{cutSide:'outside'},'keep'],
 ['adaptive boss','adaptive',[Cshape],{cutSide:'outside'},'keep'],
 ['adaptive rest','adaptive',[bell],{restMachining:true,previousToolDiameter:12.7},'rest'],
 ['bore small 8mm','bore',[C('h',0,0,4)],{},'in'],
 ['thread M20','thread',[C('h',0,0,10)],{},'rest'],
 ['drill peck','drill',[C('h',0,0,3)],{peckDepth:5},null],
 ['slot ramp','slot',[sq],{},null],
 ['chamfer','chamfer',[sq],{},null],
 ['dogbone','dogbone',[sq],{},null],
];
const res=.2,rows=[];
function sim(name,ents,mv,goal,depth,toolR,sel){let a=1e9,b=1e9,c=-1e9,d=-1e9;for(const m of mv){if(m[1]!=null){a=Math.min(a,m[1]);c=Math.max(c,m[1]);b=Math.min(b,m[2]);d=Math.max(d,m[2])}}for(const e of ents){for(const q of (e.type==='line'?[e.start,e.end]:loop(e))){a=Math.min(a,q.x);c=Math.max(c,q.x);b=Math.min(b,q.y);d=Math.max(d,q.y)}}a-=8;b-=8;c+=8;d+=8;const W=Math.ceil((c-a)/res),H=Math.ceil((d-b)/res);
 const h=Buffer.from(new Float64Array([a,b,res,W,H,mv.length,0,0]).buffer);fs.writeFileSync('o.bin',Buffer.concat([h,Buffer.from(new Float64Array(mv.flat()).buffer)]));
 const o=cp.execFileSync(__dirname+'/sim',['o.bin','o.out']).toString().trim().split(' ').map(Number);const fb=fs.readFileSync('o.out');return{a,b,W,H,o,cut:new Float32Array(fb.buffer,fb.byteOffset,W*H)}}
const loop=e=>e.type==='circle'?B.circleToPoints(e.center,e.radius,360):B.polylineToPoints(e.vertices,true);
const segs=ents=>{const s=[];for(const e of ents){if(e.type==='line'){s.push([e.start.x,e.start.y,e.end.x,e.end.y]);continue}const p=loop(e);for(let i=0;i<p.length-1;i++)s.push([p[i].x,p[i].y,p[i+1].x,p[i+1].y])}return s};
const sd=(S,x,y)=>{let q=1e9,o=false;for(const[a,b,c,d]of S){if((b>y)!==(d>y)&&x<(c-a)*(y-b)/(d-b)+a)o=!o;const u=c-a,v=d-b,t=Math.max(0,Math.min(1,((x-a)*u+(y-b)*v)/(u*u+v*v||1)));q=Math.min(q,Math.hypot(a+t*u-x,b+t*v-y))}return o?q:-q};
module.exports={B,sim,segs,sd,res,log,sq,C,rect,Cshape,P};
const flat=(mvs,R,tn=0,tip=0)=>{let x=null,y=null,z=60;const o=[];for(const m of mvs){if(m.x==null&&m.y==null&&m.z==null)continue;if(x==null){x=m.x??0;y=m.y??0;o.push([1,x,y,60,tn,tip,R])}x=m.x??x;y=m.y??y;z=m.z??z;o.push([m.type==='rapid'?1:0,x,y,z,tn,tip,R])}return o};module.exports.flat=flat;
if(require.main===module){for(const[name,type,ents,par,goal]of T){const p={...B.getDefaultParams(type),...par};let r;try{r=B.generateToolpath({type,selectedIds:ents.map(e=>e.id),params:p},ents,{allEntities:ents})}catch(e){log(name.padEnd(36),'THREW',e.message);continue}
 const R=(p.toolDiameter||6.35)/2,dep=p.totalDepth||10,mv=flat(r.moves,R);if(!mv.length){log(name.padEnd(36),'NO MOVES |',r.warnings.join('; '));continue}
 const s=sim(name,ents,mv);let txt='';if(goal){const S=segs(ents);let g=0,u=0,umax=0;for(let j=0;j<s.H;j++)for(let i=0;i<s.W;i++){const x=s.a+i*res,y=s.b+j*res,q=sd(S,x,y),ct=s.cut[j*s.W+i];const bad=goal.startsWith('keep')?q:-q;if(ct>.1&&bad>.25)g=Math.max(g,bad);if(goal==='in'&&q>.25&&ct<dep-.1){u++;umax=Math.max(umax,q)}}
  txt=`overcut ${g.toFixed(2)}mm`;if(goal==='in')txt+=`  uncut ${(u*res*res).toFixed(0)}mm2 (up to ${umax.toFixed(1)}mm off wall)`}
 log(name.padEnd(36),`rapid hits ${String(s.o[0]).padStart(3)} worst ${s.o[1].toFixed(1)}mm deep`.padEnd(38),txt,r.warnings.length?'| '+r.warnings.join('; ').slice(0,110):'')}}
