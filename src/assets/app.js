'use strict';
const $=id=>document.getElementById(id);
const pad=n=>String(n).padStart(2,'0');
const palette={light:['#157568','#b35b1c','#346faf','#ab497b','#7c59ae','#257d92','#7c6b17'],dark:['#62c9b3','#f4ad71','#91baff','#e792bc','#bda0ec','#80cbdc','#d3c16d']};
const signalPatterns=[[],[8,4],[2,3],[9,3,2,3]];
const locales={uk:'uk-UA',pl:'pl-PL',en:'en-GB'};
const combinedPlot={canvas:$('combinedCanvas'),geometry:null};
const overview=$('overview'),overviewSelection=$('overviewSelection');
let overviewBase=null,baseDirty=false,theme;
const panSliderMax=1000;
/** @type {{A: number|null, B: number|null, active: 'A'|'B'}} Cursor positions are record indices, including duplicate timestamps. */
let measurement={A:null,B:null,active:'A'};
let lang='uk';
try{const saved=localStorage.getItem('hmi-language');if(messages[saved])lang=saved;}catch{}
let data=null,worker=null,view=[0,1],hover=-1,hoverDistant=false,charts=[],drawPending=false,drag=null,overviewDrag=null,dragDepth=0,errorState=null,progressState=null;
const limits=()=>archiveLimits(data);
const nearest=time=>nearestIndex(time,data.times);

function tr(key,args={}){const text=messages[lang][key]??messages.uk[key]??key;return String(text).replace(/\{(\w+)\}/g,(_,k)=>args[k]??'');}
function num(v){return v.toLocaleString(locales[lang]);}
function formatValue(v){return Number.isFinite(v)?v.toLocaleString(locales[lang],{maximumFractionDigits:3}):'—';}
function compact(v){if(!Number.isFinite(v))return '—';if(Math.abs(v)>=1e7||Math.abs(v)>0&&Math.abs(v)<.0001)return v.toExponential(1);return v.toLocaleString(locales[lang],{maximumFractionDigits:Math.abs(v)<1?5:3});}
// The HMI date has no timezone. UTC accessors preserve its wall-clock time.
function formatTime(time){
 const date=new Date(time);
 const day=pad(date.getUTCDate())+'.'+pad(date.getUTCMonth()+1)+'.'+date.getUTCFullYear();
 const clock=[date.getUTCHours(),date.getUTCMinutes(),date.getUTCSeconds()].map(pad).join(':');
 const milliseconds=date.getUTCMilliseconds();
 const fraction=milliseconds||data?.hasMilliseconds?'.'+String(milliseconds).padStart(3,'0'):'';
 return day+' '+clock+fraction;
}
function element(tag,className,text){
 const node=document.createElement(tag);
 if(className)node.className=className;
 if(text!==undefined)node.textContent=text;
 return node;
}
function titleInfo(name){
 const clean=name.replace(/\((float|double|int|integer)\)/gi,'').trim();
 const unit=clean.match(/\[([^\]]+)\]/)?.[1]||'';
 const base=clean.replace(/\s*\[[^\]]+\]/g,'').trim();
 return {label:messages[lang].signalNames[base]||base,unit};
}
function showError(key=null,args={}){errorState=key?{key,args}:null;$('error').textContent=key?tr(key,args):'';$('error').hidden=!key;}
function renderProgress(){if(progressState){const args={...progressState.args};if(typeof args.count==='number')args.count=num(args.count);$('loadingText').textContent=tr(progressState.key,args);}}
function renderWarnings(){
 if(!data)return;
 const warnings=[];
 if(data.skipped)warnings.push(tr('warnSkipped',{count:num(data.skipped)}));
 if(data.missing)warnings.push(tr('warnMissing',{count:num(data.missing)}));
 if(data.gaps)warnings.push(tr('warnGaps',{count:num(data.gaps)}));
 if(data.sorted)warnings.push(tr('warnSort'));
 if(data.duplicates)warnings.push(tr('warnDuplicates',{count:num(data.duplicates)}));
 if(data.ignored.length)warnings.push(tr('warnIgnored',{names:data.ignored.join(', ')}));
 $('warnings').textContent=warnings.join(' ');
 $('warnings').hidden=!warnings.length;
}

function applyLanguage(){
 document.documentElement.lang=lang;document.title='MFC2000 HMI Graphs Viewer';$('languageBtn').textContent=lang.toUpperCase();
 for(const button of document.querySelectorAll('[data-language]'))button.setAttribute('aria-checked',String(button.dataset.language===lang));
 for(const e of document.querySelectorAll('[data-i18n]'))e.textContent=tr(e.dataset.i18n);
 for(const e of document.querySelectorAll('[data-i18n-aria]'))e.setAttribute('aria-label',tr(e.dataset.i18nAria));
 for(const e of document.querySelectorAll('[data-i18n-title]'))e.title=tr(e.dataset.i18nTitle);
 if(errorState)showError(errorState.key,errorState.args);renderProgress();
 if(data){$('fileName').textContent=data.rows?data.fileName:tr('noFile');$('fileMeta').textContent=data.rows?tr('fileMeta',{rows:num(data.rows),signals:num(data.series.length)}):tr('emptyFileHint');renderWarnings();for(const c of charts)translateChart(c);updateControls();}
 updateMeasurement();updateHover();scheduleDraw();
}

function minViewSpan(full){
 return Math.min(full,Math.max(1000,data.cadence*2));
}
function setView(a,b){
 if(!data?.rows||!Number.isFinite(a)||!Number.isFinite(b)||b<=a)return;
 const [min,max]=limits(),full=max-min;
 const span=Math.max(1,Math.min(full,Math.round(b-a)));
 a=Math.max(min,Math.min(max-span,Math.round(a)));view=[a,a+span];hover=-1;hoverDistant=false;
 updateControls();updateHover();scheduleDraw();
}
function zoom(factor,anchor=.5){
 if(!data?.rows)return;
 const span=view[1]-view[0],t=view[0]+span*anchor,[min,max]=limits();
 const newSpan=Math.max(Math.min(span,minViewSpan(max-min)),span*factor);
 setView(t-newSpan*anchor,t+newSpan*(1-anchor));
}
function pan(fraction){if(!data?.rows)return;const s=(view[1]-view[0])*fraction;setView(view[0]+s,view[1]+s);}
function reset(){if(data?.rows)setView(...limits());}
function syncTimePan(min=0,max=0){
 const travel=Math.max(0,max-min-(view[1]-view[0]));
 const position=travel?(view[0]-min)/travel*panSliderMax:0;
 const period=travel?view.map(t=>formatTime(t)).join(' — '):'';
 for(const plot of [combinedPlot,...charts]){
  const input=plot.timePan;
  input.disabled=!travel;
  input.valueAsNumber=position;
  if(travel)input.setAttribute('aria-valuetext',period);
  else input.removeAttribute('aria-valuetext');
 }
}
function updateControls(){
 clearRangeError();
 const empty=!data?.rows;
 for(const control of document.querySelectorAll('.toolbar button,#rangeForm input,#rangeForm button'))control.disabled=empty;
 $('overview').setAttribute('aria-disabled',String(empty));$('overview').tabIndex=empty?-1:0;
 if(empty){syncTimePan();$('rangeLabel').textContent='—';for(const input of[$('fromInput'),$('toInput')]){input.value='';input.removeAttribute('min');input.removeAttribute('max');}for(const b of document.querySelectorAll('.preset'))b.setAttribute('aria-pressed','false');return;}
 const [min,max]=limits();$('rangeLabel').textContent=formatTime(view[0])+' — '+formatTime(view[1]);
 syncTimePan(min,max);
 $('fromInput').value=inputTime(view[0]);$('toInput').value=inputTime(view[1]);$('fromInput').min=$('toInput').min=inputTime(min);$('fromInput').max=$('toInput').max=inputTime(max);
 $('prevBtn').disabled=view[0]<=min;$('nextBtn').disabled=view[1]>=max;$('zoomOutBtn').disabled=view[1]-view[0]>=max-min;
 for(const b of document.querySelectorAll('.preset'))b.setAttribute('aria-pressed',String(Math.abs((view[1]-view[0])-Number(b.dataset.span))<1000));
}

