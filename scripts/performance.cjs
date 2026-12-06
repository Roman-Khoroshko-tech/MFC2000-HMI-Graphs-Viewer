const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {pathToFileURL}=require('node:url');

const root=path.resolve(__dirname,'..');
const output=path.join(root,'tmp','performance');
const browser=process.env.HMI_CHROME||[
 process.env.PROGRAMFILES&&path.join(process.env.PROGRAMFILES,'Google/Chrome/Application/chrome.exe'),
 process.env['PROGRAMFILES(X86)']&&path.join(process.env['PROGRAMFILES(X86)'],'Microsoft/Edge/Application/msedge.exe'),
 '/usr/bin/google-chrome','/usr/bin/chromium','/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
].find(file=>file&&fs.existsSync(file));
const repeats=Number(process.env.HMI_REPEATS||3);
const scenarios=[
 {name:'350k-complete-1s',rows:350000,signals:7,seconds:1},
 {name:'350k-gaps-5s',rows:350000,signals:8,seconds:5,gaps:true},
 {name:'1000k-complete-5s',rows:1000000,signals:8,seconds:5},
 {name:'1000k-gaps-10s',rows:1000000,signals:8,seconds:10,gaps:true}
];

function createCsv({name,rows,signals,seconds,gaps}){
 const file=path.join(output,name+'.csv'),fd=fs.openSync(file,'w');
 const base=Date.UTC(2026,0,1);
 const headers=['Frequency [Hz](float)','Motor Curr [A](float)','Motor Volt [V](float)','Cells Temp [°C](float)',
  'Trafo Temp [°C](float)','Grid Voltage [V](float)','Curr. line [A](float)','Actual Variable [%](float)'];
 const lines=['Timestamp,'+headers.slice(0,signals).join(',')+'\n'];
 try{
  for(let i=0;i<rows;i++){
   let index=i;
   if(gaps){
    // Swap adjacent timestamps, repeat others, and insert an outage every 8192 samples.
    if(i%16384===101)index++;
    else if(i%16384===102||i%4096===201)index--;
    index+=Math.floor(i/8192)*50;
   }
   let line=new Date(base+index*seconds*1000).toISOString().slice(0,19).replace('T',' ');
   for(let c=0;c<signals;c++){
    const value=(i+c*11)%4093===1?1000+c:Math.sin(i/(31+c*23))*30+50+c*22;
    line+=','+(gaps&&(i+c*13)%64===0?'':value.toFixed(2));
   }
   lines.push(line+'\n');
   if(lines.length>=8192){fs.writeSync(fd,lines.join(''));lines.length=0;}
  }
  fs.writeSync(fd,lines.join(''));
 }finally{fs.closeSync(fd);}
 return {file,bytes:fs.statSync(file).size};
}

function connect(chrome){
 let sequence=0,buffer='';
 const pending=new Map();
 function fail(error){for(const request of pending.values())request.reject(error);pending.clear();}
 chrome.on('error',fail);
 chrome.on('exit',code=>fail(Error('Chromium exited with code '+code)));
 chrome.stdio[3].on('error',fail);
 chrome.stdio[4].setEncoding('utf8').on('data',chunk=>{
  buffer+=chunk;
  let end;
  while((end=buffer.indexOf('\0'))>=0){
   const message=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);
   const request=pending.get(message.id);
   if(!request)continue;
   pending.delete(message.id);
   if(message.error)request.reject(Error(message.error.message));else request.resolve(message.result);
  }
 });
 return (method,params={},sessionId)=>new Promise((resolve,reject)=>{
  const id=++sequence;
  pending.set(id,{resolve,reject});
  chrome.stdio[3].write(JSON.stringify({id,method,params,sessionId})+'\0');
 });
}

