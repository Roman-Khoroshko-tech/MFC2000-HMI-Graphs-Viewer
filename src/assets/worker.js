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
 function buildLevels(v){const levels=[];for(const block of [64,1024,16384]){const size=Math.ceil(v.length/block),mi=new Uint32Array(size),ma=new Uint32Array(size),missing=new Uint8Array(size);mi.fill(NONE);ma.fill(NONE);const prev=levels.at(-1);for(let k=0;k<size;k++){if(!prev){for(let j=k*block;j<Math.min(v.length,(k+1)*block);j++){if(!Number.isFinite(v[j])){missing[k]=1;continue;}if(mi[k]===NONE||v[j]<v[mi[k]])mi[k]=j;if(ma[k]===NONE||v[j]>v[ma[k]])ma[k]=j;}}else{const start=k*16,end=Math.min(prev.min.length,start+16);for(let j=start;j<end;j++){let a=prev.min[j],b=prev.max[j];if(prev.missing[j])missing[k]=1;if(a!==NONE&&(mi[k]===NONE||v[a]<v[mi[k]]))mi[k]=a;if(b!==NONE&&(ma[k]===NONE||v[b]>v[ma[k]]))ma[k]=b;}}}levels.push({block,min:mi,max:ma,missing});}return levels;}
 self.onmessage=async e=>{try{const file=e.data;self.postMessage({progress:'progressRead',args:{file:file.name}});const text=(await file.text()).replace(/^\uFEFF/,'');if(!text.trim())throw Error('errorEmpty');let sep=',',best=0,headerError=null;for(const s of [',',';','\t']){try{const count=rows(text,s).next().value?.length||0;if(count>best){best=count;sep=s;}}catch(err){headerError=err;}}if(best<2&&headerError)throw headerError;const iter=rows(text,sep),headers=iter.next().value?.map(s=>s.trim());if(!headers||headers.length<2)throw Error('errorColumns');let timeCol=headers.findIndex(s=>/^(timestamp|date.?time|time|дата.?час)$/i.test(s));if(timeCol<0)timeCol=0;let capacity=1;for(let i=0;i<text.length;i++)if(text.charCodeAt(i)===10||(text.charCodeAt(i)===13&&text.charCodeAt(i+1)!==10))capacity++;const times=new Float64Array(capacity),columns=headers.map((_,i)=>i===timeCol?null:new Float64Array(capacity)),numericCount=new Array(headers.length).fill(0);let count=0,skipped=0,missing=0,sorted=false,hasMilliseconds=false;for(const row of iter){if(row.length!==headers.length){skipped++;continue;}const t=timestamp(row[timeCol]);if(!Number.isFinite(t)){skipped++;continue;}if(count&&t<times[count-1])sorted=true;times[count]=t;if(/[.,]\d{1,3}$/.test(row[timeCol].trim()))hasMilliseconds=true;for(let c=0;c<headers.length;c++){if(c===timeCol)continue;const n=number(row[c]);columns[c][count]=n;if(Number.isFinite(n))numericCount[c]++;}count++;if(count%50000===0)self.postMessage({progress:'progressCount',args:{count}});}if(!count)throw Error('errorDates');let t=times.slice(0,count),cs=columns.map(v=>v?v.slice(0,count):null);if(sorted){self.postMessage({progress:'progressSort'});const order=Array.from({length:count},(_,i)=>i).sort((a,b)=>t[a]-t[b]);t=Float64Array.from(order,i=>t[i]);cs=cs.map(v=>v?Float64Array.from(order,i=>v[i]):null);}const deltas=[];let duplicates=0;for(let i=1;i<count;i++){const delta=t[i]-t[i-1];if(delta>0&&deltas.length<10000)deltas.push(delta);if(!delta)duplicates++;}deltas.sort((a,b)=>a-b);const cadence=deltas.length?deltas[Math.floor(deltas.length/2)]:5000,gapLimit=Math.max(cadence*3,1000);const segments=[];let start=0,gaps=0;for(let i=1;i<count;i++)if(t[i]-t[i-1]>gapLimit){segments.push([start,i-1]);start=i;gaps++;}segments.push([start,count-1]);const series=[],ignored=[];self.postMessage({progress:'progressScale'});for(let c=0;c<headers.length;c++){if(c===timeCol)continue;if(!numericCount[c]){ignored.push(headers[c]);continue;}missing+=count-numericCount[c];series.push({name:headers[c],values:cs[c],levels:buildLevels(cs[c])});}if(!series.length)throw Error('errorNumbers');const data={times:t,series,cadence,gapLimit,segments,rows:count,skipped,missing,hasMilliseconds,sorted,duplicates,gaps,ignored,fileName:file.name};const buffers=[t.buffer];for(const s of series){buffers.push(s.values.buffer);for(const l of s.levels)buffers.push(l.min.buffer,l.max.buffer,l.missing.buffer);}self.postMessage({data},buffers);}catch(err){self.postMessage({error:err.message||'errorRead'});}};
}
