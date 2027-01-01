import {sameRevision} from './history.mjs';
const uuid = '[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}';
const pathname = new RegExp('^/\\d{4}/\\d{2}/\\d{2}/rollout-\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-(' + uuid + ')(?:_' + uuid + ')?\\.jsonl$');

// Names can contain spaces and punctuation. Keep them out of command arguments
// and accept one short JSON string (or null for a cleared name) through EOF.
async function readValue(stdin, signal, max = 2048) {
  const reader = stdin.getReader();
  const decoder = new TextDecoder('utf-8', {fatal:true});
  const cancel = () => { reader.cancel().catch(()=>{}); };
  signal.addEventListener('abort', cancel, {once:true});
  let size = 0, text = '';
  try {
    for (;;) {
      signal.throwIfAborted();
      const {value,done} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) throw new Error('Value too long');
      text += decoder.decode(value, {stream:true});
    }
    signal.throwIfAborted();
    text += decoder.decode();
    if (!text.endsWith('\n') || text.indexOf('\n') !== text.length - 1) throw new Error('Invalid name');
    const value = JSON.parse(text);
    if (max > 2048 && text !== JSON.stringify(value)+'\n') throw new Error('Invalid goal envelope');
    return value;
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}

// Use an existing, verified WebOS folder as the VM's working directory.
// Other locations keep the native directory picker. No path enters Bash code.
export async function resumeDirectory({cwd},device) {
  const base='/workspace';
  if (!cwd.startsWith(base+'/') || cwd.slice(base.length+1).split('/').some(p=>!p||p.startsWith('.'))) return base;
  try {
    if ((await device.getattr(cwd.slice(base.length))).type==='dir') return cwd;
  } catch { /* A deleted or unavailable folder leaves the decision to the CLI. */ }
  return base;
}

// xterm answers terminal queries on its own. Only a real submission in this
// terminal can authorize a restored conversation to start model traffic.
export function resumeInput(textarea, signal, terminal, onSubmit) {
  let submitted=false;
  function mark(){
    if(onSubmit?.()!==false)submitted=true;
  }
  function submit(event) {
    if (!event.isTrusted || event.isComposing || event.repeat || textarea.readOnly ||
        textarea.ownerDocument.activeElement!==textarea) return;
    if (event.type==='keydown' ? event.key==='Enter' || (event.ctrlKey && ['j','m'].includes(event.key))
        : ['insertLineBreak','insertParagraph'].includes(event.inputType)) mark();
  }
  for (const name of ['keydown','beforeinput','input'])
    textarea.addEventListener(name,submit,{signal,capture:true});
  const enter=Array.from(terminal?.querySelectorAll('.terminal-touchkeys button')||[])
    .find(button=>button.textContent==='Enter');
  enter?.addEventListener('click',event=>{
    if (event.isTrusted && !enter.disabled && !textarea.readOnly) mark();
  },{signal,capture:true});
  return ()=>submitted;
}

// A first launch on another device may need to rebuild the native client's
// local index. Keep unselected account conversations outside its directory.
export function resumeCommand({history,valid,initial,selected,profile}) {
  function index() {
    const ids = new Map();
    for (const entry of history.list()) {
      // A thread can have multiple saved rollout paths. On the first
      // native selection expose exactly the verified row, even if older.
      if (initial && !sameRevision(entry,initial)) continue;
      const id = pathname.exec(entry.path)?.[1];
      if (!id || typeof entry.cwd !== 'string' || typeof entry.title !== 'string' ||
          !Number.isFinite(Date.parse(entry.updated))) throw new Error('Invalid conversation metadata');
      if (!ids.has(id) || Date.parse(ids.get(id).updated) < Date.parse(entry.updated))
        ids.set(id, {...entry,id});
    }
    return [...ids.values()].sort((a,b) => Date.parse(b.updated) - Date.parse(a.updated) || a.id.localeCompare(b.id));
  }
  return async ({args,stdin,stdout,signal}) => {
    const ok = () => !signal.aborted && valid();
    if (!ok()) return 1;
    const sink = stdout.getWriter();
    try {
      let data;
      if (args.length === 2 && args[0] === 'goal-open') {
        if (initial) return 1;
        data = await history.goalOpen(args[1],ok);
      } else if (args.length === 2 && args[0] === 'goal-write') {
        if (initial) return 1;
        data = await history.goalWrite(args[1],await readValue(stdin,signal,65536),ok);
      } else if (args.length === 2 && args[0] === 'name') {
        if (initial) return 1;
        const name = await readValue(stdin,signal);
        await history.setName(args[1], name, ok);
        data = {saved:args[1]};
      } else {
        await history.flush();
        if (!ok()) return 1;
        const rows = index();
        if (args.length === 1 && args[0] === 'list') {
          data = rows.map(({id,title,cwd,updated}) => ({id,title,cwd,updated}));
        } else if (args.length === 2 && args[0] === 'select') {
          const item = rows.find(row=>row.id===args[1]);
          if (!item) return 1;
          const chosen = await history.resume(item.path,ok,initial);
          if (!ok() || (initial && !sameRevision(chosen,initial))) return 1;
          if (initial) selected?.();
          initial=undefined;
          data = {selected:item.id, name:chosen.name};
          if (profile && chosen.model!==undefined) data.profile=profile(chosen.model);
        } else return 1;
      }
      const bytes = new TextEncoder().encode(JSON.stringify(data)+'\n');
      for (let pos=0;pos<bytes.length;pos+=8192) {
        if (!ok()) return 1;
        await sink.write(bytes.subarray(pos,pos+8192));
      }
      return ok() ? 0 : 1;
    } catch { return 1; }
    finally { sink.releaseLock(); }
  };
}


// Saved questions are display hints. The picker still sends only the
// selected thread and name to Linux. Never recreate a previous tool offer.
export function resumeReminder(history, signal, refresh, showWarnings) {
  let generation=0, hint=null;
  function repaint() {
    // A closed renderer must not turn a successful native selection into a failure.
    try { refresh(); } catch { hint=null; }
  }
  function clear() {
    generation++;
    if (!hint) return;
    hint=null;
    repaint();
  }
  signal.addEventListener('abort',clear,{once:true});
  function current() {
    if (signal.aborted) return null;
    try {
      const value=history.pendingQuestion();
      if (value && Object.isFrozen(value) && Object.keys(value).length===1 &&
          Object.hasOwn(value,'kind') && ['weather-place-v1','document-location-v1'].includes(value.kind))
        return value;
    } catch { /* History may already be closed. */ }
    return null;
  }
  function text() {
    if (!hint || current()!==hint) return '';
    return hint.kind==='weather-place-v1'
      ? 'Weather was waiting for a place. Type the city and region to check again.'
      : 'Files was waiting for a choice. Type the full /workspace/ path to check again.';
  }
  async function select(picker, request) {
    if (request.args?.[0]!=='select') return picker(request);
    clear();
    const epoch=generation;
    const code=await picker(request);
    if (code===0 && !request.signal.aborted && generation===epoch) {
      try { showWarnings?.(history.recentWarnings()); } catch { /* Optional display only. */ }
      hint=current();
      if (hint) repaint();
    }
    return code;
  }
  return {select,text,clear};
}