// Runs inside the actual viewer. The only instrumentation is timestamping
// the Worker messages and timing app animation-frame callbacks.
function installProbe(){
 const nativeFrame=requestAnimationFrame.bind(window);
 const frames=[];
 let trace=null;
 window.requestAnimationFrame=callback=>nativeFrame(t=>{
  const start=performance.now();
  try{callback(t);}finally{frames.push(performance.now()-start);}
 });
 const original=workerMain.toString();
 const legacy=!original.includes("progress:'progressParse'");
 const beforeWorker=`const post=self.postMessage.bind(self),nativeText=Blob.prototype.text;
  let phases={};
  Blob.prototype.text=async function(){
   const text=await nativeText.call(this);
   phases.parse=performance.now();
   return text;
  };
  self.postMessage=(msg,buffers)=>{
   if(msg.progress==='progressRead')phases.read=performance.now();
   if(msg.progress==='progressSort')phases.sort=performance.now();
   if(msg.progress==='progressScale'&&!${legacy})phases.prepare=performance.now();
   if(msg.data)msg.perf={...phases,done:performance.now()};
   post(msg,buffers||[]);
  };`;
 const body=legacy?original.replace('const deltas=[];', 'phases.prepare=performance.now();const deltas=[];'):original;
 workerMain=()=>{};
 // The benchmark worker wrapper needs to travel in the same Blob as workerMain.
 workerMain.toString=()=>`function(){${beforeWorker}(${body})();}`;
 const RealWorker=Worker;
 window.Worker=class extends RealWorker{
  constructor(url){
   super(url);
   this.addEventListener('message',e=>{
    if(e.data.perf&&trace)trace.worker=e.data.perf;
   });
  }
 };
 const originalMount=mountData;
 mountData=d=>{
  const start=performance.now();
  originalMount(d);
  if(trace)trace.mount=performance.now()-start;
 };
 const waitFrame=()=>new Promise(resolve=>nativeFrame(resolve));
 async function settle(){await waitFrame();await waitFrame();}
 function buffers(){
  const arrays=[data.times];
  for(const series of data.series){
   arrays.push(series.values);
   if(series.runs)arrays.push(series.runs);
   for(const level of series.levels)arrays.push(...Object.values(level).filter(ArrayBuffer.isView));
  }
  return [...new Set(arrays.map(a=>a.buffer))].reduce((sum,b)=>sum+b.byteLength,0)/1048576;
 }
 const changeMode=combined=>{
  $('combineCharts').checked=combined;
  $('combineCharts').dispatchEvent(new Event('change'));
 };
 async function sample(action){
  frames.length=0;
  const start=performance.now();
  action();
  await settle();
  return {work:frames.reduce((sum,v)=>sum+v,0),latency:performance.now()-start};
 }
 function pointer(canvas,fraction){
  const rect=canvas.getBoundingClientRect();
  canvas.dispatchEvent(new PointerEvent('pointermove',{clientX:rect.left+rect.width*fraction,clientY:rect.top+80,pointerType:'mouse'}));
 }
 window.perfProbe={
  async start(){await settle();trace={start:performance.now()};frames.length=0;},
  async finish(rows){
   const deadline=performance.now()+90000;
   while(!$('loading').hidden){
    if(performance.now()>deadline)throw Error('Loading timed out');
    await new Promise(resolve=>setTimeout(resolve,10));
   }
   await settle();
   if(data.rows!==rows||!trace.worker)throw Error('Unexpected archive: '+$('error').textContent);
   const {read,parse,sort,prepare,done}=trace.worker;
   const result={
    read:parse-read,parse:(sort??prepare)-parse,sort:sort===undefined?null:prepare-sort,prepare:done-prepare,
    mount:trace.mount,firstPaint:frames[0],open:performance.now()-trace.start,buffers:buffers(),
    points:collect(data.series[0],0,data.rows-1,1000,...(collect.length===4?[]:[data.times])).length,
    span:view[1]-view[0],gaps:data.gaps,duplicates:data.duplicates,missing:data.missing
   };
   trace=null;
   return result;
  },
  async interactions(combined){
   const modeEntry=await sample(()=>{reset();changeMode(combined);});
   const canvas=combined?combinedPlot.canvas:charts[0].canvas;
   const zoom=await sample(()=>canvas.dispatchEvent(new WheelEvent('wheel',{ctrlKey:true,deltaY:-150,clientX:700,cancelable:true})));
   const scroll=await sample(()=>$('nextBtn').click());
   const hover=await sample(()=>pointer(canvas,.37));
   $('measureMode').click();
   setMeasurement('A',nearest(view[0]+.2*(view[1]-view[0])));
   setMeasurement('B',nearest(view[0]+.7*(view[1]-view[0])));
   const measure=await sample(()=>{
    for(const key of ['a','ArrowRight','b','ArrowRight'])canvas.dispatchEvent(new KeyboardEvent('keydown',{key,cancelable:true}));
   });
   $('measureMode').click();await settle();
   return {modeEntry,zoom,scroll,hover,measure};
  }
 };
}