function setScaleError(c,key=null){c.errorKey=key;c.scaleError.textContent=key?tr(key):'';c.scaleError.hidden=!key;c.minInput.setAttribute('aria-invalid',String(!!key));c.maxInput.setAttribute('aria-invalid',String(!!key));}
function syncScaleControls(c,updateInputs=false){
 c.autoInput.checked=c.autoY;
 const empty=!data?.rows;c.autoInput.disabled=c.plusButton.disabled=c.minusButton.disabled=empty;
 c.minInput.disabled=c.maxInput.disabled=c.applyButton.disabled=empty||c.autoY;
 c.mode.textContent=tr(c.autoY?'autoMode':'manualMode');
 if(updateInputs&&c.yRange){
  c.minInput.value=empty?'':String(c.yRange[0]);
  c.maxInput.value=empty?'':String(c.yRange[1]);
 }
}
function toggleAutoY(c,enabled){
 if(!data?.rows||!c)return;
 if(!enabled){setManualY(c,...c.yRange);return;}
 c.autoY=true;c.yPanOrigin=null;
 setScaleError(c);syncScaleControls(c);scheduleDraw();
}
function setManualY(c,min,max,keepPanOrigin=false){
 if(!validY(min,max))return;
 c.autoY=false;
 c.manualRange=c.yRange=[min,max];
 if(!keepPanOrigin)c.yPanOrigin=min;
 setScaleError(c);syncScaleControls(c,true);scheduleDraw();
}
function zoomY(c,factor,anchor=.5){
 if(!data?.rows||!c)return;
 const [min,max]=c.yRange,span=max-min,at=min+span*anchor;
 setManualY(c,at-span*factor*anchor,at+span*factor*(1-anchor));
}
function yPanBounds(c){
 if(!c?.yExtent)return null;
 const [min,max]=c.yRange,span=max-min;
 const [dataMin,dataMax]=c.yExtent;
 const tolerance=Math.max(Math.abs(dataMin),Math.abs(dataMax),1)*Number.EPSILON*8;
 if(!validY(min,max)||(min<=dataMin+tolerance&&max>=dataMax-tolerance))return null;
 const origin=c.yPanOrigin??min,end=dataMax-span;
 const lower=Math.min(origin,dataMin,end),upper=Math.max(origin,dataMin,end);
 return Number.isFinite(upper-lower)&&upper>lower?[lower,upper]:null;
}
function syncYPan(plot){
 const input=plot.yPan,c=plot;
 if(!input)return;
 if(plot===combinedPlot){
  const state=combinedPanState();
  input.disabled=!state;
  input.setAttribute('aria-label',tr('combinedYPan'));
  if(state){
   input.valueAsNumber=(state.position-state.lower)/(state.upper-state.lower)*panSliderMax;
   input.setAttribute('aria-valuetext',compact(state.position*100)+'%');
  }else{input.valueAsNumber=panSliderMax/2;input.removeAttribute('aria-valuetext');}
  return;
 }
 input.disabled=!data?.rows||!c;
 if(input.disabled){input.removeAttribute('aria-valuetext');return;}
 const [min,max]=c.yRange,bounds=yPanBounds(c);
 input.disabled=!bounds;
 if(bounds){
  const [lower,upper]=bounds;
  input.valueAsNumber=(min-lower)/(upper-lower)*panSliderMax;
 }else input.valueAsNumber=panSliderMax/2;
 input.setAttribute('aria-label',tr('yPan')+' · '+c.series.label);
 input.setAttribute('aria-valuetext',compact(min)+' — '+compact(max)+(c.series.unit?' '+c.series.unit:''));
}
function combinedPanState(){
 const visible=charts.filter(c=>c.series.visible&&c.yExtent&&validY(...c.yRange));
 const previous=combinedPlot.yPanState;
 if(previous&&previous.entries.length===visible.length&&previous.entries.every((e,i)=>e.c===visible[i]&&e.expected.every((v,j)=>v===e.c.yRange[j])&&e.extent.every((v,j)=>v===e.c.yExtent[j])))return previous;
 let lower=0,upper=0;
 const entries=visible.map(c=>{
  const [min,max]=c.yRange,span=max-min,bounds=yPanBounds(c);
  if(bounds){lower=Math.min(lower,(bounds[0]-min)/span);upper=Math.max(upper,(bounds[1]-min)/span);}
  return {c,min,max,span,expected:c.yRange.slice(),extent:c.yExtent.slice()};
 });
 return combinedPlot.yPanState=upper>lower?{entries,lower,upper,position:0}:null;
}
function panCombinedY(value){
 const state=combinedPanState();if(!state)return;
 const position=state.lower+(state.upper-state.lower)*value/panSliderMax;
 for(const entry of state.entries){
  const {c,min,max,span}=entry;
  setManualY(c,min+position*span,max+position*span,true);
  entry.expected=c.yRange.slice();
 }
 state.position=position;
}
function validY(a,b){const span=b-a;return Number.isFinite(a)&&Number.isFinite(b)&&b>a&&Number.isFinite(span)&&span>Math.max(Math.abs(a),Math.abs(b),1)*Number.EPSILON*32;}
function readScaleInput(input){const value=input.value.trim().replace(',','.');return value?Number(value):NaN;}
function createScaleControls(c){
 const form=element('form','y-controls');
 form.noValidate=true;
 const label=element('label','et-check'),auto=element('input'),autoText=element('span');
 auto.type='checkbox';
 label.append(auto,autoText);
 const fields=element('div','y-fields');
 function addBound(){
  const label=element('label','et-field'),text=element('span'),input=element('input');
  input.type='text';
  input.inputMode='decimal';
  input.autocomplete='off';
  input.spellcheck=false;
  input.required=true;
  input.setAttribute('aria-describedby','y-error-'+c.index);
  label.append(text,input);
  fields.append(label);
  return {input,text};
 }
 const min=addBound(),max=addBound(),apply=element('button','et-button');
 const plus=element('button','et-button','Y+'),minus=element('button','et-button','Y−');
 apply.type='submit';
 plus.type=minus.type='button';
 fields.append(apply,plus,minus);
 const mode=element('span','y-mode');form.append(label,fields,mode);
 const error=element('p','y-error');error.id='y-error-'+c.index;error.hidden=true;error.setAttribute('role','alert');
 Object.assign(c,{scaleForm:form,autoInput:auto,autoText,minInput:min.input,maxInput:max.input,minText:min.text,maxText:max.text,applyButton:apply,plusButton:plus,minusButton:minus,mode,scaleError:error,errorKey:null});
 auto.addEventListener('change',()=>toggleAutoY(c,auto.checked));
 form.addEventListener('submit',event=>{
  event.preventDefault();
  if(c.autoY)return;
  const min=readScaleInput(c.minInput),max=readScaleInput(c.maxInput);
  if(!validY(min,max)){
   setScaleError(c,'yInvalid');
   (Number.isFinite(min)?c.maxInput:c.minInput).focus();
   return;
  }
  setManualY(c,min,max);
 });
 plus.addEventListener('click',()=>zoomY(c,.5));minus.addEventListener('click',()=>zoomY(c,2));
 return [form,error];
}
function translateChart(c){
 Object.assign(c.series,titleInfo(c.series.name));const s=c.series,display=s.label+(s.unit?' · '+s.unit:'');
 c.title.textContent=c.signalLabel.textContent=c.legendLabel.textContent=c.combinedScaleLabel.textContent=display;c.readingLabel.textContent=s.label;
 c.canvas.setAttribute('aria-label',tr('graphAria',{signal:s.label}));
 c.autoText.textContent=tr('autoY');c.autoInput.setAttribute('aria-label',tr('autoYAria',{signal:s.label}));
 c.minText.textContent=tr('min');c.maxText.textContent=tr('max');c.applyButton.textContent=tr('apply');
 c.minInput.setAttribute('aria-label',tr('yMinAria',{signal:s.label}));c.maxInput.setAttribute('aria-label',tr('yMaxAria',{signal:s.label}));
 for(const [button,key] of [[c.plusButton,'yZoomIn'],[c.minusButton,'yZoomOut']]){
  button.title=tr(key);
  button.setAttribute('aria-label',button.title+' · '+s.label);
 }
 syncScaleControls(c);if(c.errorKey)setScaleError(c,c.errorKey);
}
function updateChartVisibility(){
 const combined=$('combineCharts').checked,hasSignals=charts.some(c=>c.series.visible);
 $('charts').hidden=combined;
 $('combinedChart').hidden=!combined||!hasSignals;
 $('noSignals').hidden=hasSignals;
 for(const c of charts){
  c.card.hidden=c.legend.hidden=c.reading.hidden=c.combinedControls.hidden=!c.series.visible;
  const destination=combined?c.combinedControls:c.scaleHome;
  if(c.scaleForm.parentElement!==destination)destination.append(c.scaleForm,c.scaleError);
 }

 scheduleDraw();
}
function createChart(s,i){
 Object.assign(s,{visible:true,colorIndex:i});
 const label=element('label','signal'),check=element('input');
 check.type='checkbox';
 check.checked=true;
 const dot=element('i','signal-color'),text=element('span','signal-text'),signalLabel=element('span','signal-label');
 text.append(signalLabel,element('span','signal-source',s.name));
 label.append(check,dot,text);
 $('signals').append(label);
 const card=element('article','chart-card et-panel'),head=element('div','chart-heading'),titleWrap=element('div','chart-title'),color=element('i'),title=element('h2');
 titleWrap.append(color,title);
 head.append(titleWrap);
 const canvas=element('canvas','chart-canvas');
 canvas.setAttribute('role','application');
 const reading=element('div','reading'),readingLabel=element('span'),readingValue=element('strong','','—');
 const cursorValues=element('div','cursor-samples'),cursorA=element('span'),cursorB=element('span');
 cursorValues.hidden=true;
 cursorValues.append(cursorA,cursorB);
 reading.append(readingLabel,readingValue,cursorValues);
 $('readings').append(reading);
 const legend=element('li'),legendDot=element('i','signal-color'),legendLabel=element('span'),legendRange=element('span','et-muted');
 legendDot.dataset.pattern=signalPattern(s);
 legendDot.setAttribute('aria-hidden','true');
 const legendText=element('span','legend-text');
 legendText.append(legendLabel,legendRange);
 legend.append(legendDot,legendText);
 $('combinedLegend').append(legend);
 const c={index:i,series:s,card,canvas,title,reading,readingLabel,readingValue,cursorValues,cursorA,cursorB,signalLabel,check,dot,color,legend,legendDot,legendLabel,legendRange,autoY:true,manualRange:null,yRange:[0,1],geometry:null};
 const scaleHome=element('div'),combinedControls=element('div','combined-scale-row'),combinedScaleLabel=element('h3');
 combinedControls.append(combinedScaleLabel);
 $('combinedScaleControls').append(combinedControls);
 Object.assign(c,{scaleHome,combinedControls,combinedScaleLabel});
 scaleHome.append(...createScaleControls(c));
 card.append(head,scaleHome,canvas);
 $('charts').append(card);
 bindChart(c);
 check.addEventListener('change',()=>{
  s.visible=check.checked;
  updateChartVisibility();
 });
 return c;
}

