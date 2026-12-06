function inputTime(t){const d=new Date(Math.round(t)),ms=d.getUTCMilliseconds();return d.getUTCFullYear()+'-'+pad(d.getUTCMonth()+1)+'-'+pad(d.getUTCDate())+'T'+pad(d.getUTCHours())+':'+pad(d.getUTCMinutes())+':'+pad(d.getUTCSeconds())+(ms?'.'+String(ms).padStart(3,'0'):'');}

function parseInput(s){
 const m=s.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/);if(!m)return NaN;
 const [,year,month,day,hour,minute,second='0',fraction='0']=m;
 const t=Date.UTC(+year,+month-1,+day,+hour,+minute,+second,+fraction.padEnd(3,'0')),d=new Date(t);
 return d.getUTCFullYear()===+year&&d.getUTCMonth()===+month-1&&d.getUTCDate()===+day&&d.getUTCHours()===+hour&&d.getUTCMinutes()===+minute&&d.getUTCSeconds()===+second?t:NaN;
}

function lower(t){let lo=0,hi=data.times.length;while(lo<hi){const m=Math.floor((lo+hi)/2);if(data.times[m]<t)lo=m+1;else hi=m;}return lo;}

function upper(t){let lo=0,hi=data.times.length;while(lo<hi){const m=Math.floor((lo+hi)/2);if(data.times[m]<=t)lo=m+1;else hi=m;}return lo;}

function nearest(t){const i=lower(t);if(!i)return 0;if(i>=data.rows)return data.rows-1;return t-data.times[i-1]<=data.times[i]-t?i-1:i;}

function timeDifference(a,b){return Math.abs(b-a);}
function formatDuration(ms,daysLabel='d',withMilliseconds=false){
 ms=Math.round(ms);const days=Math.floor(ms/86400000);ms%=86400000;
 const hours=Math.floor(ms/3600000);ms%=3600000;
 const minutes=Math.floor(ms/60000);ms%=60000;
 const seconds=Math.floor(ms/1000),fraction=ms%1000;
 return (days?days+' '+daysLabel+' ':'')+pad(hours)+':'+pad(minutes)+':'+pad(seconds)+(fraction||withMilliseconds?'.'+String(fraction).padStart(3,'0'):'');
}

function limits(){const a=data.times[0],b=data.times.at(-1);return [a,b>a?b:a+Math.max(data.cadence,1000)];}

function canvasDimensions(canvas){
 const r=canvas.getBoundingClientRect();
 return {w:Math.max(1,Math.round(r.width)),h:Math.max(1,Math.round(r.height)),dpr:Math.min(window.devicePixelRatio||1,2)};
}
function sizeCanvas(canvas,{w,h,dpr}=canvasDimensions(canvas)){
 const width=Math.round(w*dpr),height=Math.round(h*dpr);
 if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
 const ctx=canvas.getContext('2d');
 ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,h);
 return {ctx,w,h,dpr};
}

function extrema(s,lo,hi){
 const {values,levels}=s;
 let min=-1,max=-1;
 while(lo<=hi){
  let a=lo,b=lo,step=1;
  for(let k=levels.length-1;k>=0;k--){
   const level=levels[k],block=level.block;
   if(lo%block||lo+block-1>hi)continue;
   const index=lo/block;
   a=level.min[index];b=level.max[index];step=block;
   break;
  }
  if(Number.isFinite(values[a])){
   if(min<0||values[a]<values[min])min=a;
   if(max<0||values[b]>values[max])max=b;
  }
  lo+=step;
 }
 return [min,max];
}

function runAt(runs,index,useEnd){
 let lo=0,hi=runs.length/2;
 while(lo<hi){
  const mid=Math.floor((lo+hi)/2);
  if(runs[mid*2+(useEnd?1:0)]<index)lo=mid+1;
  else hi=mid;
 }
 return lo;
}

// In a crowded time pixel, keep up to eight continuous fragments. If there
// are more, preserve the edge fragments and draw the interior extrema as
// disconnected markers. Each plotted line remains within one original run.
function collect(s,lo,hi,target,from=data.times[lo],to=data.times[hi]){
 const result=[],{runs}=s;
 const pixels=Math.max(1,Math.floor(target));
 let lastRun=-1,lastEnd=-2;
 function append(run,a,b,exact){
  a=Math.max(a,runs[run*2]);b=Math.min(b,runs[run*2+1]);
  if(lastRun!==run||lastEnd+1!==a)result.push(-1);
  if(exact){
   for(let i=a;i<=b;i++)result.push(i);
  }else{
   const [min,max]=extrema(s,a,b);
   result.push(a);
   for(const i of [Math.min(min,max),Math.max(min,max)])if(i>a&&i<b&&result.at(-1)!==i)result.push(i);
   if(b>a)result.push(b);
  }
  lastRun=run;lastEnd=b;
 }
 function band(a,b,exact=false){
  if(a>b)return;
  const first=runAt(runs,a,true),end=runAt(runs,b+1,false);
  if(end-first<=8||exact){
   for(let run=first;run<end;run++)append(run,a,b,exact);
   return;
  }
  append(first,a,b,false);
  const [min,max]=extrema(s,runs[first*2+1]+1,runs[(end-1)*2]-1);
  result.push(-1,Math.min(min,max));
  if(min!==max)result.push(-1,Math.max(min,max));
  append(end-1,a,b,false);
 }
 if(hi-lo+1<=pixels*4){
  band(lo,hi,true);
 }else{
  let start=Math.max(lo,lower(from));
  band(lo,start-1);
  const end=Math.min(hi+1,upper(to));
  for(let pixel=1;pixel<=pixels&&start<end;pixel++){
   const next=pixel===pixels?end:Math.min(end,lower(from+(to-from)*pixel/pixels));
   if(next>start){band(start,next-1);start=next;}
  }
  band(start,hi);
 }
 return result;
}

