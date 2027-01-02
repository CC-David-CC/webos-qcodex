// Only display diagnostics from a successful Craft result. The preview can
// truncate the reply before its warnings. Keep this display separate from the
// transcript, and never send its text to the guest or add it to the prompt.
const names=new Map([
  ['solidcraft','SolidCraft'],['cadcraft','CADCraft'],['wordcraft','WordCraft'],
  ['deckcraft','DeckCraft'],['gridcraft','GridCraft'],['pdfcraft','PDFCraft'],
  ['photocraft','PhotoCraft'],['vectorcraft','VectorCraft'],['guitarcraft','GuitarCraft'],
]);
const groups=6, maxEntries=12, maxText=480, maxBytes=512*1024;
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);

function message(value){
  const raw=typeof value==='string'?value:object(value)&&typeof value.message==='string'?value.message:'';
  const limit=raw.length>maxText;
  const text=raw.slice(0,maxText).toWellFormed().replace(/[\p{Cc}\p{Cf}\s]+/gu,' ').trim();
  return text&&limit?text+'…':text;
}

function joules(value){
  if(value===0)return '0 J';
  if(value<1e-9)return value.toExponential(3)+' J';
  if(value<.01)return (value*1e6).toFixed(3)+' µJ';
  return value.toFixed(3)+' J';
}

// The account tool models one driven axis. Copper losses and electrical
// energy returned through the drive have different fields in the engine.
// Derive this sentence independently for the tool header and the display.
// Never promote a string from a file, a transcript or a model to a result.
export function motorEnergy(data,accepts){
  if(typeof accepts!=='boolean'||typeof data?.feasible!=='boolean'||
      !Array.isArray(data.axes)||data.axes.length!==1||!object(data.supply))return;
  const {energy,heat}=data.axes[0]??{};
  if(!object(energy)||!object(heat))return;
  const back=energy.returned_j,loss=energy.copper_loss_j;
  const {returned_j:received,rejected_j:rejected,shared_j:shared}=data.supply;
  if(![loss,back,received,rejected,shared].every(v=>Number.isFinite(v)&&v>=0)||
      loss!==heat.energy_j||shared!==0||received!==(accepts?back:0)||rejected!==(accepts?0:back))return;
  if(!back)return 'No electrical energy was returned. Winding heat was '+joules(loss)+'.';
  const flow=accepts?'The supply takes back '+joules(received)+'.':
    'The supply rejects '+joules(rejected)+'. The simulation leaves its destination unspecified.';
  return 'The returned electrical energy is separate from winding heat. '+flow+' Winding heat was '+joules(loss)+'.';
}

function report(name,data){
  if(!object(data))return;
  const warnings=Object.hasOwn(data,'warnings')?data.warnings:[];
  if(!Array.isArray(warnings))return;
  const items=warnings.slice(0,maxEntries).map(message).filter(Boolean);
  const group={name,items,more:Math.max(0,warnings.length-maxEntries)};
  if(name==='SolidCraft'&&typeof data.supply_accepts_regeneration==='boolean'&&Array.isArray(data.axes)&&
      object(data.supply)&&data.warning_count===warnings.length){
    group.supply=data.supply_accepts_regeneration?'Accepts returned energy':'Rejects returned energy';
    const energy=motorEnergy(data,data.supply_accepts_regeneration);
    if(energy&&(!warnings.length||items.length))group.energy=energy;
  }
  if(!items.length&&!group.energy)return;
  return group;
}

export function appWarnings(app,result){
  const name=names.get(app);
  if(!name||result?.isError!==false||result.error!=null)return;
  // A server can represent the same result in both fields.
  const structured=report(name,result.structuredContent);
  if(structured)return structured;
  if(!Array.isArray(result.content))return;
  let remaining=maxBytes;
  for(const part of result.content.slice(0,8)){
    if(part?.type!=='text'||typeof part.text!=='string'||part.text.length>remaining)continue;
    remaining-=part.text.length;
    try {
      const group=report(name,JSON.parse(part.text));
      if(group)return group;
    } catch { /* Descriptive text is not a warning list. */ }
  }
}

// Read only the tail of the selected, verified rollout. These are labelled
// as previous results, never as a check of the currently open document.
export function savedWarnings(bytes,end,thread){
  const found=[],seen=new Set(),decoder=new TextDecoder('utf-8',{fatal:true});
  if(!(bytes instanceof Uint8Array)||!Number.isSafeInteger(end)||end<=0||end>bytes.length||!thread)return found;
  const floor=Math.max(0,end-4*1024*1024);
  const tail=bytes.subarray(floor,end);
  let pos=tail.length-1;
  if(tail[pos]!==10)return found;
  for(let n=0;n<2048&&pos>0&&found.length<groups;n++){
    const start=tail.lastIndexOf(10,pos-1)+1,line=tail.subarray(start,pos);
    pos=start-1;
    if(!start&&floor||line.length>maxBytes)continue;
    try {
      const record=JSON.parse(decoder.decode(line)),p=record?.payload,item=p?.item;
      if(record?.type!=='event_msg'||p?.type!=='item_completed'||p.thread_id!==thread||p.error!=null||
          item?.type!=='McpToolCall'||item.status!=='completed'||item.error!=null||
          typeof item.id!=='string'||!item.id||item.id.length>256||seen.has(item.id))continue;
      seen.add(item.id);
      const group=appWarnings(item.server,item.result);
      if(group)found.push(group);
    } catch { /* An optional display must never interfere with resume. */ }
  }
  return found;
}

export function warningPanel(make,signal){
  const element=make('details','qcodex-warnings'),summary=make('summary','');
  const body=make('div','qcodex-warning-list');
  const dismiss=make('button','','Dismiss warnings');
  dismiss.type='button';
  summary.setAttribute('aria-live','polite');
  element.append(summary,body,dismiss);
  let recent=[];
  function draw(){
    element.hidden=recent.length===0;
    const count=recent.reduce((n,row)=>n+row.items.length+row.more,0);
    const motors=recent.filter(row=>row.energy).length;
    summary.textContent=[count?count+' recent app warning'+(count===1?'':'s'):'',
      motors?motors+' motor check'+(motors===1?'':'s'):''].filter(Boolean).join(' · ');
    dismiss.textContent=motors?'Dismiss results':'Dismiss warnings';
    body.replaceChildren(...recent.map(({name,items,more,saved,supply,energy})=>{
      const block=make('section',''),list=make('ul','');
      const source=make('strong','');
      const count=items.length+more;
      const trial=supply?' · '+supply+' · '+count+' warning'+(count===1?'':'s'):'';
      source.textContent=name+trial+(saved?' · Saved chat':'');
      block.append(source);
      if(energy)block.append(make('div','',energy));
      if(items.length)block.append(list);
      for(const text of items){
        const node=make('li','');
        node.dir='auto';
        node.textContent=text;
        list.append(node);
      }
      if(more)block.append(make('p','','See the tool result for '+more+' more.'));
      return block;
    }));
  }
  function clear(){
    recent=[];
    element.open=false;
    draw();
  }
  clear();
  dismiss.addEventListener('click',clear,{signal});
  signal.addEventListener('abort',clear,{once:true});
  return {
    element,clear,
    show(group){
      if(signal.aborted||!group)return;
      if(!recent.length)element.open=true;
      recent=[group,...recent].slice(0,groups);
      draw();
      element.scrollTop=0;
    },
    restore(rows){
      clear();
      if(signal.aborted)return;
      recent=rows.slice(0,groups).map(row=>({...row,saved:true}));
      draw();
    },
  };
}
