const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const source=name=>fs.readFileSync(path.join(__dirname,'../src/assets',name),'utf8');
async function parse(text){
 const messages=[],ctx=vm.createContext({self:{postMessage:m=>messages.push(m)}});
 vm.runInContext(source('worker.js')+';workerMain()',ctx);
 await ctx.self.onmessage({data:{name:'synthetic.csv',text:async()=>text}});
 return messages.at(-1);
}
const csv=rows=>'Timestamp,A\n'+rows.join('\n');
function utils(data={}){
 const ctx=vm.createContext({data,pad:n=>String(n).padStart(2,'0')});
 vm.runInContext(source('data-utils.js'),ctx);return ctx;
}
test('CSV: malformed quotes are rejected instead of joining numbers',async()=>{
 for(const bad of ['"1"2','1"2','"1" 2','"1""','"1" "2"']){
  const result=await parse(csv(['2026-12-06 00:00:00,'+bad]));
  assert.match(result.error,/^errorQuote/);
 }
 assert.equal((await parse(csv(['2026-12-06 00:00:00,"1"2']))).error,'errorQuoteSyntax');
 assert.equal((await parse('Timestamp;"A"bad\n2026-12-06 00:00:00;1')).error,'errorQuoteSyntax');
});
test('CSV: escaped quotes, quoted separators, multiline headers and values, CRLF and BOM',async()=>{
 for(const sep of [',',';','\t']){
  const result=await parse('\ufeffTimestamp'+sep+'"A'+sep+'\r\n""unit"""'+sep+'Note\r\n'+
   '"2026-12-06 00:00:00.125"'+sep+'"1"'+sep+'"line 1\r\nline 2"\r\n'+
   '2026-12-06 00:00:01.250'+sep+'2'+sep+'"text ""quote"""');
  assert.equal(result.data?.rows,2,JSON.stringify(result));
  assert.equal(result.data.series[0].values[0],1);
  assert.equal(result.data.missing,0);
  assert.ok(result.data.series[0].name.includes('"unit"'));
 }
});
test('CSV: missing count includes accepted numeric signals only',async()=>{
 const result=await parse('Timestamp,A,B,Text,Empty\n2026-12-06 00:00:00,1,2,hello,\n2026-12-06 00:00:01,,bad,world,\n2026-12-06 00:00:02,3,4,,');
 assert.equal(result.data.missing,2);
 assert.equal(result.data.series.length,2);
 assert.deepEqual(Array.from(result.data.ignored),['Text','Empty']);
 const clean=await parse('Timestamp,A,Text\n2026-12-06 00:00:00,1,hello');
 assert.equal(clean.data.missing,0);
});
function trace(c,data,width=1000){
 const moves=[],lines=[],markers=[],ctx={beginPath(){},stroke(){},fill(){},moveTo(...v){moves.push(v);},lineTo(...v){lines.push(v);},arc(...v){markers.push(v);}};
 c.traceSignal(ctx,c.collect(data.series[0],0,data.rows-1,width),data.series[0].values,i=>i,v=>v);
 return {moves,lines,markers};
}
test('Rendering: 1, empty, 3 produces two markers and no connecting line',async()=>{
 const {data}=await parse(csv(['2026-12-06 00:00:00,1','2026-12-06 00:00:01,','2026-12-06 00:00:02,3']));
 const result=trace(utils(data),data);
 assert.equal(result.lines.length,0);assert.deepEqual(result.markers.map(v=>v.slice(0,2)),[[0,1],[2,3]]);
});
test('Rendering: every singleton across time gaps and missing blocks survives decimation',async()=>{
 const rows=[];let t=Date.UTC(2026,11,6);
 for(let i=0;i<256;i++){
  if(i===254)t+=60000;
  rows.push(new Date(t).toISOString().replace('T',' ').replace('Z','')+','+([0,128,254].includes(i)?i:''));t+=1000;
 }
 const {data}=await parse(csv(rows));assert.equal(data.gaps,1);
 const result=trace(utils(data),data,1);
 assert.equal(result.lines.length,0);assert.deepEqual(result.markers.map(v=>v[0]),[0,128,254]);
 const one=(await parse(csv(['2026-12-06 00:00:00,1']))).data;
 assert.equal(trace(utils(one),one).markers.length,1);
});
test('Rendering: a decimated constant run stays a line across its records',async()=>{
 const start=Date.UTC(2026,11,6);
 const {data}=await parse(csv(Array.from({length:64},(_,i)=>new Date(start+i*1000).toISOString().slice(0,19).replace('T',' ')+',3')));
 const result=trace(utils(data),data,1);
 assert.deepEqual(result.moves,[[0,3]]);
 assert.deepEqual(result.lines,[[63,3]]);
 assert.equal(result.markers.length,0);
});
test('Time difference: equal, reverse, midnight, multiple days and milliseconds',()=>{
 const c=utils(),t=Date.UTC(2026,11,6,23,59,59,875);
 for(const [delta,expected]of [[0,'00:00:00'],[250,'00:00:00.250'],[1125,'00:00:01.125'],[172861007,'2 d 00:01:01.007']]){
  assert.equal(c.timeDifference(t,t+delta),delta);assert.equal(c.timeDifference(t+delta,t),delta);
  assert.equal(c.formatDuration(c.timeDifference(t,t+delta)),expected);
 }
 assert.equal(c.formatDuration(0,'дн.',true),'00:00:00.000');
 assert.equal(c.formatDuration(90000000,'дн.'),'1 дн. 01:00:00');
});
test('Time: HMI parser, display inputs and duplicates preserve milliseconds',async()=>{
 const {data}=await parse(csv(['06/12/2026 - 23:59:59.125,1','2026-12-07 00:00:00.250,2','2026-12-07 00:00:00.250,3']));
 const c=utils(data);assert.equal(data.duplicates,1);assert.equal(data.hasMilliseconds,true);
 assert.equal(c.timeDifference(data.times[0],data.times[1]),1125);
 for(const t of data.times)assert.equal(c.parseInput(c.inputTime(t)),t);
 assert.equal(c.nearest(data.times[1]),1); // stable first match; keyboard can select either duplicate
 assert.ok(Number.isNaN(c.parseInput('2026-02-31T12:00:00.001')));
 assert.equal((await parse(csv(['2026-12-06 00:00:00,1']))).data.hasMilliseconds,false);
});