async function openPage(send,file){
 const {targetId}=await send('Target.createTarget',{url:'about:blank'});
 const {sessionId}=await send('Target.attachToTarget',{targetId,flatten:true});
 const call=(method,params)=>send(method,params,sessionId);
 const evaluate=async expression=>{
  const result=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
  if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);
  return result.result.value;
 };
 await call('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
 await call('Page.bringToFront');
 await call('Page.navigate',{url:pathToFileURL(file).href});
 for(let i=0;i<100;i++){
  if(await evaluate('!!window.HMIApp'))break;
  await new Promise(resolve=>setTimeout(resolve,50));
 }
 assert.equal(await evaluate('!!window.HMIApp'),true);
 await call('Performance.enable');
 async function select(file){
  const {root:{nodeId}}=await call('DOM.getDocument',{depth:0});
  const input=await call('DOM.querySelector',{nodeId,selector:'#fileInput'});
  await call('DOM.setFileInputFiles',{nodeId:input.nodeId,files:[file]});
 }
 return {call,evaluate,select,close:()=>send('Target.closeTarget',{targetId})};
}

function median(values){
 const v=values.filter(Number.isFinite).sort((a,b)=>a-b),mid=Math.floor(v.length/2);
 return !v.length?null:+((v[mid]+v[v.length-1-mid])/2).toFixed(2);
}
function summarize(samples){
 const first=samples[0];
 const result={};
 for(const [key,value] of Object.entries(first)){
  if(value&&typeof value==='object'){
   result[key]={};
   for(const [action,metric] of Object.entries(value)){
    result[key][action]=Object.fromEntries(Object.keys(metric).map(stat=>
     [stat,median(samples.map(s=>s[key][action][stat]))]));
   }
  }else result[key]=median(samples.map(s=>s[key]));
 }
 return result;
}


