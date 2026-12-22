const {B,sim,log,sq,C,P,flat}=require('./ops.cjs');const fs=require('fs');const {cs}=B;
const f=fs.readFileSync(''+(process.env.CUTSIM_FONT||'/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf')+''),font=B.loadFontFromArrayBuffer(f.buffer.slice(f.byteOffset,f.byteOffset+f.length));const txt=B.textToArcPolylines(font,'Rg',30,.02).map((p,i)=>({id:'t'+i,type:'polyline',...p}));
const T=(a,tip)=>({topZ:0,safeZ:12,pocketDepth:9.5,mirror:'none',passes:{taperContour:{enabled:true,tipDia:tip,angle:a,bitDia:6.35},taperCleanup:{enabled:true,tipDia:tip,angle:a,bitDia:6.35},detailEndmill:{enabled:true,diameter:1.5875},bulkEndmill:{enabled:true,diameter:6.35}}});
(async()=>{for(const[n,type,e,p,c]of[['V-carve 60','vcarve5',txt,{...B.getDefaultParams('vcarve5'),halfAngle:30,toolDiameter:12.7}],['pocket ramp','pocket',[sq,C('i',30,20,8)],{...B.getDefaultParams('pocket'),leadInStyle:'ramp'}],['contour tabs','contour',[sq],{...B.getDefaultParams('contour'),tabs:true,tabProfile:'dmd'}],['tapered pocket ball','taperedpocket',txt,T(10.18,.5)],['tapered plug V30','taperedplug',txt,{...T(30,0),cutSide:'outside'}]]){
 const op={id:'o',name:n,type,enabled:true,selectedIds:e.map(x=>x.id),params:p};op.toolpath=B.generateToolpath(op,e,{allEntities:e});const passes=cs.previewPasses([op],[]);const mv=[];for(const q of passes){const k=q.cutter;q.moves.forEach((m,i)=>mv.push([i&&!m.rapid?0:1,m.x,m.y,i?m.z:60,k.tan,k.ball?-k.br:k.tan>0?k.flatR:0,Math.min(k.R,50)]))}
 const s=sim(n,e,mv);const g={x0:s.a,y0:s.b,res:.2,W:s.W,H:s.H};const t=Date.now();const S=cs.createSim(g,0);await cs.runSim(S,passes,0,Infinity);let mx=0,big=0,sum=0;for(let i=0;i<s.cut.length;i++){const d=Math.abs(s.cut[i]-S.depth[i]);mx=Math.max(mx,d);sum+=d;if(d>.1)big++}
 log(n.padEnd(22),'mean diff',(sum/s.cut.length).toFixed(4),'cells off by >.1mm',(100*big/s.cut.length).toFixed(2)+'%','max',mx.toFixed(2),'rapid hits',S.hits.length,(Date.now()-t)+'ms')}
 const c=(n,mv,params={toolDiameter:6.35},type='pocket',want=true)=>{const op={id:'b',name:n,type,enabled:true,params,toolpath:{moves:mv}};const S=cs.createSim({x0:-15,y0:-15,res:.1,W:520,H:300},0);return cs.runSim(S,cs.previewPasses([op],[]),0,Infinity).then(()=>log((S.hits.length>0)===want?'ok  ':'FAIL',n.padEnd(44),'hits',S.hits.length,S.hits[0]?S.hits[0].deep.toFixed(2)+'mm':''))};
 const R=(x,y,z)=>({type:'rapid',x,y,z}),F=(x,y,z)=>({type:'feed',x,y,z});
 await c('sloping rapid through wood',[R(0,0,5),F(0,0,-3),R(20,0,-2.5),R(20,0,5)]);
 await c('level rapid through wood',[R(0,0,5),F(0,0,-3),R(20,0,-3),R(20,0,5)]);
 await c('rapid plunge into wood',[R(0,0,5),R(0,0,-3),R(0,0,5)]);
 await c('diagonal lift out of a pocket',[R(0,0,5),F(0,0,-8),R(25,10,5)]);
 await c('sideways 2.8mm at depth (old pocket bug)',[R(0,0,5),F(0,0,-3),F(10,0,-3),R(10,2.8,-2.5),F(10,2.8,-3),R(10,2.8,5)]);
 await c('V-bit rapid through wood',[R(0,0,5),F(0,0,-3),R(20,0,-3),R(20,0,5)],{halfAngle:30,toolDiameter:12.7},'vcarve5');
 await c('straight up (safe)',[R(0,0,5),F(0,0,-3),F(20,0,-3),R(20,0,5)],undefined,'pocket',false);
 await c('back along a cut groove (safe)',[R(0,0,5),F(0,0,-3),F(20,0,-3),R(0,0,-3),R(0,0,5)],undefined,'pocket',false);
 await c('above the wood (safe)',[R(0,0,5),F(0,0,-3),R(0,0,1),R(20,0,1)],undefined,'pocket',false);
})()