// A deliberately small DOM event harness exercises the production handlers.
// These checks do not replace a real browser/Canvas layout and pointer test.
class Element{
 constructor(){this.children=[];this.events={};this.attributes={};this.dataset={};this.style={};this.value='';this.checked=false;this.width=800;this.height=300;this.clientWidth=800;}
 append(...items){for(const item of items){if(item.parentElement)item.parentElement.children=item.parentElement.children.filter(child=>child!==item);item.parentElement=this;this.children.push(item);}}
 before(){} after(){} replaceChildren(...items){for(const child of this.children)child.parentElement=null;this.children=[];this.append(...items);}
 setAttribute(k,v){this.attributes[k]=String(v);}removeAttribute(k){delete this.attributes[k];}
 querySelectorAll(){return [];}querySelector(){return new Element();}
 addEventListener(type,fn){(this.events[type]??=[]).push(fn);}
 dispatch(type,event={}){for(const fn of this.events[type]??[])fn({currentTarget:this,target:this,preventDefault(){},...event});}
 setPointerCapture(){} focus(){}
 getBoundingClientRect(){return {left:0,top:0,width:800,height:300};}
 get valueAsNumber(){return Number(this.value);}set valueAsNumber(v){this.value=String(v);}
}
function application(){
 const elements=new Map(),get=id=>{if(!elements.has(id))elements.set(id,new Element());return elements.get(id);};
 const document={getElementById:get,createElement:()=>new Element(),documentElement:new Element(),querySelectorAll:()=>[],addEventListener(){}};
 document.documentElement.dataset.theme='light';
 const ctx=vm.createContext({document,window:{addEventListener(){}},localStorage:{getItem(){return null;},setItem(){}},MutationObserver:class{observe(){}},requestAnimationFrame(){}});
 vm.runInContext(['i18n.js','worker.js','data-utils.js','app.js'].map(source).join('\n'),ctx);
 return {ctx,get,run:code=>vm.runInContext(code,ctx)};
}
async function mounted(){
 const app=application();
 const {data}=await parse(csv(['2026-12-06 23:59:59.125,1','2026-12-06 23:59:59.250,2','2026-12-06 23:59:59.250,3','2026-12-06 23:59:59.375,4','2026-12-09 00:00:00.250,5']));
 app.ctx.fixture=data;app.run('mountData(fixture);for(const c of [...charts,combinedPlot])c.geometry={left:76,pw:704,top:15,ph:237,h:300}');return app;
}
function point(canvas,type,id,x,y=120){
 canvas.dispatch('pointer'+type,{pointerId:id,button:0,clientX:x,clientY:y});
}
function clickPlot(canvas,id,x,y){
 point(canvas,'down',id,x,y);point(canvas,'up',id,x,y);
}
test('App handlers: first/second clicks, gap snapping, independent cursor drag and ordinary pan',async()=>{
 const app=await mounted(),{run,get}=app,canvas=run('charts[0].canvas');
 get('measureMode').checked=true;
 clickPlot(canvas,1,76);
 assert.equal(run('measurement.B'),null);
 clickPlot(canvas,2,780);
 assert.equal(run('measurement.A'),0);assert.equal(run('measurement.B'),4);
 assert.equal(run('window.HMIApp.inspect().measurement.delta'),172801125);
 const originalView=run('view.slice()');
 // Drag B from the far edge to A, without changing the viewport.
 point(canvas,'down',3,780);point(canvas,'move',3,76);point(canvas,'up',3,76);
 assert.equal(run('measurement.B'),0);assert.equal(run('measurement.A'),0);
 assert.deepEqual(run('view.slice()'),originalView);
 point(canvas,'down',4,400);point(canvas,'move',4,600);point(canvas,'up',4,600);
 assert.equal(run('measurement.B'),0);
 assert.deepEqual(run('view.slice()'),originalView);
 // Both share an x coordinate. Drag A by its label from the combined chart.
 const combined=run('combinedPlot.canvas');
 point(combined,'down',5,86,25);point(combined,'move',5,400,25);point(combined,'up',5,400,25);
 assert.equal(run('measurement.A'),3); // actual record just before the gap
 assert.equal(run('measurement.B'),0);
 run('setView(data.times[0],data.times[0]+10000)');get('measureMode').checked=false;
 const start=run('view[0]');
 canvas.dispatch('pointerdown',{pointerId:5,button:0,clientX:500});canvas.dispatch('pointermove',{pointerId:5,clientX:300});canvas.dispatch('pointerup',{pointerId:5,clientX:300});
 assert.ok(run('view[0]')>start);
});
test('App: measurement survives zoom, pan, languages, theme, plot mode and range reapply; new CSV resets',async()=>{
 const {run,get}=await mounted();run("setMeasurement('A',0);setMeasurement('B',4)");
 const before=run('JSON.stringify(window.HMIApp.inspect().measurement)');
 run('zoom(.5);pan(.1)');assert.equal(run('JSON.stringify(window.HMIApp.inspect().measurement)'),before);
 for(const lang of ['uk','pl','en']){
  run(`lang='${lang}';applyLanguage()`);assert.equal(run('JSON.stringify(window.HMIApp.inspect().measurement)'),before);
  assert.equal(get('timeA').textContent,'06.12.2026 23:59:59.125');
 }
 run("document.documentElement.dataset.theme='dark'");get('combineCharts').checked=true;get('combineCharts').dispatch('change');
 assert.equal(run('JSON.stringify(window.HMIApp.inspect().measurement)'),before);
 assert.notEqual(get('deltaTime').textContent,'Δt = —');
 // Also check the actual form handler rather than just the formatting helper.
 const view=run('JSON.stringify(view)');for(let i=0;i<3;i++)get('rangeForm').dispatch('submit');
 assert.equal(run('JSON.stringify(view)'),view);assert.equal(run('JSON.stringify(window.HMIApp.inspect().measurement)'),before);
 run('mountData(fixture)');assert.equal(run('measurement.A'),null);assert.equal(run('measurement.B'),null);assert.equal(get('deltaTime').textContent,'Δt = —');
});
test('App keyboard: duplicate records, reverse order, cursor choice and clear',async()=>{
 const {run,get}=await mounted(),canvas=run('charts[0].canvas');get('measureMode').checked=true;
 run("setMeasurement('A',1);setMeasurement('B',2)");assert.equal(run('window.HMIApp.inspect().measurement.delta'),0);
 canvas.dispatch('keydown',{key:'a'});canvas.dispatch('keydown',{key:'ArrowRight'});assert.equal(run('measurement.A'),2);
 canvas.dispatch('keydown',{key:'End'});assert.equal(run('measurement.A'),4);
 assert.equal(run('window.HMIApp.inspect().measurement.delta'),172801000);
 canvas.dispatch('keydown',{key:'Delete'});assert.equal(run('measurement.A'),null);assert.equal(run('measurement.B'),null);
 canvas.dispatch('keydown',{key:'Escape'});assert.equal(get('measureMode').checked,false);
});
test('App form keeps both fractional bounds and the cursor delta in a subsecond view',async()=>{
 const {run,get}=await mounted();
 run("setMeasurement('A',0);setMeasurement('B',3)");
 get('fromInput').value='2026-12-06T23:59:59.125';
 get('toInput').value='2026-12-06T23:59:59.375';
 const expected=JSON.stringify([Date.UTC(2026,11,6,23,59,59,125),Date.UTC(2026,11,6,23,59,59,375)]);
 for(let i=0;i<3;i++){
  get('rangeForm').dispatch('submit');
  assert.equal(run('JSON.stringify(view)'),expected);
  assert.equal(run('window.HMIApp.inspect().measurement.delta'),250);
 }
 run('pan(.5)');
 assert.equal(run('view[1]-view[0]'),250);
});
test('App: mode starts empty, hides readings and restores even offscreen cursors',async()=>{
 const {run,get,ctx}=await mounted();
 get('measureMode').checked=true;get('measureMode').dispatch('change');
 assert.equal(run('measurement.A'),null);assert.equal(run('measurement.B'),null);
 assert.equal(get('measurementReadings').hidden,false);
 run("setMeasurement('A',0);setMeasurement('B',4);setView(data.times[0]+60000,data.times[0]+70000)");
 const before=run('JSON.stringify(measurement)');
 get('measureMode').checked=false;get('measureMode').dispatch('change');
 assert.equal(get('measurementReadings').hidden,true);
 ctx.paint={};run('drawMeasurement(paint)'); // no paint calls while disabled
 get('measureMode').checked=true;get('measureMode').dispatch('change');
 assert.equal(run('JSON.stringify(measurement)'),before);
 assert.equal(get('measurementReadings').hidden,false);
 assert.equal(get('deltaTime').textContent,'Δt = 2 дн. 00:00:01.125');
 get('clearMeasurement').dispatch('click');
 assert.equal(run('measurement.A'),null);assert.equal(run('measurement.B'),null);
 assert.equal(get('measureMode').checked,true);
});
test('App: two clicks at the same position set both cursors; styles identify overlapping A/B',async()=>{
 const {run,get,ctx}=await mounted(),canvas=run('charts[0].canvas');get('measureMode').checked=true;
 for(const id of [1,2])clickPlot(canvas,id,76);
 assert.equal(run('measurement.A'),0);assert.equal(run('measurement.B'),0);
 assert.equal(run('window.HMIApp.inspect().measurement.delta'),0);
 const labels=[],dashes=[];
 ctx.paint={beginPath(){},moveTo(){},lineTo(){},stroke(){},setLineDash(v){dashes.push(Array.from(v));},fillRect(){},fillText(v){labels.push(v);}};
 run("drawMeasurement(paint,t=>t,15,237,{accent:'#000',surface:'#fff'})");
 assert.deepEqual(labels,['A','B']);assert.deepEqual(dashes,[[],[],[8,4],[]]);
});
test('App: a click inside an empty viewport snaps to the nearest record offscreen',async()=>{
 const {run,get}=await mounted(),canvas=run('charts[0].canvas');
 run('setView(data.times[0]+60000,data.times[0]+70000)');
 get('measureMode').checked=true;get('measureMode').dispatch('change');
 clickPlot(canvas,1,400);clickPlot(canvas,2,500);
 assert.equal(run('measurement.A'),3);assert.equal(run('measurement.B'),3);
 assert.equal(run('window.HMIApp.inspect().measurement.delta'),0);
});
test('App: Actual Variable is translated in Ukrainian and Polish, preserving units',()=>{
 const {run}=application();
 for(const [language,label]of [['uk','Фактична змінна'],['pl','Zmienna rzeczywista'],['en','Actual Variable']]){
  run(`lang='${language}'`);
  assert.equal(run("titleInfo('Actual Variable [%](float)').label"),label);
  assert.equal(run("titleInfo('Actual Variable [%](float)').unit"),'%');
 }
});
test('App: combined Y slider pans visible signals proportionally without changing their spans',async()=>{
 const {run}=await mounted();
 run("fixture.series.push({...fixture.series[0],name:'B'});mountData(fixture);charts[0].yExtent=[0,100];charts[1].yExtent=[100,300];setManualY(charts[0],20,40);setManualY(charts[1],140,180);syncYPan(combinedPlot)");
 assert.equal(run('combinedPlot.yPan.disabled'),false);
 run("combinedPlot.yPan.value='750';combinedPlot.yPan.dispatch('input');syncYPan(combinedPlot)");
 assert.equal(run('JSON.stringify(charts.map(c=>c.yRange))'),'[[60,80],[220,260]]');
 assert.equal(run('combinedPlot.yPan.valueAsNumber'),750);
 run("combinedPlot.yPan.value='0';combinedPlot.yPan.dispatch('input');syncYPan(combinedPlot)");
 assert.equal(run('JSON.stringify(charts.map(c=>c.yRange))'),'[[0,20],[100,140]]');
 run("charts[1].series.visible=false;syncYPan(combinedPlot);combinedPlot.yPan.value='1000';combinedPlot.yPan.dispatch('input')");
 assert.equal(run('JSON.stringify(charts.map(c=>c.yRange))'),'[[80,100],[100,140]]');
 run('setManualY(charts[0],0,100);syncYPan(combinedPlot)');
 assert.equal(run('combinedPlot.yPan.disabled'),true);
});
test('App: per-signal Y bounds below combined plot share validation and state across modes',async()=>{
 const {run,get}=await mounted();
 run("fixture.series.push({...fixture.series[0],name:'Actual Variable [%](float)'});mountData(fixture)");
 get('combineCharts').checked=true;get('combineCharts').dispatch('change');
 assert.equal(run('charts.every(c=>c.scaleForm.parentElement===c.combinedControls)'),true);
 run("charts[0].autoInput.checked=false;charts[0].autoInput.dispatch('change');charts[0].minInput.value='-10,5';charts[0].maxInput.value='200.5';charts[0].scaleForm.dispatch('submit')");
 assert.equal(run('JSON.stringify(charts[0].manualRange)'),'[-10.5,200.5]');
 assert.equal(run('charts[1].autoY'),true);
 run("charts[0].maxInput.value='-10.5';charts[0].scaleForm.dispatch('submit')");
 assert.equal(run('charts[0].errorKey'),'yInvalid');
 assert.equal(run('JSON.stringify(charts[0].manualRange)'),'[-10.5,200.5]');
 get('combineCharts').checked=false;get('combineCharts').dispatch('change');
 assert.equal(run('charts.every(c=>c.scaleForm.parentElement===c.scaleHome)'),true);
 assert.equal(run('JSON.stringify(charts[0].manualRange)'),'[-10.5,200.5]');
 get('combineCharts').checked=true;get('combineCharts').dispatch('change');
 run("lang='pl';applyLanguage();charts[1].series.visible=false;updateChartVisibility()");
 assert.equal(run('charts[1].combinedScaleLabel.textContent'),'Zmienna rzeczywista · %');
 assert.equal(run('charts[1].combinedControls.hidden'),true);
 run("charts[0].autoInput.checked=true;charts[0].autoInput.dispatch('change')");
 assert.equal(run('charts[0].autoY'),true);assert.equal(run('charts[0].errorKey'),null);
});