/** @param {CsvArchive} d Parsed and prepared archive returned by the worker. */
function mountData(d){
 combinedPlot.yPanState=null;
 if(drag)drag.canvas.style.cursor='crosshair';
 if(overviewDrag)overview.style.cursor='';
 combinedPlot.geometry=combinedPlot.cursorLayer=null;overviewBase=null;
 drag=overviewDrag=null;measurement={A:null,B:null,active:'A'};$('measureMode').checked=false;
 data=d;
 hover=-1;
 hoverDistant=false;
 for(const id of ['signals','charts','readings','combinedLegend','combinedScaleControls'])$(id).replaceChildren();
 charts=d.series.map(createChart);
 $('workspace').dataset.empty=String(!d.rows);
 updateChartVisibility();applyLanguage();toggleMeasurement();if(d.rows)reset();
}
function mountEmptyWorkspace(){
 const names=['Frequency [Hz](float)','Motor Curr [A](float)','Motor Volt [V](float)','Cells Temp [°C](float)','Trafo Temp [°C](float)','Grid Voltage [V](float)','Curr. line [A](float)'];
 mountData({rows:0,fileName:'',times:new Float64Array(0),series:names.map(name=>({name,values:new Float64Array(0),levels:[],runs:new Uint32Array(0)})),cadence:5000,gapLimit:15000,skipped:0,missing:0,sorted:false,duplicates:0,gaps:0,ignored:[]});
}
function stopLoad(){
 if(!worker)return;
 const active=worker;
 worker=null;
 active.onmessage=active.onerror=active.onmessageerror=null;
 active.terminate();
 progressState=null;
 $('loading').hidden=true;
 $('workspace').inert=false;
 $('main').inert=false;
 if(document.activeElement===$('cancelLoad'))$('openBtn').focus();
}
function loadFile(file){
 if(!file)return;
 stopLoad();showError();
 let url,active;
 try{
  url=URL.createObjectURL(new Blob(['('+workerMain.toString()+')()'],{type:'text/javascript'}));
  active=worker=new Worker(url);
 }catch{showError('errorWorker');return;}
 finally{if(url)URL.revokeObjectURL(url);}
 $('loading').hidden=false;
 if($('help').open)$('help').close();
 $('workspace').inert=true;
 $('main').inert=true;
 $('cancelLoad').focus();
 progressState={key:'progressRead',args:{file:file.name}};
 renderProgress();
 const fail=()=>{
  if(worker!==active)return;
  stopLoad();showError('errorRead');
 };
 active.onmessage=e=>{
  if(worker!==active)return;
  const result=e.data;
  if(result.progress){
   progressState={key:result.progress,args:result.args||{}};
   renderProgress();
   return;
  }
  stopLoad();
  if(result.error)showError(messages.uk[result.error]?result.error:'errorRead');
  else mountData(result.data);
 };
 active.onerror=active.onmessageerror=fail;
 try{active.postMessage(file);}catch{fail();}
}