function yRange(s,lo,hi){
 const [low,high]=extrema(s,lo,hi);
 if(low<0)return {min:0,max:1,extent:null};
 const min=s.values[low],max=s.values[high],extent=[min,max];
 if(min===max){
  const pad=Math.max(Math.abs(min)*.05,1);
  return {min:min-pad,max:max+pad,extent};
 }
 const extra=(max-min)*.08;
 return {min:min>=0?Math.max(0,min-extra):min-extra,max:max+extra,extent};
}

function niceAxis(min,max){const raw=(max-min)/5,base=10**Math.floor(Math.log10(raw)),step=base*([1,2,2.5,5,10].find(n=>n>=raw/base)||10);return [Math.floor(min/step)*step,Math.ceil(max/step)*step,step];}

function timeTicks(a,b,width){const steps=[1,2,5,10,20,50,100,200,500,1000,2000,5000,10000,15000,30000,60000,120000,300000,600000,900000,1800000,3600000,7200000,10800000,21600000,43200000,86400000,172800000,259200000,432000000,604800000,1209600000,2592000000];const desired=(b-a)/Math.max(2,Math.floor(width/145));const step=steps.find(v=>v>=desired)||Math.ceil(desired/2592000000)*2592000000;const ticks=[];for(let t=Math.ceil(a/step)*step;t<=b&&ticks.length<30;t+=step)ticks.push(t);return {ticks,step};}

function chartFraction(c,event){const r=c.canvas.getBoundingClientRect(),g=c.geometry||{left:70,pw:r.width-88};return Math.max(0,Math.min(1,(event.clientX-r.left-g.left)/g.pw));}

function keyNavigation(e){if(!data?.rows)return;
 if($('measureMode').checked&&e.currentTarget!==$('overview')){
  const key=measurement.active;
  if(e.key.toLowerCase()==='a'||e.key.toLowerCase()==='b'){measurement.active=e.key.toUpperCase();updateMeasurement();}
  else if(e.key==='ArrowLeft'||e.key==='ArrowRight'){
   const index=measurement[key],step=e.key==='ArrowLeft'?-1:1;
   setMeasurement(key,index===null?nearest((view[0]+view[1])/2):Math.max(0,Math.min(data.rows-1,index+step)));
  }
  else if(e.key==='Enter'||e.key===' '){setMeasurement(key,hover>=0?hover:nearest((view[0]+view[1])/2),true);}
  else if(e.key==='Home'||e.key==='End'){setMeasurement(key,e.key==='Home'?0:data.rows-1);}
  else if(e.key==='Delete'){clearMeasurement();}
  else if(e.key==='Escape'){$('measureMode').checked=false;toggleMeasurement();}
  else {keyNavigationTime(e);return;}e.preventDefault();return;
 }keyNavigationTime(e);
}
function keyNavigationTime(e){if(!data?.rows)return;if(e.key==='ArrowLeft'){pan(-.25);}else if(e.key==='ArrowRight'){pan(.25);}else if(e.key==='+'||e.key==='='){zoom(.5);}else if(e.key==='-'||e.key==='−'){zoom(2);}else if(e.key==='Home'||e.key==='0'){reset();}else return;e.preventDefault();}

// Draw each continuous run separately, including its singleton marker.
// Both full plots and the overview use this path, after gap-aware collection.
function traceSignal(ctx,points,values,x,y){
 const singletons=[];let count=0,last=-1;
 const finish=()=>{if(count===1)singletons.push(last);count=0;};
 ctx.beginPath();
 for(const i of points){
  if(i<0||!Number.isFinite(values[i])){finish();continue;}
  if(count)ctx.lineTo(x(i),y(values[i]));else ctx.moveTo(x(i),y(values[i]));
  count++;last=i;
 }
 finish();ctx.stroke();
 for(const i of singletons){ctx.beginPath();ctx.arc(x(i),y(values[i]),3,0,Math.PI*2);ctx.fill();}
}