async function smoke(page,fixtures){
 const {call,evaluate:e,select}=page;
 const first=fixtures[0],big=fixtures.at(-1);
 const wait=()=>e(`(async()=>{
  const deadline=performance.now()+90000;
  while(!$('loading').hidden&&performance.now()<deadline)await new Promise(r=>setTimeout(r,15));
  await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
  return {rows:data.rows,file:data.fileName,error:$('error').hidden?'':$('error').textContent};
 })()`);
 async function memory(){
  await call('HeapProfiler.collectGarbage');
  const sample=await call('Runtime.getHeapUsage');
  return {heapMiB:median([sample.usedSize/1048576]),backingMiB:median([sample.backingStorageSize/1048576])};
 }
 await select(first.file);
 assert.equal((await wait()).rows,first.rows);
 const firstMemory=await memory();
 await e("$('combineCharts').click();$('measureMode').click()");
 const coords=await e(`(async()=>{
  const canvas=combinedPlot.canvas;
  canvas.scrollIntoView({block:'center'});
  await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
  const {left,top}=canvas.getBoundingClientRect(),g=combinedPlot.geometry;
  const overlay=combinedPlot.overlay.getBoundingClientRect();
  if(overlay.left!==left||overlay.top!==top||overlay.width!==canvas.getBoundingClientRect().width)throw Error('Misaligned cursor plane');
  return [.15,.45,.55,.75].map(f=>({x:left+g.left+g.pw*f,y:top+g.top+80}));
 })()`);
 async function mouse(type,point,buttons=type==='mousePressed'?1:0){
  await call('Input.dispatchMouseEvent',{type,...point,buttons,
   ...(type==='mouseMoved'?{}:{button:'left',clickCount:1})});
 }
 const paint=()=>e('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
 await mouse('mouseMoved',coords[0]);
 assert.equal(await e("hover>=0&&HMIApp.inspect().hover.values[0]===data.series[0].values[hover]"),true);
 for(const point of coords.slice(0,2)){
  await mouse('mouseMoved',point);await mouse('mousePressed',point);await mouse('mouseReleased',point);
  await paint();
 }
 const before=await e('HMIApp.inspect().measurement');
 assert.ok(before.delta>0);
 for(const [start,end,key] of [[0,2,'A'],[1,3,'B']]){
  await mouse('mouseMoved',coords[start]);await mouse('mousePressed',coords[start]);
  assert.equal(await e('drag?.measurement'),key);
  await mouse('mouseMoved',coords[end],1);await mouse('mouseReleased',coords[end]);
  await paint();
  const after=await e('HMIApp.inspect().measurement');
  assert.notEqual(after[key],before[key]);
 }
 const delta=await e('HMIApp.inspect().measurement.delta');
 await e("setManualY(charts[0],0,100);$('zoomInBtn').click();$('nextBtn').click();$('combineCharts').click();document.querySelector('[data-et-theme]').click()");
 assert.equal(await e('HMIApp.inspect().measurement.delta'),delta);
 assert.deepEqual(await e('charts[0].yRange'),[0,100]);
 await select(big.file);
 assert.equal(await e("!$('loading').hidden&&document.activeElement===$('cancelLoad')"),true);
 await e("$('cancelLoad').click()");
 assert.equal(await e("worker===null&&!$('workspace').inert&&document.activeElement===$('openBtn')"),true);
 assert.equal((await wait()).file,path.basename(first.file));
 assert.equal(await e('HMIApp.inspect().measurement.delta'),delta);
 await select(big.file);
 await select(first.file);
 assert.equal((await wait()).file,path.basename(first.file));
 const reopenedMemory=await memory();
 const bad=path.join(output,'invalid.csv');
 fs.writeFileSync(bad,'Timestamp,A\n2026-01-01 00:00:00,"1"2\n');
 await select(bad);
 const invalid=await wait();
 assert.ok(invalid.error);
 assert.equal(invalid.file,path.basename(first.file));
 await select(big.file);
 assert.equal((await wait()).rows,big.rows);
 const replacementMemory=await memory();
 console.log(JSON.stringify({firstMemory,reopenedMemory,replacementMemory}));
 assert.equal(await e('data.times.at(-1)-data.times[0]>100*86400000&&data.gaps>0&&data.duplicates>0&&data.sorted'),true);
 assert.equal(await e('HMIApp.inspect().measurement.delta'),null);
 assert.equal(await e("document.querySelectorAll('#charts .plot-overlay').length"),big.signals);
 // Save a local preview after real pointer events in combined mode.
 await e("$('combineCharts').click();$('measureMode').click();setMeasurement('A',data.rows/4);setMeasurement('B',data.rows/2);combinedPlot.canvas.scrollIntoView({block:'center'})");
 await wait();
 const {data:screenshot}=await call('Page.captureScreenshot',{format:'png'});
 fs.writeFileSync(path.join(output,'browser-smoke.png'),Buffer.from(screenshot,'base64'));
}

async function main(){
 assert.ok(browser,'Set HMI_CHROME to a local Chromium executable.');
 assert.ok(Number.isInteger(repeats)&&repeats>=1,'HMI_REPEATS must be a positive integer.');
 fs.mkdirSync(output,{recursive:true});
 const fixtures=scenarios.map(s=>({...s,...createCsv(s)}));
 const args=process.argv.slice(2);
 const smokeOnly=args.includes('--smoke');
 const pages=args.filter(arg=>arg!=='--smoke').map(p=>path.resolve(p));
 if(!pages.length)pages.push(path.join(root,'index.html'));
 const profile=fs.mkdtempSync(path.join(output,'chrome-'));
 const chrome=spawn(browser,['--headless=new','--remote-debugging-pipe','--no-first-run','--disable-background-networking',
  '--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows',
  '--window-size=1440,1000','--force-device-scale-factor=1','--user-data-dir='+profile,'about:blank'],
  {stdio:['ignore','ignore','pipe','pipe','pipe']});
 chrome.stderr.resume();
 const send=connect(chrome);
 const timeout=setTimeout(()=>chrome.kill(),600000);
 try{
  const version=await send('Browser.getVersion');
  console.log(JSON.stringify({browser:version.product,os:os.release(),cpu:os.cpus()[0].model,systemMiB:Math.round(os.totalmem()/1048576),repeats}));
  if(smokeOnly){
   const page=await openPage(send,pages.at(-1));
   await smoke(page,fixtures);await page.close();
   console.log('Browser smoke checks passed.');
   return;
  }
  for(const fixture of fixtures){
   for(const file of pages){
    const page=await openPage(send,file),samples=[];
    await page.evaluate('('+installProbe.toString()+')()');
    for(let i=0;i<repeats;i++){
     await page.evaluate("if($('combineCharts').checked)$('combineCharts').click();perfProbe.start()");
     await page.select(fixture.file);
     const open=await page.evaluate('perfProbe.finish('+fixture.rows+')');
     await page.call('HeapProfiler.collectGarbage');
     const {metrics}=await page.call('Performance.getMetrics');
     open.heap=metrics.find(metric=>metric.name==='JSHeapUsedSize').value/1048576;
     open.separate=await page.evaluate('perfProbe.interactions(false)');
     open.combined=await page.evaluate('perfProbe.interactions(true)');
     samples.push(open);
    }
    await page.close();
    console.log(JSON.stringify({page:path.relative(root,file),scenario:fixture.name,bytes:fixture.bytes,
     ...summarize(samples),firstOpen:median([samples[0].open]),reopen:median(samples.slice(1).map(s=>s.open))}));
   }
  }
 }finally{
  try{await send('Browser.close');}catch{chrome.kill();}
  clearTimeout(timeout);
 }
}
main().catch(err=>{console.error(err);process.exitCode=1;});