function paintTheme(){const css=getComputedStyle(document.documentElement),dark=document.documentElement.dataset.theme==='dark';return {grid:css.getPropertyValue('--et-border').trim(),muted:css.getPropertyValue('--et-muted').trim(),bg:css.getPropertyValue('--et-bg').trim(),surface:css.getPropertyValue('--et-surface').trim(),accent:css.getPropertyValue('--et-accent').trim(),onAccent:css.getPropertyValue('--et-on-accent').trim(),soft:css.getPropertyValue('--et-soft').trim(),colors:palette[dark?'dark':'light']};}
function signalColor(s,theme){return theme.colors[s.colorIndex%theme.colors.length];}
function signalPattern(series){
 return Math.floor(series.colorIndex/palette.light.length)%signalPatterns.length;
}

function chartSeries(c,times,start,end,first,last,width,top,height){
 // Neighbouring records allow strokes to reach the edge of the viewport.
 const lo=Math.max(0,first-1),hi=Math.min(times.length-1,last+1);
 const points=collect(c.series,lo,hi,width,times,start,end);
 const {min:rawMin,max:rawMax,extent}=yRange(c.series,first,last);
 const autoRange=niceAxis(rawMin,rawMax),[min,max]=c.autoY?autoRange:(c.manualRange||autoRange);
 if(c.yExtent?.[0]!==extent?.[0]||c.yExtent?.[1]!==extent?.[1])c.yPanOrigin=min;
 c.yExtent=extent;
 c.yRange=[min,max];if(c.autoY)syncScaleControls(c,true);
 const step=c.autoY?autoRange[2]:niceAxis(min,max)[2];
 return {c,points,min,max,step,hasData:!!extent,y:v=>top+(max-v)/(max-min)*height};
}
function drawPlot(plot,series,theme){
 const combined=plot===combinedPlot;
 const {ctx,w,h,dpr}=sizeCanvas(plot.canvas),left=combined?20:w<450?58:76,right=20,top=15,bottom=48,pw=w-left-right,ph=h-top-bottom;
 plot.cursorLayer={w,h,dpr,lines:[]};
 if(pw<20){plot.geometry=null;return;}
 plot.geometry={left,pw,top,ph,h};
 if(!data.rows){
  ctx.strokeStyle=theme.grid;ctx.lineWidth=1;ctx.beginPath();
  for(let i=0;i<=4;i++){const yy=top+ph*i/4,xx=left+pw*i/4;ctx.moveTo(left,yy);ctx.lineTo(left+pw,yy);ctx.moveTo(xx,top);ctx.lineTo(xx,top+ph);}
  ctx.stroke();if(!combined)syncScaleControls(plot,true);syncYPan(plot);return;
 }
 const [start,end]=view,{times}=data;
 const first=lower(start,times),last=upper(end,times)-1;
 const lines=series.map(c=>chartSeries(c,times,start,end,first,last,pw,top,ph));
 plot.cursorLayer.lines=lines.map(({c,y})=>({c,y}));
 syncYPan(plot);
 const x=t=>left+(t-start)/(end-start)*pw;
 ctx.font='11px "Segoe UI",Arial';ctx.lineWidth=1;ctx.textBaseline='middle';
 ctx.strokeStyle=theme.grid;
 if(combined){
  ctx.beginPath();
  for(let i=0;i<=4;i++){const yy=top+ph*i/4;ctx.moveTo(left,yy);ctx.lineTo(w-right,yy);}
  ctx.stroke();
  for(const {c,min,max,hasData} of lines){
   c.legendRange.textContent=hasData?'('+compact(min)+' … '+compact(max)+')':'—';
   c.legendRange.title=hasData?'':tr('noData');
  }
 }else{
  const {min,step:yStep,max,y}=lines[0];
  const first=Math.ceil((min-yStep*1e-9)/yStep)*yStep;
  for(let i=0;i<20;i++){const val=first+yStep*i;if(val>max+yStep*1e-9)break;const yp=y(val);ctx.beginPath();ctx.moveTo(left,yp);ctx.lineTo(w-right,yp);ctx.stroke();ctx.fillStyle=theme.muted;ctx.textAlign='right';ctx.fillText(compact(Math.abs(val)<yStep*1e-9?0:val),left-10,yp);}
 }
 const {ticks,step}=timeTicks(...view,pw);
 for(const t of ticks){const xp=x(t);ctx.strokeStyle=theme.grid;ctx.beginPath();ctx.moveTo(xp,top);ctx.lineTo(xp,top+ph);ctx.stroke();const d=new Date(t);ctx.fillStyle=theme.muted;ctx.textAlign=xp>w-right-40?'right':xp<left+40?'left':'center';const time=pad(d.getUTCHours())+':'+pad(d.getUTCMinutes())+(step<60000?':'+pad(d.getUTCSeconds())+(step<1000?'.'+String(d.getUTCMilliseconds()).padStart(3,'0'):''):'');ctx.fillText(time,xp,top+ph+17);ctx.font='10px "Segoe UI",Arial';ctx.fillText(pad(d.getUTCDate())+'.'+pad(d.getUTCMonth()+1)+'.'+d.getUTCFullYear(),xp,top+ph+32);ctx.font='11px "Segoe UI",Arial';}
 ctx.save();ctx.beginPath();ctx.rect(left,top,pw,ph);ctx.clip();
 for(const {c,points,y} of lines){
  const color=signalColor(c.series,theme),values=c.series.values;
  ctx.strokeStyle=ctx.fillStyle=color;ctx.lineWidth=1.4;ctx.lineJoin='round';
  if(combined)ctx.setLineDash(signalPatterns[signalPattern(c.series)]);
  traceSignal(ctx,points,values,i=>x(times[i]),y);
 }
 ctx.restore();
 if(!lines.some(line=>line.hasData)){ctx.fillStyle=theme.muted;ctx.textAlign='center';ctx.fillText(tr('noData'),left+pw/2,top+ph/2);}
}
function drawPlotCursors(plot,theme){
 if(!plot.cursorLayer)return;
 const {ctx}=sizeCanvas(plot.overlay,plot.cursorLayer),{lines}=plot.cursorLayer;
 if(!data.rows||!plot.geometry||hover<0&&!$('measureMode').checked)return;
 const {left,pw,top,ph}=plot.geometry;
 const x=t=>left+(t-view[0])/(view[1]-view[0])*pw;
 ctx.font='11px "Segoe UI",Arial';ctx.textBaseline='middle';
 ctx.save();ctx.beginPath();ctx.rect(left,top,pw,ph);ctx.clip();
 if(hover>=0&&data.times[hover]>=view[0]&&data.times[hover]<=view[1]){
  const xp=x(data.times[hover]);
  ctx.strokeStyle=theme.muted;ctx.lineWidth=1;ctx.setLineDash([4,4]);ctx.beginPath();ctx.moveTo(xp,top);ctx.lineTo(xp,top+ph);ctx.stroke();ctx.setLineDash([]);
  for(const {c,y} of lines){
   const val=c.series.values[hover];if(!Number.isFinite(val))continue;
   ctx.fillStyle=signalColor(c.series,theme);ctx.beginPath();ctx.arc(xp,y(val),3.4,0,Math.PI*2);ctx.fill();
  }
 }
 drawMeasurement(ctx,x,top,ph,theme);
 ctx.restore();
}
function overviewScale(width){
 const left=2,pw=Math.max(1,width-2*left),[start,end]=limits();
 const timePerPixel=(end-start)/pw,x=t=>left+(t-start)/timePerPixel;
 const xa=x(view[0]),xb=x(view[1]),canMove=view[0]>start||view[1]<end;
 const handleWidth=26;
 const handle=canMove&&pw>=handleWidth
  ? {x:Math.max(left,Math.min(left+pw-handleWidth,(xa+xb-handleWidth)/2)),y:7,width:handleWidth,height:16}
  : null;
 return {left,pw,start,timePerPixel,x,xa,xb,canMove,handle};
}
function drawOverview(theme){
 const canvasSize=canvasDimensions(overview);
 const {w,h,dpr}=canvasSize,s=data.series.find(s=>s.visible)||data.series[0];
 const themeName=document.documentElement.dataset.theme;
 if(!overviewBase||overviewBase.w!==w||overviewBase.h!==h||overviewBase.dpr!==dpr||overviewBase.s!==s||overviewBase.themeName!==themeName){
  const {ctx}=sizeCanvas(overview,canvasSize);
  overviewBase={...canvasSize,s,themeName};
  ctx.fillStyle=theme.bg;ctx.fillRect(2,4,w-4,h-8);
  if(data.rows){
   const {left,pw,x}=overviewScale(w);
   const points=collect(s,0,data.rows-1,pw,data.times),{min,max}=yRange(s,0,data.rows-1),y=v=>8+(max-v)/(max-min)*(h-16);
   ctx.save();ctx.beginPath();ctx.rect(left,4,pw,h-8);ctx.clip();ctx.strokeStyle=ctx.fillStyle=theme.muted;ctx.lineWidth=1;
   traceSignal(ctx,points,s.values,i=>x(data.times[i]),y);
   ctx.restore();
  }else{ctx.strokeStyle=theme.grid;ctx.strokeRect(2,4,w-4,h-8);}
 }
 const {ctx}=sizeCanvas(overviewSelection,canvasSize);
 if(!data.rows)return;
 const {left,pw,xa,xb}=overviewScale(w);
 ctx.save();ctx.beginPath();ctx.rect(left,4,pw,h-8);ctx.clip();
 ctx.globalAlpha=.72;ctx.fillStyle=theme.surface;ctx.fillRect(left,4,xa-left,h-8);ctx.fillRect(xb,4,left+pw-xb,h-8);ctx.globalAlpha=.13;ctx.fillStyle=theme.accent;ctx.fillRect(xa,4,xb-xa,h-8);ctx.globalAlpha=1;ctx.strokeStyle=theme.accent;ctx.strokeRect(xa,4,Math.max(1,xb-xa),h-8);
 for(const xx of[xa,xb]){ctx.fillStyle=theme.accent;ctx.fillRect(xx-3,h/2-10,6,20);ctx.fillStyle=theme.onAccent;ctx.fillRect(xx-.5,h/2-6,1,12);}
 ctx.restore();
}
function scheduleDraw(){
 baseDirty=true;
 scheduleCursorDraw();
}
function scheduleCursorDraw(){
 if(drawPending||!data)return;drawPending=true;
 requestAnimationFrame(()=>{
  drawPending=false;
  const visible=charts.filter(c=>c.series.visible);
  const combined=$('combineCharts').checked;
  const plots=combined?(visible.length?[combinedPlot]:[]):visible;
  if(baseDirty){
   baseDirty=false;
   theme=paintTheme();
   for(const c of charts){
    const color=signalColor(c.series,theme);
    c.dot.style.background=c.color.style.background=color;
    c.legendDot.style.setProperty('--signal-color',color);
   }
   for(const plot of plots)drawPlot(plot,combined?visible:[plot],theme);
   drawOverview(theme);
  }
  if(hoverDirty){hoverDirty=false;updateHover();}
  for(const plot of plots)drawPlotCursors(plot,theme);
 });
}
let hoverDirty=false;

