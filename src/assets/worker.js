function workerMain(){
 const NONE=4294967295;
 // A quote may only open at the start of a field. After its closing
 // quote only a delimiter, a record terminator or EOF is legal.
 function* rows(text,sep){
  let row=[],field='',state='start';
  for(let i=0;i<text.length;i++){
   const c=text[i];
   if(state==='quoted'){
    if(c==='"'){if(text[i+1]==='"'){field+='"';i++;}else state='closed';}
    else field+=c;
    continue;
   }
   if(c===sep){row.push(field);field='';state='start';}
   else if(c==='\n'||c==='\r'){
    if(c==='\r'&&text[i+1]==='\n')i++;
    row.push(field);if(row.some(v=>v.trim()!==''))yield row;
    row=[];field='';state='start';
   }else if(state==='closed')throw Error('errorQuoteSyntax');
   else if(c==='"'){
    if(state!=='start')throw Error('errorQuoteSyntax');state='quoted';
   }else{field+=c;state='plain';}
  }
  if(state==='quoted')throw Error('errorQuote');
  row.push(field);if(row.some(v=>v.trim()!==''))yield row;
 }
 function timestamp(s){s=s.trim();let m=s.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{4})\s*(?:-\s*)?(\d{1,2}):(\d{2}):(\d{2})(?:[.,](\d{1,3}))?$/),y,mo,d,h,mi,se,ms;if(m){[,d,mo,y,h,mi,se,ms]=m;}else{m=s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:[.,](\d{1,3}))?$/);if(!m)return NaN;[,y,mo,d,h,mi,se,ms]=m;}y=+y;mo=+mo;d=+d;h=+h;mi=+mi;se=+se;ms=ms?+ms.padEnd(3,'0'):0;const t=Date.UTC(y,mo-1,d,h,mi,se,ms),z=new Date(t);return z.getUTCFullYear()===y&&z.getUTCMonth()===mo-1&&z.getUTCDate()===d&&z.getUTCHours()===h&&z.getUTCMinutes()===mi&&z.getUTCSeconds()===se?t:NaN;}
 function number(s){s=s.trim();if(!s)return NaN;const n=Number(s.replace(',','.'));return Number.isFinite(n)?n:NaN;}
 function buildLevels(values){
  const levels=[];
  for(const block of [16,256,4096,65536]){
   const size=Math.ceil(values.length/block),min=new Uint32Array(size),max=new Uint32Array(size);
   const previous=levels.at(-1);
   for(let k=0;k<size;k++){
    let low=NONE,high=NONE;
    const stride=previous?16:block;
    const end=Math.min((k+1)*stride,previous?previous.min.length:values.length);
    for(let j=k*stride;j<end;j++){
     const a=previous?previous.min[j]:j,b=previous?previous.max[j]:j;
     if(a===NONE||!Number.isFinite(values[a]))continue;
     if(low===NONE||values[a]<values[low])low=a;
     if(high===NONE||values[b]>values[high])high=b;
    }
    min[k]=low;max[k]=high;
   }
   levels.push({block,min,max});
  }
  return levels;
 }
 function buildRuns(values,gapStarts){
  // Keep the common single-run case small and use compact pairs for fragmented signals.
  let runs=new Uint32Array(2),length=0,start=-1,gap=0;
  function finish(end){
   if(start<0)return;
   if(length===runs.length){
    const larger=new Uint32Array(length*2);
    larger.set(runs);runs=larger;
   }
   runs[length++]=start;runs[length++]=end;start=-1;
  }
  for(let i=0;i<values.length;i++){
   if(i===gapStarts[gap]){finish(i-1);gap++;}
   if(!Number.isFinite(values[i]))finish(i-1);
   else if(start<0)start=i;
  }
  finish(values.length-1);
  return runs.slice(0,length);
 }
 function parse(text){
  if(!/\S/.test(text))throw Error('errorEmpty');
  let sep=',',best=0,headerError=null;
  for(const s of [',',';','\t']){
   try{const count=rows(text,s).next().value?.length||0;if(count>best){best=count;sep=s;}}
   catch(err){headerError=err;}
  }
  if(best<2&&headerError)throw headerError;
  const iter=rows(text,sep),headers=iter.next().value?.map(s=>s.trim());
  if(!headers||headers.length<2)throw Error('errorColumns');
  let timeCol=headers.findIndex(s=>/^(timestamp|date.?time|time|дата.?час)$/i.test(s));
  if(timeCol<0)timeCol=0;
  let capacity=1;
  for(let i=0;i<text.length;i++)if(text.charCodeAt(i)===10||(text.charCodeAt(i)===13&&text.charCodeAt(i+1)!==10))capacity++;
  const times=new Float64Array(capacity);
  const columns=headers.map((_,i)=>i===timeCol?null:new Float64Array(capacity));
  const numericCount=new Array(headers.length).fill(0);
  let count=0,skipped=0,sorted=false,hasMilliseconds=false;
  for(const row of iter){
   if(row.length!==headers.length){skipped++;continue;}
   const t=timestamp(row[timeCol]);
   if(!Number.isFinite(t)){skipped++;continue;}
   if(count&&t<times[count-1])sorted=true;
   times[count]=t;
   if(!hasMilliseconds&&/[.,]\d{1,3}$/.test(row[timeCol].trim()))hasMilliseconds=true;
   for(let c=0;c<headers.length;c++){
    if(c===timeCol)continue;
    const n=number(row[c]);
    columns[c][count]=n;if(Number.isFinite(n))numericCount[c]++;
   }
   count++;
   if(count%50000===0)self.postMessage({progress:'progressCount',args:{count}});
  }
  if(!count)throw Error('errorDates');
  return {times,columns,numericCount,headers,timeCol,count,skipped,sorted,hasMilliseconds};
 }
 function prepare(parsed,fileName){
  const {times,columns,numericCount,headers,timeCol,count,skipped,sorted,hasMilliseconds}=parsed;
  let order;
  if(sorted){
   self.postMessage({progress:'progressSort'});
   order=new Uint32Array(count);
   for(let i=0;i<count;i++)order[i]=i;
   order.sort((a,b)=>times[a]-times[b]);
  }
  function trim(values){
   if(order){
    const reordered=new Float64Array(count);
    for(let i=0;i<count;i++)reordered[i]=values[order[i]];
    return reordered;
   }
   // Release excess storage for files with many skipped lines or multiline fields.
   return values.length-count>count/8?values.slice(0,count):values.subarray(0,count);
  }
  const t=trim(times);
  parsed.times=null;
  for(let c=0;c<headers.length;c++)columns[c]=numericCount[c]?trim(columns[c]):null;
  order=null;
  self.postMessage({progress:'progressScale'});
  const deltas=[];
  let duplicates=0;
  for(let i=1;i<count;i++){
   const delta=t[i]-t[i-1];
   if(delta>0&&deltas.length<10000)deltas.push(delta);
   if(!delta)duplicates++;
  }
  deltas.sort((a,b)=>a-b);
  const cadence=deltas.length?deltas[Math.floor(deltas.length/2)]:5000,gapLimit=Math.max(cadence*3,1000);
  const gapStarts=[];
  for(let i=1;i<count;i++)if(t[i]-t[i-1]>gapLimit)gapStarts.push(i);
  const series=[],ignored=[],buffers=[t.buffer];
  let missing=0;
  for(let c=0;c<headers.length;c++){
   if(c===timeCol)continue;
   if(!numericCount[c]){ignored.push(headers[c]);continue;}
   missing+=count-numericCount[c];
   const values=columns[c],levels=buildLevels(values),runs=buildRuns(values,gapStarts);
   series.push({name:headers[c],values,levels,runs});
   buffers.push(values.buffer,runs.buffer);
   for(const level of levels)buffers.push(level.min.buffer,level.max.buffer);
  }
  if(!series.length)throw Error('errorNumbers');
  const data={times:t,series,cadence,gapLimit,rows:count,skipped,missing,hasMilliseconds,sorted,duplicates,gaps:gapStarts.length,ignored,fileName};
  self.postMessage({data},buffers);
 }
 self.onmessage=async e=>{
  try{
   const file=e.data;
   self.postMessage({progress:'progressRead',args:{file:file.name}});
   let text=await file.text();
   self.postMessage({progress:'progressParse'});
   const parsed=parse(text.replace(/^\uFEFF/,''));
   text=null;
   prepare(parsed,file.name);
  }catch(err){self.postMessage({error:err.message||'errorRead'});}
 };
}