function sampleValue(series,index){
 const value=series.values[index];
 return Number.isFinite(value)?formatValue(value)+(series.unit?' '+series.unit:''):'—';
}
function updateHover(){
 let status='—';
 if(hover>=0){
  const time=formatTime(data.times[hover]);
  status=hoverDistant?tr('nearestSample',{time}):time;
 }else if(data?.rows)status=tr('cursorHint');
 $('cursorTime').textContent=status;
 for(const chart of charts)chart.readingValue.textContent=sampleValue(chart.series,hover);
}
function selectSample(index,distant=false){
 if(index===hover&&distant===hoverDistant)return;
 hover=index;
 hoverDistant=distant;
 hoverDirty=true;
 scheduleCursorDraw();
}
function setHover(t){
 if(!data?.rows)return;
 const index=nearest(t);
 // Keep actual sample values available when the pointer crosses a long outage.
 selectSample(index,Math.abs(data.times[index]-t)>data.gapLimit);
}
function setText(element,value){
 if(element.textContent!==value)element.textContent=value;
}
function updateMeasurement(){
 const enabled=!!data?.rows&&$('measureMode').checked;
 $('measureMode').disabled=!data?.rows;
 $('measurementReadings').hidden=$('measureInstructions').hidden=$('clearMeasurement').hidden=!enabled;
 for(const key of ['A','B']){
  const reading=$('time'+key),value=measurement[key]===null?'—':formatTime(data.times[measurement[key]]);
  setText(reading,value);
 }
 const delta=$('deltaTime'),value='Δt = '+(measurement.A===null||measurement.B===null?'—':formatDuration(timeDifference(data.times[measurement.A],data.times[measurement.B]),tr('durationDays'),data.hasMilliseconds));
 setText(delta,value);
 if(!enabled)return;
 setText($('activeCursor'),tr('activeCursor',{cursor:measurement.active}));
 for(const chart of charts){
  setText(chart.cursorA,'A: '+sampleValue(chart.series,measurement.A));
  setText(chart.cursorB,'B: '+sampleValue(chart.series,measurement.B));
 }
}
function setMeasurement(key,index,advance=false){
 if(measurement[key]===index&&measurement.active===key&&!advance)return;
 measurement[key]=index;measurement.active=key;
 if(advance&&key==='A'&&measurement.B===null)measurement.active='B';
 updateMeasurement();scheduleCursorDraw();
}
function clearMeasurement(){
 if(drag)drag.canvas.style.cursor='crosshair';
 drag=null;measurement={A:null,B:null,active:'A'};
 updateMeasurement();scheduleCursorDraw();
}
function measurementLabelY(key,top){return top+(key==='A'?10:29);}
function measurementLabelX(x,left,right){return Math.max(left+10,Math.min(right-10,x));}
function drawMeasurement(ctx,x,top,ph,theme){
 if(!$('measureMode').checked)return;
 for(const key of ['A','B']){
  const index=measurement[key];if(index===null)continue;
  const time=data.times[index];if(time<view[0]||time>view[1])continue;
  const xp=x(time);ctx.strokeStyle=theme.accent;ctx.lineWidth=2;
  ctx.setLineDash(key==='A'?[]:[8,4]);ctx.beginPath();ctx.moveTo(xp,top);ctx.lineTo(xp,top+ph);ctx.stroke();ctx.setLineDash([]);
  const yy=measurementLabelY(key,top),labelX=measurementLabelX(xp,x(view[0]),x(view[1]));
  ctx.fillStyle=theme.surface;ctx.fillRect(labelX-9,yy-8,18,16);
  ctx.fillStyle=theme.accent;ctx.textAlign='center';ctx.fillText(key,labelX,yy);
 }
}
function toggleMeasurement(){
 const enabled=$('measureMode').checked;
 for(const {canvas} of [combinedPlot,...charts]){
  canvas.setAttribute('aria-describedby',enabled?'measureInstructions':'sampleInstructions');
  canvas.tabIndex=data?.rows?0:-1;
 }
 for(const chart of charts)chart.cursorValues.hidden=!enabled;
 if(!enabled){
  clearMeasurement();
  return;
 }
 if(drag)drag.canvas.style.cursor='crosshair';
 drag=null;
 updateMeasurement();scheduleCursorDraw();
}
$('measureMode').addEventListener('change',toggleMeasurement);
$('clearMeasurement').addEventListener('click',clearMeasurement);

function navigateMeasurement(key){
 const active=measurement.active;
 const index=measurement[active];
 switch(key){
  case 'a': case 'b':
   measurement.active=key.toUpperCase();
   updateMeasurement();
   break;
  case 'arrowleft': case 'arrowright': {
   const step=key==='arrowleft'?-1:1;
   const next=index===null?nearest((view[0]+view[1])/2):Math.max(0,Math.min(data.rows-1,index+step));
   setMeasurement(active,next);
   break;
  }
  case 'enter': case ' ':
   setMeasurement(active,hover>=0?hover:nearest((view[0]+view[1])/2),true);
   break;
  case 'home': case 'end':
   setMeasurement(active,key==='home'?0:data.rows-1);
   break;
  case 'delete':
   clearMeasurement();
   break;
  case 'escape':
   $('measureMode').checked=false;
   toggleMeasurement();
   break;
  default:
   return false;
 }
 return true;
}

function navigateTime(key){
 switch(key){
  case 'arrowleft': pan(-.25); break;
  case 'arrowright': pan(.25); break;
  case '+': case '=': zoom(.5); break;
  case '-': case '−': zoom(2); break;
  case 'home': case '0': reset(); break;
  default: return false;
 }
 return true;
}

function keyNavigation(event){
 if(!data?.rows||event.ctrlKey||event.altKey||event.metaKey)return;
 const key=event.key.toLowerCase();
 if(event.currentTarget!==overview){
  if(key==='r'){
   $('sampleReadings').focus();
   event.preventDefault();
   return;
  }
  if($('measureMode').checked){
   if(navigateMeasurement(key)){
    event.preventDefault();
    return;
   }
  }else if(['enter',' ','arrowup','arrowdown'].includes(key)){
   const first=lower(view[0],data.times),last=upper(view[1],data.times)-1;
   const start=hover<first||hover>last?nearest((view[0]+view[1])/2):hover;
   const step=key==='arrowup'?-1:key==='arrowdown'?1:0;
   if(first<=last)selectSample(Math.max(first,Math.min(last,start+step)));
   else selectSample(-1);
   event.preventDefault();
   return;
  }
 }
 if(navigateTime(key))event.preventDefault();
}

function measurementHit(plot,event){
 const g=plot.geometry;
 if(!g)return null;
 const rect=plot.canvas.getBoundingClientRect(),px=event.clientX-rect.left,py=event.clientY-rect.top;
 const right=g.left+g.pw;
 if(px<g.left||px>right||py<g.top||py>g.top+g.ph)return null;
 const [start,end]=view,time=start+chartFraction(plot,event)*(end-start);
 let hit=null,distance=10;
 for(const key of [measurement.active,measurement.active==='A'?'B':'A']){
  const index=measurement[key];
  if(index===null||data.times[index]<start||data.times[index]>end)continue;
  const x=g.left+(data.times[index]-start)/(end-start)*g.pw;
  if(Math.abs(px-measurementLabelX(x,g.left,right))<=9&&Math.abs(py-measurementLabelY(key,g.top))<=8)return {hit:key,time};
  const offset=Math.abs(px-x);
  if(offset<distance){hit=key;distance=offset;}
 }
 return {hit,time};
}

function bindChart(c){
 const canvas=c.canvas;
 const plotArea=element('div','plot-with-y-pan');
 const overlay=c.overlay=element('canvas','plot-overlay');overlay.setAttribute('aria-hidden','true');
 const yLabel=element('label','y-pan'),yCaption=element('span','','Y'),yInput=element('input');
 yInput.type='range';yInput.max=String(panSliderMax);yInput.step='any';yInput.disabled=true;
 yInput.setAttribute('aria-orientation','vertical');
 yLabel.append(yCaption,yInput);canvas.before(plotArea);plotArea.append(canvas,overlay,yLabel);c.yPan=yInput;
 yInput.addEventListener('input',()=>{
  if(yInput.disabled)return;
  if(c===combinedPlot){panCombinedY(yInput.valueAsNumber);return;}
  const signal=c,bounds=yPanBounds(signal);
  if(!bounds)return;
  const [lower,upper]=bounds,[min,max]=signal.yRange;
  const start=lower+(upper-lower)*yInput.valueAsNumber/panSliderMax;
  setManualY(signal,start,start+(max-min),true);
 });
 const label=element('label','time-pan'),caption=element('span'),input=element('input');
 caption.dataset.i18n='timePan';
 input.type='range';input.max=String(panSliderMax);input.step='any';input.disabled=true;
 label.append(caption,input);plotArea.after(label);c.timePan=input;
 input.addEventListener('input',()=>{
  if(input.disabled)return;
  const [min,max]=limits(),span=view[1]-view[0];
  const start=min+(max-min-span)*input.valueAsNumber/panSliderMax;
  setView(start,start+span);
 });
 canvas.addEventListener('wheel',e=>{
  if((!e.ctrlKey&&!e.shiftKey)||!data?.rows||!e.deltaY)return;
  e.preventDefault();
  const factor=Math.exp(Math.max(-250,Math.min(250,e.deltaY))*.003);
  if(e.ctrlKey){zoom(factor,chartFraction(c,e));return;}
  const rect=canvas.getBoundingClientRect(),g=c.geometry;
  const anchor=g?Math.max(0,Math.min(1,(g.top+g.ph-(e.clientY-rect.top)*g.h/rect.height)/g.ph)):.5;
  if(c===combinedPlot){
   for(const chart of charts)if(chart.series.visible)zoomY(chart,factor,anchor);
  }else zoomY(c,factor,anchor);
 },{passive:false});
 canvas.addEventListener('dblclick',()=>{if(!$('measureMode').checked)reset();});canvas.addEventListener('keydown',keyNavigation);
 canvas.addEventListener('pointerdown',e=>{if(!data?.rows||e.button!==0||drag)return;
  if($('measureMode').checked){
   const target=measurementHit(c,e);
   if(!target)return;
   const pending=measurement.A===null?'A':measurement.B===null?'B':null;
   if(!pending&&!target.hit)return;
   canvas.setPointerCapture(e.pointerId);
   drag={id:e.pointerId,canvas,x:e.clientX,y:e.clientY,pending,measurement:target.hit,time:target.time,moved:false};
   return;
  }
  canvas.setPointerCapture(e.pointerId);
  drag={id:e.pointerId,canvas,x:e.clientX,view:view.slice(),width:c.geometry?.pw||canvas.clientWidth,moved:false};
  canvas.style.cursor='grabbing';
 });
 const ownsDrag=e=>drag?.canvas===canvas&&drag.id===e.pointerId;
 const pointerTime=e=>view[0]+chartFraction(c,e)*(view[1]-view[0]);
 canvas.addEventListener('pointermove',e=>{
  if(!ownsDrag(e)){if(!drag)setHover(pointerTime(e));return;}
  if(drag.view){
   if(Math.abs(drag.x-e.clientX)>3)drag.moved=true;
   const shift=(drag.x-e.clientX)/drag.width*(drag.view[1]-drag.view[0]);
   if(drag.moved)setView(drag.view[0]+shift,drag.view[1]+shift);
  }else{
   if(Math.hypot(drag.x-e.clientX,drag.y-e.clientY)>3)drag.moved=true;
   if(drag.moved&&drag.measurement)setMeasurement(drag.measurement,nearest(pointerTime(e)));
  }
 });
 canvas.addEventListener('pointerup',e=>{
  if(!ownsDrag(e))return;
  if(drag.view){if(!drag.moved)setHover(pointerTime(e));}
  else if(drag.moved){if(drag.measurement)setMeasurement(drag.measurement,nearest(pointerTime(e)));}
  else if(drag.pending)setMeasurement(drag.pending,nearest(drag.time),true);
  else if(drag.measurement)setMeasurement(drag.measurement,measurement[drag.measurement]);
  drag=null;canvas.style.cursor='crosshair';
 });
 const cancelDrag=e=>{if(ownsDrag(e)){drag=null;canvas.style.cursor='crosshair';}};
 canvas.addEventListener('lostpointercapture',cancelDrag);
 canvas.addEventListener('pointercancel',cancelDrag);
 canvas.addEventListener('pointerleave',e=>{
  if(!drag&&e.pointerType!=='touch')selectSample(-1);
 });
}

function overviewHit(e){
 const rect=e.currentTarget.getBoundingClientRect(),width=Math.max(1,Math.round(rect.width));
 const scaleX=width/rect.width,px=(e.clientX-rect.left)*scaleX;
 const py=(e.clientY-rect.top)*Math.max(1,Math.round(rect.height))/rect.height;
 const {left,start,timePerPixel,xa,xb,canMove,handle}=overviewScale(width);
 const leftDistance=Math.abs(px-xa),rightDistance=Math.abs(px-xb);
 const onHandle=handle&&px>=handle.x&&px<=handle.x+handle.width&&py>=handle.y&&py<=handle.y+handle.height;
 let mode='move';
 if(!onHandle){
  if(Math.min(leftDistance,rightDistance)<=9)mode=leftDistance<=rightDistance?'left':'right';
  else if(px<xa||px>xb)mode='jump';
 }
 return {mode,canMove,time:start+(px-left)*timePerPixel,scale:timePerPixel*scaleX};
}
function overviewCursor(mode,canMove,dragging=false){
 if(mode==='left'||mode==='right')return 'ew-resize';
 if(!canMove)return 'default';
 if(mode==='jump')return 'pointer';
 return dragging?'grabbing':'grab';
}

overview.addEventListener('pointerdown',e=>{
 if(!data?.rows||e.button!==0||overviewDrag)return;
 const {mode,canMove,time,scale}=overviewHit(e);
 if(mode==='jump'){
  const span=view[1]-view[0];
  setView(time-span/2,time+span/2);
 }
 overviewDrag={id:e.pointerId,mode:mode==='jump'?'move':mode,x:e.clientX,view:view.slice(),scale};
 overview.setPointerCapture(e.pointerId);
 overview.style.cursor=overviewCursor(overviewDrag.mode,canMove,true);
});
overview.addEventListener('pointermove',e=>{
 if(!data?.rows)return;
 if(!overviewDrag){
  const {mode,canMove}=overviewHit(e);
  overview.style.cursor=overviewCursor(mode,canMove);
  return;
 }
 if(e.pointerId!==overviewDrag.id)return;
 const delta=(e.clientX-overviewDrag.x)*overviewDrag.scale,[start,end]=overviewDrag.view;
 const [min,max]=limits(),minSpan=Math.min(end-start,minViewSpan(max-min));
 if(overviewDrag.mode==='left')setView(Math.max(min,Math.min(start+delta,end-minSpan)),end);
 else if(overviewDrag.mode==='right')setView(start,Math.min(max,Math.max(end+delta,start+minSpan)));
 else setView(start+delta,end+delta);
});
for(const type of['pointerup','pointercancel','lostpointercapture']){
 overview.addEventListener(type,e=>{
  if(e.pointerId!==overviewDrag?.id)return;
  overviewDrag=null;
  overview.style.cursor='';
 });
}
overview.addEventListener('dblclick',reset);overview.addEventListener('keydown',keyNavigation);
bindChart(combinedPlot);
$('combineCharts').addEventListener('change',updateChartVisibility);
$('cancelLoad').addEventListener('click',stopLoad);
$('loading').addEventListener('keydown',event=>{
 if(event.key==='Escape')stopLoad();
 else if(event.key==='Tab')event.preventDefault();
});
window.addEventListener('pagehide',stopLoad);
$('openBtn').addEventListener('click',()=>$('fileInput').click());
$('fileInput').addEventListener('change',e=>{loadFile(e.target.files[0]);e.target.value='';});
$('helpBtn').addEventListener('click',()=>$('help').showModal());
$('closeHelp').addEventListener('click',()=>$('help').close());
$('help').addEventListener('close',()=>{if(!worker)$('helpBtn').focus();});
$('resetBtn').addEventListener('click',reset);$('zoomInBtn').addEventListener('click',()=>zoom(.5));$('zoomOutBtn').addEventListener('click',()=>zoom(2));$('prevBtn').addEventListener('click',()=>pan(-.8));$('nextBtn').addEventListener('click',()=>pan(.8));
for(const b of document.querySelectorAll('.preset'))b.addEventListener('click',()=>{const span=Number(b.dataset.span),center=hover>=0?data.times[hover]:(view[0]+view[1])/2;setView(center-span/2,center+span/2);});
$('allBtn').addEventListener('click',()=>{
 for(const chart of charts)chart.check.checked=chart.series.visible=true;
 updateChartVisibility();
});
const signalPicker=$('signalPicker');
document.addEventListener('click',e=>{
 if(signalPicker.open&&!signalPicker.contains(e.target))signalPicker.open=false;
});
document.addEventListener('focusin',event=>{
 if(signalPicker.open&&!signalPicker.contains(event.target))signalPicker.open=false;
});
signalPicker.addEventListener('keydown',e=>{
 if(e.key!=='Escape'||!signalPicker.open)return;
 e.preventDefault();signalPicker.open=false;signalPicker.querySelector('summary').focus();
});
function clearRangeError(){
 $('rangeError').hidden=true;
 $('fromInput').removeAttribute('aria-invalid');
 $('toInput').removeAttribute('aria-invalid');
}
$('rangeForm').addEventListener('input',clearRangeError);
$('rangeForm').addEventListener('submit',event=>{
 event.preventDefault();
 const from=$('fromInput'),to=$('toInput');
 const start=parseInput(from.value),end=parseInput(to.value);
 if(!Number.isFinite(start)||!Number.isFinite(end)||start>=end){
  $('rangeError').hidden=false;
  const invalid=Number.isFinite(start)?to:from;
  invalid.setAttribute('aria-invalid','true');
  invalid.focus();
  return;
 }
 setView(start,end);
});
function closeLanguageMenu(restoreFocus=false){
 $('languageMenu').hidden=true;
 $('languageBtn').setAttribute('aria-expanded','false');
 if(restoreFocus)$('languageBtn').focus();
}
function openLanguageMenu(){
 const menu=$('languageMenu');
 menu.hidden=false;
 $('languageBtn').setAttribute('aria-expanded','true');
 menu.querySelector('[aria-checked="true"]').focus();
}
$('languageBtn').addEventListener('click',()=>{
 if($('languageMenu').hidden)openLanguageMenu();
 else closeLanguageMenu(true);
});
$('languageBtn').addEventListener('keydown',event=>{
 if(event.key!=='ArrowDown'&&event.key!=='ArrowUp')return;
 event.preventDefault();
 openLanguageMenu();
});
$('languageMenu').addEventListener('click',event=>{
 const button=event.target.closest('[data-language]');
 if(!button)return;
 lang=button.dataset.language;
 try{localStorage.setItem('hmi-language',lang);}catch{}
 applyLanguage();
 closeLanguageMenu(true);
});
$('languageMenu').addEventListener('keydown',event=>{
 const items=[...event.currentTarget.querySelectorAll('[data-language]')];
 const index=items.indexOf(document.activeElement);
 switch(event.key){
  case 'ArrowDown': items[(index+1)%items.length].focus(); break;
  case 'ArrowUp': items[(index-1+items.length)%items.length].focus(); break;
  case 'Home': items[0].focus(); break;
  case 'End': items.at(-1).focus(); break;
  case 'Escape': closeLanguageMenu(true); break;
  case 'Tab':
   // Start native Tab navigation at the menu button in either direction.
   closeLanguageMenu(true);
   return;
  default: return;
 }
 event.preventDefault();
});
document.addEventListener('click',e=>{if(!e.target.closest('.language-picker'))closeLanguageMenu();});
document.addEventListener('focusin',e=>{if(!e.target.closest('.language-picker'))closeLanguageMenu();});
new MutationObserver(scheduleDraw).observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
window.addEventListener('resize',scheduleDraw);
const sidebar=document.querySelectorAll('.sidebar')[0];
if(sidebar){
 const workspace=$('workspace');
 const summary=signalPicker.querySelector('summary');
 let openingOffset=0, stickyTop=0;
 summary.addEventListener('click',()=>{
  if(signalPicker.open)return;
  // Keep the summary at its current position when the list expands in flow.
  openingOffset=sidebar.getBoundingClientRect().top-workspace.getBoundingClientRect().top;
  stickyTop=parseFloat(getComputedStyle(sidebar).top)||0;
  sidebar.style.setProperty('--picker-offset',openingOffset+'px');
 });
 window.addEventListener('scroll',()=>{
  if(!signalPicker.open||openingOffset<=0)return;
  const offset=Math.max(0,stickyTop-workspace.getBoundingClientRect().top);
  if(offset<openingOffset){
   openingOffset=offset;
   sidebar.style.setProperty('--picker-offset',offset+'px');
  }
 },{passive:true});
 const fitSidebar=()=>{
  const height=sidebar.offsetHeight;
  sidebar.style.setProperty('--sidebar-height',height+'px');
  sidebar.dataset.fits=String(height+32<=window.innerHeight);
 };
 new ResizeObserver(fitSidebar).observe(sidebar);
 window.addEventListener('resize',fitSidebar);
}
document.addEventListener('dragenter',e=>{if(e.dataTransfer.types.includes('Files')){e.preventDefault();dragDepth++;$('dragOverlay').hidden=false;}});
document.addEventListener('dragover',e=>{if(e.dataTransfer.types.includes('Files')){e.preventDefault();e.dataTransfer.dropEffect='copy';}});
document.addEventListener('dragleave',e=>{e.preventDefault();dragDepth=Math.max(0,dragDepth-1);if(!dragDepth)$('dragOverlay').hidden=true;});
document.addEventListener('drop',e=>{e.preventDefault();dragDepth=0;$('dragOverlay').hidden=true;if(e.dataTransfer.files.length)loadFile(e.dataTransfer.files[0]);});
mountEmptyWorkspace();
// Read-only diagnostics used by regression checks.
window.HMIApp={inspect:()=>data?({rows:data.rows,measurement:{...measurement,times:['A','B'].map(k=>measurement[k]===null?null:data.times[measurement[k]]),delta:measurement.A===null||measurement.B===null?null:timeDifference(data.times[measurement.A],data.times[measurement.B])},language:lang,theme:document.documentElement.dataset.theme,series:charts.map(c=>({name:c.series.name,label:c.series.label,visible:c.series.visible,autoY:c.autoY,yRange:c.yRange,manualRange:c.manualRange})),first:data.rows?formatTime(data.times[0]):null,last:data.rows?formatTime(data.times.at(-1)):null,view:data.rows?view.map(t=>formatTime(t)):null,span:data.rows?view[1]-view[0]:0,skipped:data.skipped,gaps:data.gaps,hover:hover>=0?{time:formatTime(data.times[hover]),values:data.series.map(s=>s.values[hover])}:null}):null};
