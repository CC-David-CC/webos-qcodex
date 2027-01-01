import {savedWarnings} from './tool-warnings.mjs';

// The account index stays in the host. Only one selected rollout and files
// created in this guest are present on its private sessions mount.
const maxBytes = 64 * 1024 * 1024;
const maxFiles = 4096;
const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const version = new RegExp('^' + uuid + '$');
function validName(name) {
  return name === null || (typeof name === 'string' && name.length && name.trim() === name &&
    Array.from(name).length <= 120 && !/[\p{C}\p{Zl}\p{Zp}]/u.test(name));
}
function nameState(reply) {
  return typeof reply?.nameVersion === 'string' && version.test(reply.nameVersion) && validName(reply.name);
}
function isVersion(value) { return typeof value === 'string' && version.test(value); }
function goalRevision(row) {
  if (!Object.hasOwn(row, 'goalVersion')) return {};
  if (!isVersion(row.goalVersion)) throw fail('EINVAL');
  return {goalVersion:row.goalVersion};
}
const counters = ['tokensUsed', 'timeUsedSeconds', 'createdAtMs', 'updatedAtMs'];
function counter(value) {
  return typeof value === 'string' && /^(0|[1-9][0-9]{0,18})$/.test(value) &&
    (value.length < 19 || value <= '9223372036854775807');
}
function goalValue(thread, value) {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 9 ||
      value.threadId !== thread || !isVersion(value.goalId) ||
      !['active','paused','blocked','usage_limited','budget_limited','complete'].includes(value.status) ||
      typeof value.objective !== 'string' || !value.objective.trim() || /[\0\p{Cs}]/u.test(value.objective) ||
      Array.from(value.objective).length > 4000 || !counters.every(k => counter(value[k])) ||
      (value.tokenBudget !== null && (!counter(value.tokenBudget) || value.tokenBudget === '0'))) throw fail('EINVAL');
  const {threadId,goalId,objective,status,tokenBudget,tokensUsed,timeUsedSeconds,createdAtMs,updatedAtMs} = value;
  return Object.freeze({threadId,goalId,objective,status,tokenBudget,tokensUsed,timeUsedSeconds,createdAtMs,updatedAtMs});
}
function goalBoundary({type,payload}) {
  if (type === 'event_msg') return ['thread_goal_updated','thread_goal_cleared'].includes(payload.type);
  const kinds = payload.internal_chat_message_metadata_passthrough?.content_item_kinds;
  return type === 'response_item' && payload.type === 'message' && payload.role === 'user' &&
    Array.isArray(kinds) && kinds.includes('user.goal');
}
const filename = new RegExp('^/([0-9]{4})/([0-9]{2})/([0-9]{2})/rollout-' +
  '\\1-\\2-\\3T([01][0-9]|2[0-3])-([0-5][0-9])-([0-5][0-9])-(' + uuid + ')(?:_(' + uuid + '))?[.]jsonl$');
const digestPattern = /^[0-9a-f]{64}$/;
const decoder = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true});

function fail(code, message = code) {
  return Object.assign(new Error(message), {code});
}
function directory(path) {
  if (typeof path !== 'string' || !/^\/[0-9]{4}(?:\/[0-9]{2}){0,2}$/.test(path)) return false;
  const [year, month = '01', day = '01'] = path.slice(1).split('/');
  const date = year + '-' + month + '-' + day;
  const time = Date.parse(date + 'T00:00:00Z');
  return year !== '0000' && Number.isFinite(time) && new Date(time).toISOString().startsWith(date);
}
function identity(path) {
  const m = typeof path === 'string' && filename.exec(path);
  if (!m || m[7] === m[8] || !directory(path.slice(0, 11))) throw fail('EACCES');
  return m[7];
}
// Bind the displayed row to the same immutable rollout and name revision.
// Do not retain a mutable listing object or a title as a launch argument.
export function savedChoice(entry) {
  if (!nameState(entry) || !Number.isSafeInteger(entry.bytes) || entry.bytes < 1 || entry.bytes > maxBytes ||
      typeof entry.sha256 !== 'string' || !digestPattern.test(entry.sha256)) throw fail('EINVAL');
  const {path,bytes,sha256,nameVersion,cwd,name,title,updated} = entry;
  if (typeof cwd!=='string' || !cwd || cwd.length>4096 || /[\p{C}\p{Zl}\p{Zp}]/u.test(cwd)) throw fail('EINVAL');
  if (typeof title!=='string' || !title || (name!==null && title!==name) ||
      typeof updated!=='string' || !Number.isFinite(Date.parse(updated))) throw fail('EINVAL');
  return Object.freeze({id:identity(path),path,bytes,sha256,nameVersion,cwd,name,title,updated,...goalRevision(entry)});
}

export function sameRevision(entry, choice) {
  return entry?.path===choice.path && entry.bytes===choice.bytes && entry.sha256===choice.sha256 &&
    entry.goalVersion===choice.goalVersion &&
    entry.nameVersion===choice.nameVersion && entry.cwd===choice.cwd && entry.name===choice.name &&
    entry.title===choice.title && entry.updated===choice.updated && identity(entry.path)===choice.id;
}

function parent(path) {
  return path.slice(0, path.lastIndexOf('/')) || '/';
}
function encode(bytes) {
  if (bytes.toBase64) return bytes.toBase64();
  const parts = [];
  for (let pos = 0; pos < bytes.length; pos += 24576) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(pos, pos + 24576))));
  }
  return parts.join('');
}
function decode(data, length) {
  if (typeof data !== 'string' || data.length !== 4 * Math.ceil(length / 3)) throw fail('EIO');
  const bytes = Uint8Array.fromBase64
    ? Uint8Array.fromBase64(data, {lastChunkHandling:'strict'})
    : Uint8Array.from(atob(data), ch => ch.charCodeAt(0));
  if (bytes.length !== length) throw fail('EIO');
  return bytes;
}
async function digest(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), octet => octet.toString(16).padStart(2, '0')).join('');
}

function label(text) {
  if (typeof text !== 'string') return '';
  const visible = text.slice(0, 1024).replace(/[\p{C}\s]+/gu, ' ').trim();
  return Array.from(visible).slice(0, 120).join('').trim();
}
function question(payload) {
  if (payload.type === 'user_message') return label(payload.message);
  if (payload.type === 'item_completed' && payload.item?.type === 'UserMessage' &&
      Array.isArray(payload.item.content)) {
    for (const part of payload.item.content) {
      if (part?.type === 'text' && label(part.text)) return label(part.text);
    }
  }
  return '';
}

// Observe the selected saved bytes during normal validation. Only a typed
// result from the latest completed goal turn can leave a hint. Compare opaque
// bodies for pairing only. Never interpret text as a question or a choice.
function savedQuestion(thread) {
  let objective, turn;

  function observe({type, payload:p}) {
    const event = type === 'event_msg' && p.type;
    if (event === 'thread_goal_updated') {
      const goal = p.goal;
      objective = p.threadId === thread && goal?.threadId === thread && goal.status === 'active' &&
        typeof goal.objective === 'string' && goal.objective;
      turn = null;
      return;
    }
    if (!objective) return;
    if (event === 'task_started') {
      const id = p.turn_id, a = p.turn_attribution;
      if ((p.thread_id == null || p.thread_id === thread) &&
          (!turn || (turn.next === 'done' && turn.id !== id)) && typeof id === 'string' &&
          version.test(id) && p.root_turn_id === id && a?.turn_trigger === 'goal' &&
          a.turn_id === id && a.root_turn_id === id && a.parent_turn_id == null &&
          a.initiating_agent_path == null) {
        turn = {id, next:'objective'};
        return;
      }
    } else if (turn && advance(type, p, event)) return;
    // Unknown data, a new message, pause, rollback, abort or another
    // incomplete task makes the prior wait unusable.
    turn = objective = null;
  }

  // The CLI writes context as messages, sometimes with role user. Accept
  // only the harness records observed during goal startup, never user text.
  function context(p, meta, next) {
    const kinds = meta.content_item_kinds, info = meta.content_item_metadata;
    if (!Array.isArray(kinds) || !Array.isArray(info) || !Array.isArray(p.content) ||
        kinds.length !== info.length || kinds.length !== p.content.length || kinds.length > 3 ||
        !p.content.every(part => part?.type === 'input_text' && typeof part.text === 'string')) return false;
    if (next === 'objective' && p.role === 'developer') {
      // Native QCodex may include the host developer entry on the first turn.
      const offset = kinds.length === 3 ? 1 : 0;
      if (offset && (kinds[0] !== 'generic.developer_instructions' ||
          info[0]?.provenance?.type !== 'developer_instructions')) return false;
      return kinds.length === offset + 2 && kinds[offset] === 'host_skills.instructions' &&
        kinds[offset+1] === 'permissions.instructions' && info[offset]?.provenance?.type === 'skills' &&
        info[offset+1]?.provenance?.type === 'harness';
    }
    return p.role === 'user' && kinds.length === 1 && info[0]?.provenance?.type === 'harness' &&
      ((next === 'objective' && kinds[0] === 'environments.environment_context') ||
       (next === 'call' && kinds[0] === 'goal.internal_context'));
  }

  function advance(type, p, event) {
    const {id, next} = turn;
    if ((p.thread_id != null && p.thread_id !== thread) || (p.turn_id != null && p.turn_id !== id) ||
        (p.root_turn_id != null && p.root_turn_id !== id)) return false;
    if (event === 'token_count' || (type === 'token_usage_record' && p.turn_id === id)) return true;
    if (next === 'objective' && (event === 'thread_settings_applied' ||
        (type === 'turn_context' && p.turn_id === id))) return true;
    if ((next === 'objective' || next === 'call') && type === 'world_state') return true;
    const meta = p.internal_chat_message_metadata_passthrough;
    if (type === 'response_item' && meta?.turn_id === id) {
      if (p.status != null && p.status !== 'completed') return false;
      if (next === 'objective' && p.type === 'function_call_output' && p.namespace === 'agent' &&
          p.name === 'goal_objective' && p.call_id == null && p.output === objective) {
        turn.next = 'call';
      } else if (p.type === 'message' && (next === 'objective' || next === 'call')) {
        return context(p, meta, next);
      } else if (next === 'call' && p.type === 'function_call' && p.status === 'completed' &&
          typeof p.call_id === 'string' && p.call_id) {
        if (p.namespace === 'mcp__weather' && p.name === 'forecast') turn.kind = 'weather-place-v1';
        else if ((p.namespace === 'mcp__files' || p.namespace === 'mcp__wordcraft') && p.name === 'open_document') turn.kind = 'document-location-v1';
        else if (p.namespace === 'mcp__photocraft' && p.name === 'doc_open') turn.kind = 'document-location-v1';
        else if (p.namespace === 'mcp__guitarcraft' && p.name === 'open_score') turn.kind = 'document-location-v1';
        else if (p.namespace === 'mcp__solidcraft' && p.name === 'open') turn.kind = 'document-location-v1';
        else if (p.namespace === 'mcp__pdfcraft' && p.name === 'doc_open') turn.kind = 'document-location-v1';
        else if (p.namespace === 'mcp__deckcraft' && p.name === 'open_presentation') turn.kind = 'document-location-v1';
        else if (p.namespace === 'mcp__gridcraft' && p.name === 'open_workbook') turn.kind = 'document-location-v1';
        else return false;
        turn.call = p.call_id;
        turn.server = p.namespace.slice(5);
        turn.tool = p.name;
        turn.next = 'result';
      } else if (next === 'output' && p.type === 'function_call_output' && p.call_id === turn.call &&
          Array.isArray(p.output) && p.output.length <= 2 &&
          p.output.every(part => part?.type === 'input_text' && typeof part.text === 'string') &&
          p.output.at(-1)?.text === turn.output) {
        turn.output = null;
        turn.next = 'answer';
      } else if (next === 'message' && p.type === 'message' && p.role === 'assistant' &&
          p.status === 'completed' && p.id === turn.answer && Array.isArray(p.content) &&
          p.content.length === 1 && p.content[0]?.type === 'output_text' &&
          p.content[0].text === turn.text) {
        turn.next = 'completion';
      } else return false;
      return true;
    }
    if (event === 'item_completed' && p.turn_id === id && p.thread_id === thread && p.error == null) {
      const item = p.item, result = item?.result;
      if (next === 'result' && item?.type === 'McpToolCall' && item.id === turn.call &&
          item.server === turn.server && item.tool === turn.tool && item.status === 'completed' &&
          item.error == null && result?.isError === false && result.error == null &&
          result._meta?.['ksu.codes/awaitUserInput'] === turn.kind && Object.keys(result._meta).length === 1 &&
          Array.isArray(result.content) && result.content.length === 1 &&
          result.content[0]?.type === 'text' && typeof result.content[0].text === 'string' && result.content[0].text) {
        turn.output = result.content[0].text;
        turn.next = 'output';
      } else if (next === 'answer' && item?.type === 'AgentMessage' && item.error == null &&
          (item.status == null || item.status === 'completed') && typeof item.id === 'string' &&
          item.id && Array.isArray(item.content) && item.content.length === 1 && item.content[0]?.type === 'Text' &&
          typeof item.content[0].text === 'string' && item.content[0].text) {
        turn.answer = item.id;
        turn.text = item.content[0].text;
        turn.next = 'message';
      } else return false;
      return true;
    }
    if (next === 'completion' && event === 'task_complete' && p.turn_id === id &&
        p.root_turn_id === id && (p.status == null || p.status === 'completed') &&
        p.error == null && p.last_agent_message === turn.text) {
      turn.next = 'done';
      return true;
    }
    return false;
  }

  // A live question also has to match the exact call and result this host
  // delivered. The saved hint can never supply these or grant a selection.
  function confirms(rows,receipt) {
    turn={id:receipt.turn,next:'call'};
    for(const {type,payload:p} of rows){
      if(!advance(type,p,type==='event_msg'&&p.type))return false;
      if(turn.next==='output'&&turn.output!==receipt.text)return false;
    }
    return turn.next==='done'&&turn.call===receipt.call&&turn.kind===receipt.kind&&
      'mcp__'+turn.server+'__'+turn.tool===receipt.tool;
  }

  return {observe, confirms, starting:id=>turn?.id===id&&turn.next==='call', result:() => turn?.next === 'done' ? Object.freeze({kind:turn.kind}) : null};
}

// Look back at most one bounded turn, only for a numbered reply. Require
// the last completed question, never an older matching tool elsewhere.
function priorOffer(bytes,end,thread,receipt) {
  const turn=receipt.turn;
  if(receipt.thread!==thread||!version.test(turn)||!end)return false;
  const tail=[],floor=Math.max(0,end-1024*1024);
  let call=false,context=false;
  for(let pos=end;pos>floor;){
    const lf=bytes.subarray(floor,pos-1).lastIndexOf(10);
    if(lf<0&&floor)return false;
    const at=floor+lf+1;
    const row=JSON.parse(decoder.decode(bytes.subarray(at,pos-1)));
    pos=at;
    const {type,payload:p}=row;
    if(!call) {
      tail.push(row);
      if(type==='response_item'&&p.type==='function_call')call=true;
      continue;
    }
    if(p.turn_id!=null&&p.turn_id!==turn||p.thread_id!=null&&p.thread_id!==thread)return false;
    if(type==='event_msg'&&p.type==='task_started'){
      const a=p.turn_attribution;
      return context&&p.turn_id===turn&&p.root_turn_id===turn&&a?.turn_id===turn&&
        a.root_turn_id===turn&&['goal','user'].includes(a.turn_trigger)&&
        a.parent_turn_id==null&&a.initiating_agent_path==null&&
        savedQuestion(thread).confirms(tail.reverse(),receipt);
    }
    if(type==='turn_context'){
      if(context||p.turn_id!==turn)return false;
      context=true;
    }else if(type==='response_item'){
      if(p.internal_chat_message_metadata_passthrough?.turn_id!==turn||
         !(p.type==='message'&&p.role!=='assistant'||
           p.type==='function_call_output'&&p.name==='goal_objective'&&p.namespace==='agent'&&p.call_id==null))return false;
    }else if(!(type==='world_state'||type==='token_usage_record'||type==='event_msg'&&
        (p.type==='item_completed'&&p.item?.type==='UserMessage'||p.type==='thread_settings_applied'||p.type==='token_count')))return false;
  }
  return false;
}

// Only the native model and effort are candidates for reuse. Never replay
// commands, permissions, a provider, or a whole settings object from a chat.
// Undefined means an old chat without a selection. Null requires an override.
function savedModel(model, effort) {
  if (typeof model !== 'string' || !model || model.length>96 ||
      (effort!=null && (typeof effort!=='string' || effort.length>32))) return null;
  return Object.freeze({model, effort:effort ?? null});
}
function readPreference(record, thread, pref) {
  const p=record.payload;
  if (record.type==='event_msg' && p.type==='thread_settings_applied') {
    const s=p.thread_settings;
    pref.explicit=(p.thread_id==null || p.thread_id===thread) && s?.model_provider_id==='ncodex_webos'
      ? savedModel(s.model,s.reasoning_effort) : null;
  } else if (record.type==='turn_context' && Object.hasOwn(p,'model')) {
    pref.turn=savedModel(p.model,p.effort);
  }
}
function preference(r) {
  if (!r.pref) return undefined;
  const value=r.pref.explicit===undefined ? r.pref.turn : r.pref.explicit;
  if (value===undefined) return undefined;
  return r.webosProvider ? value : null;
}

// Validate completed lines without changing even the whitespace or decoding a
// partly written UTF-8 sequence. Native writes can span several 9p requests.
function validate(bytes, from, end, thread, observer) {
  let meta, title, goal;
  const pref={};
  let boundary = 0, instruction = false;
  try {
    for (let pos = from; pos < end;) {
      const lf = bytes.indexOf(10, pos);
      if (lf < 0 || lf >= end) throw fail('EINVAL');
      const record = JSON.parse(decoder.decode(bytes.subarray(pos, lf)));
      if (typeof record?.timestamp !== 'string' || !record.timestamp.trim() ||
          typeof record.type !== 'string' || !record.payload || typeof record.payload !== 'object' ||
          Array.isArray(record.payload) || (record.type === 'session_meta') !== (pos === 0)) throw fail('EINVAL');
      if (pos === 0) {
        if (record.payload.id !== thread) throw fail('EINVAL');
        meta = record.payload;
      } else if (record.type === 'event_msg' && !title) {
        title = question(record.payload);
        if (!goal && record.payload.type === 'thread_goal_updated') goal = label(record.payload.goal?.objective);
      }
      readPreference(record,thread,pref);
      if (goalBoundary(record)) {
        boundary = lf + 1;
        instruction = record.type === 'response_item';
      }
      if (observer) {
        // A hint is optional. Unsupported data must never block a valid read.
        try { observer.observe(record); } catch { observer = null; }
      }
      pos = lf + 1;
    }
  } catch {
    throw fail('EINVAL', 'The conversation data is incomplete or invalid.');
  }
  if (meta?.history_base != null) throw fail('ENOTSUP');
  return {meta, title, goal, boundary, instruction, pref, pending:observer?.result() ?? null};
}

const apiCodes = {400:'EINVAL',401:'EACCES',403:'EACCES',404:'ESTALE',409:'ESTALE',412:'ESTALE',
  413:'EFBIG',422:'EINVAL',429:'EAGAIN',507:'ENOSPC'};
const messages = {
  ESTALE:'This conversation changed elsewhere. Reopen it before continuing.',
  ENOSPC:'Conversation history is full. New messages could not be saved.',
  EFBIG:'This conversation reached the 64 MiB limit. Start a new conversation.',
  EACCES:'Sign in again to access this conversation.',
  EINVAL:'The conversation data is incomplete or invalid.',
  ENOTSUP:'This conversation depends on another session and cannot be saved or opened on its own.',
};
const denied = () => { throw fail('EROFS'); };

export function createHistory({files, valid, run, signal, status = () => {}}) {
  const records = new Map();
  const dirs = new Set(['/']);
  const dirty = new Set();
  const writes = new Map();
  let selected, resumed, loaded = false, closed = false, closing, generation = 0;

  function active() {
    return !closed && !signal?.aborted && valid();
  }
  function check() {
    if (!active()) throw fail('ESTALE');
  }
  function mounted() {
    check();
    if (closing || !loaded) throw fail('ESTALE');
  }
  function notify(message, state) {
    if (active()) status(message, state);
  }
  function report(error) {
    notify(messages[error.code] || 'Could not sync conversation history. Check the connection.', 'error');
  }
  async function request(action, fields, guard = check, attempted = null) {
    for (let attempt = 0; ; attempt++) {
      guard();
      let reply;
      try {
        reply = await files.request('history-' + action, {resource:'qcodex', run, ...fields});
      } catch (error) {
        guard();
        const code = apiCodes[error?.status] || error?.code || 'EIO';
        if (error?.name === 'AbortError') throw fail('ESTALE');
        if (action === 'save' && attempted && attempt > 0 && code === 'ESTALE') {
          // A previous upload may have committed before its reply was lost.
          // Reconcile using the index without fetching an unrelated chat.
          const {entries} = await request('list', {}, guard);
          guard();
          const saved = Array.isArray(entries) && entries.find(row => row.path === fields.path &&
              row.bytes === attempted.bytes && row.sha256 === attempted.sha256 &&
              (!fields.nameVersion || row.nameVersion === fields.nameVersion) &&
              (row.goalVersion ?? null) === (fields.goalVersion ?? null));
          if (saved) return saved;
        }
        const retry = error?.status === 408 || code === 'EAGAIN' ||
          (error?.status ? error.status >= 500 && error.status !== 507 : code === 'EIO');
        if (!retry || attempt >= 2) throw fail(code);
        await new Promise(resolve => setTimeout(resolve, 150 * (attempt + 1)));
        continue;
      }
      guard();
      return reply;
    }
  }

  function makeRecord(path, entry) {
    const size = entry?.bytes ?? 0;
    const updated = entry?.updated ?? new Date().toISOString();
    const time = typeof updated === 'number' ? updated : Date.parse(updated);
    return {path, thread:identity(path), own:!entry, title:entry?.name ? '' : entry?.title ?? '',
      name:entry?.name ?? null, nameVersion:entry?.nameVersion ?? null, cwd:entry?.cwd ?? '',
      ...goalRevision(entry || {}), boundary:0, covered:0, snapshot:null,
      updated, mtimeMs:Number.isFinite(time) ? time : Date.now(), hash:entry?.sha256 ?? null,
      saved:size, complete:size, size, data:entry ? null : new Uint8Array(0)};
  }
  const ready = (async () => {
    const {entries} = await request('list', {});
    check();
    if (!Array.isArray(entries)) throw fail('EIO');
    if (entries.length > maxFiles) throw fail('ENOSPC');
    for (const entry of entries) {
      if (!nameState(entry) || records.has(entry.path) || !Number.isSafeInteger(entry.bytes) || entry.bytes < 1 ||
          typeof entry.sha256 !== 'string' || !digestPattern.test(entry.sha256) ||
          (entry.title != null && typeof entry.title !== 'string') ||
          (entry.cwd != null && typeof entry.cwd !== 'string') ||
          (entry.updated != null && !['string','number'].includes(typeof entry.updated))) throw fail('EIO');
      if (entry.bytes > maxBytes) throw fail('EFBIG');
      const record = makeRecord(entry.path, entry);
      records.set(record.path, record);
    }
    loaded = true;
  })().catch(error => { report(error); throw error; });

  function metadata(r) {
    return {path:r.path, bytes:r.saved, sha256:r.hash, title:r.name || r.title || r.goal || 'Qcodex session',
      name:r.name, nameVersion:r.nameVersion, cwd:r.cwd, updated:r.updated, ...goalRevision(r)};
  }
  function list() {
    mounted();
    return Array.from(records.values()).filter(r => r.hash).map(metadata);
  }
  function select(path) {
    mounted();
    const r = path == null ? undefined : records.get(path);
    if (path != null && !r?.hash) throw fail('ENOENT');
    if (selected !== r) {
      if (selected && !selected.own) {
        if (dirty.has(selected) || Array.from(writes.values()).includes(selected)) {
          throw fail('EBUSY', 'Finish saving before changing conversations.');
        }
        selected.data = selected.loading = null;
        selected.snapshot = selected.launch = null;
        selected.pref = undefined;
      }
      ++generation;
      resumed = undefined;
      selected = r;
    }
    return r && metadata(r);
  }
  function visible(path) {
    const r = records.get(path);
    return r && (r.own || r === selected) ? r : undefined;
  }
  function folder(path) {
    return dirs.has(path) || !!(selected && directory(path) && selected.path.startsWith(path + '/'));
  }

  async function hydrate(r, guard) {
    if (r.data) return;
    if (!r.loading) {
      const loading = (async () => {
        const result = await request('read', {path:r.path, expected:r.hash,
          ...(r.goalVersion ? {nameVersion:r.nameVersion,goalVersion:r.goalVersion} : {})}, guard);
        guard();
        if (result?.sha256 !== r.hash || result.nameVersion !== r.nameVersion ||
            result.goalVersion !== r.goalVersion) throw fail('ESTALE');
        const interrupted = result.goalPending === true;
        if (Object.hasOwn(result,'goal') !== (!!r.goalVersion && !interrupted) ||
            (Object.hasOwn(result,'goalPending') && (!interrupted || !r.goalVersion))) throw fail('EIO');
        const snapshot = r.goalVersion && !interrupted ? goalValue(r.thread,result.goal) : null;
        const data = decode(result.data, r.saved);
        const hash = await digest(data);
        guard();
        if (hash !== r.hash) throw fail('EIO');
        const {meta, pending, boundary, pref} = validate(data, 0, data.length, r.thread, savedQuestion(r.thread));
        r.webosProvider=meta.model_provider==='ncodex_webos';
        r.pref=pref;
        r.recordedCwd = meta?.cwd;
        r.snapshot = snapshot;
        r.interrupted = interrupted;
        r.boundary = boundary;
        r.covered = data.length;
        r.question = r.goalVersion && snapshot?.status !== 'active' ? null : pending;
        r.data = data;
      })();
      r.loading = loading;
      try { await loading; }
      catch (error) {
        guard();
        report(error);
        throw fail(error.code || 'EIO');
      } finally {
        if (r.loading === loading) r.loading = null;
      }
    } else await r.loading;
    guard();
  }

  // Read the chosen revision once and keep it outside the guest mount
  // until the native launch has confirmed it still exists after boot.
  async function prepare(choice, permitted) {
    await ready;
    const r=records.get(choice.path);
    const guard=()=>{
      mounted();
      if (!permitted() || selected || !r || !sameRevision(metadata(r),choice)) throw fail('ESTALE');
    };
    guard();
    await hydrate(r,guard);
    guard();
    if (r.recordedCwd!==choice.cwd) throw fail('ESTALE');
    return preference(r);
  }

  async function confirm(choice, permitted) {
    const r=records.get(choice.path);
    const guard=()=>{
      mounted();
      if (!permitted() || selected || !r?.data || !sameRevision(metadata(r),choice)) throw fail('ESTALE');
    };
    try {
      const {entries}=await request('list',{},guard);
      guard();
      const matches=Array.isArray(entries) && entries.filter(item=>item?.path===choice.path);
      if (matches.length!==1 || !sameRevision(matches[0],choice)) throw fail('ESTALE');
    } catch (error) {
      if (r && !selected) r.data=r.snapshot=null;
      report(error);
      throw error;
    }
  }

  // Only a completed read authorizes the selected rollout for an index update.
  // The selection's generation must survive the account request and SHA check.
  async function resume(path, permitted = () => true, initial) {
    if (!path || !permitted()) throw fail('EACCES');
    if (initial) {
      if (initial.path!==path) throw fail('ESTALE');
      await confirm(initial,permitted);
      if (!permitted()) throw fail('ESTALE');
    }
    select(path);
    const r = selected, epoch = generation;
    const guard = () => {
      mounted();
      if (selected !== r || epoch !== generation || !permitted()) throw fail('ESTALE');
    };
    try {
      await hydrate(r, guard);
      guard();
      resumed = r;
      const model=preference(r);
      return {...metadata(r), ...(model===undefined ? {} : {model})};
    } catch (error) {
      if (epoch === generation && selected === r && active() && !closing && !dirty.has(r)) select(null);
      throw error;
    }
  }
  // This identifies a reopened transcript only. No history text or
  // former selection, target or permission crosses into a request.
  function restored() {
    return !!selected && resumed===selected;
  }
  function recentWarnings() {
    if (!restored() || closing || !active() || selected.blocked || !selected.webosProvider) return [];
    return savedWarnings(selected.data, selected.complete, selected.thread);
  }
  function pendingQuestion() {
    return selected && resumed === selected && !closing && active() && !selected.blocked
      ? selected.question ?? null : null;
  }

  // A ticket identifies this launch in this VM. Only the host retains the
  // account path and server revisions. Never bind an ambiguous sibling.
  function goalRecord(thread, permitted) {
    mounted();
    if (!permitted() || !isVersion(thread)) throw fail('EACCES');
    const matches = Array.from(records.values()).filter(r => r.thread === thread && visible(r.path));
    const [r] = matches;
    if (matches.length !== 1 || (!r.own && r !== resumed) || !r.data || !r.complete) throw fail('EACCES');
    if (r.blocked) throw r.blocked;
    return r;
  }
  async function goalOpen(thread, permitted = () => true) {
    const r = goalRecord(thread,permitted), epoch = generation;
    await sync(r);
    const guard = () => {
      if (epoch !== generation || r !== goalRecord(thread,permitted) || !r.hash || !r.nameVersion) throw fail('ESTALE');
    };
    guard();
    // Also recheck a cached same-VM "resume --last", including a clear
    // that changed neither name nor bytes. Do not refresh stale snapshots.
    if (r === resumed) {
      const {entries} = await request('list',{},guard);
      const rows = Array.isArray(entries) && entries.filter(row => row.path === r.path);
      if (rows.length !== 1 || rows[0].sha256 !== r.hash || rows[0].nameVersion !== r.nameVersion ||
          rows[0].goalVersion !== r.goalVersion) throw fail('ESTALE');
    }
    guard();
    const ticket = crypto.randomUUID();
    // Active at disconnect is useful history, never permission to resume.
    const goal = r.snapshot?.status === 'active' ? Object.freeze({...r.snapshot,status:'paused'}) : r.snapshot;
    r.launch = {epoch,ticket,observed:JSON.stringify(goal)};
    const unavailable = r.interrupted ? 'interrupted' : !r.goalVersion && r === resumed && r.boundary ? 'legacy' : null;
    return {ticket,goal,unavailable};
  }
  async function goalWrite(thread, change, permitted = () => true) {
    const r = goalRecord(thread,permitted), launch = r.launch;
    if (!launch || launch.epoch !== generation || !change ||
        Object.keys(change).length !== 2 || !isVersion(change.ticket)) throw fail('EACCES');
    const goal = goalValue(thread,change.goal), observed = JSON.stringify(goal);
    if (change.ticket !== launch.ticket) {
      if (change.ticket === launch.previous && observed === launch.observed) return {ticket:launch.ticket};
      throw fail('ESTALE');
    }
    if (r.goalWork) {
      // A lost response may outlast all immediate retries. Reuse the
      // original mutation and prefix, never adopt another tab's revision.
      const work = r.goalWork;
      if (r.saving || work.launch !== launch || work.observed !== observed) throw fail('EBUSY');
      work.permitted = permitted;
      await sync(r);
      if (!permitted() || launch !== r.launch || launch.epoch !== generation) throw fail('ESTALE');
      return {ticket:launch.ticket};
    }
    if (observed === launch.observed && r.boundary <= r.covered) return {ticket:launch.ticket};
    // The CLI records user.goal BEFORE deleting its SQLite row. A
    // background read can still see that row. An unchanged goal, even
    // with new usage, must not certify the possibly interrupted clear.
    if (r.instruction && r.boundary > r.covered && goal) {
      const prior = JSON.parse(launch.observed);
      if (prior && ['goalId','objective','status','tokenBudget'].every(k => prior[k] === goal[k])) {
        return {ticket:launch.ticket,pending:true};
      }
    }
    // Cover only the prefix present when this SQLite snapshot arrived.
    // Another marker appended during the round trip needs its own sample.
    r.goalWork = {goal, observed, launch, permitted, length:r.complete, mutation:crypto.randomUUID()};
    dirty.add(r);
    notify('Saving goal…','saving');
    await sync(r);
    if (!permitted() || launch !== r.launch || launch.epoch !== generation) throw fail('ESTALE');
    return {ticket:launch.ticket};
  }
  async function saveGoal(r) {
    const {goal, observed, launch, permitted, length, mutation} = r.goalWork;
    const guard = () => {
      check();
      if (!permitted() || launch !== r.launch || generation !== launch.epoch || !visible(r.path) ||
          r.saved !== length || !r.nameVersion || !r.hash) throw fail('ESTALE');
    };
    const result = await request('goal', {path:r.path,expected:r.hash,nameVersion:r.nameVersion,
      goalVersion:r.goalVersion ?? null,mutation,goal},guard);
    guard();
    if (result?.sha256 !== r.hash || result.nameVersion !== r.nameVersion || !isVersion(result.goalVersion) ||
        result.goalVersion === r.goalVersion) throw fail('ESTALE');
    r.snapshot = goal;
    r.goalVersion = result.goalVersion;
    r.covered = length;
    r.interrupted = false;
    r.question = null;
    r.updated = new Date().toISOString();
    r.goalWork = null;
    Object.assign(launch,{previous:launch.ticket,ticket:crypto.randomUUID(),observed});
  }

  async function setName(thread, name, permitted = () => true) {
    mounted();
    if (!permitted() || !version.test(thread) || !validName(name)) throw fail('EINVAL');
    const matches = Array.from(records.values()).filter(r => r.thread === thread && visible(r.path));
    const r = matches.sort((a, b) => b.mtimeMs - a.mtimeMs)[0];
    if (!r || !r.data || !r.complete) throw fail('EACCES');
    if (r.blocked) throw r.blocked;
    if (r.rename) throw fail('EBUSY');
    if (r.name === name) return;
    if (selected?.thread === thread) selected.question = null;
    r.rename = {name, permitted};
    dirty.add(r);
    notify('Saving conversation name…', 'saving');
    await sync(r);
  }
  async function saveName(r) {
    const {name, permitted} = r.rename;
    const guard = () => {
      check();
      if (!permitted() || !visible(r.path) || !r.hash || !r.nameVersion) throw fail('ESTALE');
    };
    const reply = await request('name', {path:r.path, expected:r.hash, nameVersion:r.nameVersion, name}, guard);
    guard();
    if (!nameState(reply) || reply.sha256 !== r.hash || reply.name !== name ||
        reply.nameVersion === r.nameVersion || typeof reply.title !== 'string') throw fail('ESTALE');
    for (const sibling of records.values()) {
      if (sibling.thread !== r.thread) continue;
      sibling.name = name;
      sibling.nameVersion = reply.nameVersion;
    }
    if (!name) r.title = reply.title;
    r.rename = null;
  }

  // Only one compare-and-save may run per file. If an append arrives while
  // saving, the next revision uses the last acknowledged digest as its base.
  async function drain(r) {
    check();
    if (r.blocked) throw r.blocked;
    if (r.saving) return r.saving;
    if (r.saved === r.complete && !r.rename && !r.goalWork) return;
    clearTimeout(r.timer);
    r.saving = (async () => {
      while (r.saved < r.complete || r.rename || r.goalWork) {
        if (r.goalWork && r.saved === r.goalWork.length) {
          await saveGoal(r);
          continue;
        }
        if (r.saved === r.complete) {
          await saveName(r);
          continue;
        }
        const length = r.goalWork?.length ?? r.complete;
        const prefix = r.data.subarray(0, length);
        const hash = await digest(prefix);
        check();
        const base = r.hash && r.nameVersion ? {nameVersion:r.nameVersion, goalVersion:r.goalVersion ?? null} : {};
        const reply = await request('save', {path:r.path, expected:r.hash, ...base, data:encode(prefix)},
          check, {bytes:length,sha256:hash});
        check();
        if (reply?.sha256 !== hash || reply.goalVersion !== r.goalVersion) throw fail('ESTALE');
        r.hash = hash;
        r.saved = length;
        // An ordinary transcript append cannot adopt a competing rename.
        if (!nameState(reply) || (r.nameVersion && r.nameVersion !== reply.nameVersion) ||
            r.name !== reply.name || (!r.nameVersion && reply.createdThread === false)) throw fail('ESTALE');
        r.nameVersion = reply.nameVersion;
        r.updated = new Date().toISOString();
      }
      if (r.saved === r.size) {
        dirty.delete(r);
        if (!dirty.size) {
          if ((r.goalVersion || r.launch) && r.boundary > r.covered) notify('Saving goal…', 'saving');
          else notify('Conversation saved.', 'saved');
        }
      }
    })().catch(error => {
      if (['ESTALE','EINVAL','EACCES','EFBIG','ENOSPC'].includes(error.code)) r.blocked = error;
      report(error);
      throw error;
    }).finally(() => { r.saving = null; });
    return r.saving;
  }
  async function sync(r) {
    // A cold append can still be waiting for its initial read and have no
    // dirty bytes yet. Honor it when fsync, unmount and window close race.
    const accepted = Array.from(writes.keys()).filter(work => writes.get(work) === r);
    const failed = accepted.length && (await Promise.allSettled(accepted)).find(job => job.status === 'rejected');
    do { await drain(r); } while (r.saved < r.complete || r.rename || r.goalWork);
    check();
    if (failed) throw failed.reason;
    if (r.size !== r.complete) {
      const error = fail('EINVAL');
      report(error);
      throw error;
    }
  }
  async function flushAll() {
    if (!loaded) await ready;
    do {
      check();
      const jobs = new Set([...dirty, ...writes.values()]);
      const pending = await Promise.allSettled(Array.from(jobs, sync));
      check();
      const failed = pending.find(job => job.status === 'rejected');
      if (failed) throw failed.reason;
    } while (dirty.size || writes.size);
  }
  function flush() {
    return closing || flushAll().catch(error => {
      if (closing) return closing;
      throw error;
    });
  }

  // Recognize a new /goal only in bytes appended after this Enter.
  // Reuse the normal structural checks for a goal turn. A continuation,
  // clear, pause, or a message quoting a slash command is insufficient.
  function startsGoal(rows,thread,turn,text,id,objective) {
    // validate() permits session_meta only at byte zero. A fresh thread
    // can write its header after Enter, before the first startup records.
    let at=rows[0]?.type==='session_meta'&&rows[0].payload.id===thread?1:0;
    while(rows[at]?.type==='event_msg'&&rows[at].payload.type==='thread_settings_applied')at++;
    const user=rows[at++], p=user?.payload, meta=p?.internal_chat_message_metadata_passthrough;
    const update=rows[at], start=rows[at+1];
    if(user?.type!=='response_item'||p?.type!=='message'||p.role!=='user'||
       typeof p.id!=='string'||!p.id||p.id===id||p.id===objective.id||
       !Array.isArray(meta?.content_item_kinds)||meta.content_item_kinds.length!==1||meta.content_item_kinds[0]!=='user.goal'||
       !Array.isArray(meta.content_item_metadata)||meta.content_item_metadata.length!==1||
       meta.content_item_metadata[0]?.provenance?.type!=='harness'||
       !Array.isArray(p.content)||p.content.length!==1||p.content[0]?.type!=='input_text'||
       typeof p.content[0].text!=='string'||!p.content[0].text||
       update?.type!=='event_msg'||update.payload.type!=='thread_goal_updated'||
       start?.type!=='event_msg'||start.payload.type!=='task_started')return false;
    const goal=savedQuestion(thread);
    let context=false,matched=false,internal=false,reasoned=false;
    for(let i=at;i<rows.length;++i){
      const row=rows[i], item=row.payload;
      if(i>at+1&&row.type==='event_msg'&&['thread_goal_updated','task_started'].includes(item.type))return false;
      if(row.type==='turn_context'){
        if(context||item.turn_id!==turn||item.root_turn_id!=null&&item.root_turn_id!==turn)return false;
        context=true;
      }
      // A reasoning item may precede the first call. Match only the two
      // native envelopes and their IDs. Never interpret their contents.
      if(internal&&row.type==='event_msg'&&item.type==='item_completed'&&item.item?.type==='Reasoning'){
        const reply=rows[i+1], detail=reply?.payload, key=item.item.id;
        if(reasoned||!goal.starting(turn)||item.thread_id!==thread||item.turn_id!==turn||
           item.error!=null||item.item.error!=null||typeof key!=='string'||!key||
           reply?.type!=='response_item'||detail?.type!=='reasoning'||detail.id!==key||
           detail.internal_chat_message_metadata_passthrough?.turn_id!==turn||
           detail.error!=null||detail.status!=null&&detail.status!=='completed')return false;
        reasoned=true;
        ++i;
        continue;
      }
      if(row.type==='response_item'){
        if(item.type==='function_call_output'){
          if(!context||matched||!objective.id||id===objective.id||item.id!==objective.id||
             Object.hasOwn(item,'call_id')||Object.hasOwn(item,'role')||item.output!==objective.output)return false;
          matched=true;
        }else if(matched&&item.type==='message'){
          // The native client supplies the harness message as the final
          // input, immediately after the objective. Neither is user.text.
          if(internal||item.id!==id||item.content?.[0]?.text!==text)return false;
          internal=true;
        }else if(item.type==='function_call'){
          return internal&&goal.starting(turn)&&item.internal_chat_message_metadata_passthrough?.turn_id===turn&&
            rows.slice(i+1).every(r=>r.type==='token_usage_record'&&r.payload.turn_id===turn);
        }
      }
      goal.observe(row);
    }
    return internal&&goal.starting(turn);
  }

  // The witness records offsets only. A command or a goal is never a
  // literal file choice. Both entry points consume the same witness.
  function submittedInput() {
    const epoch=generation, prior=new Map();
    for(const r of records.values())if(visible(r.path))prior.set(r,r.size);
    let used=false;
    function intent(thread,turn,text,id,objective,offer) {
      if(used||!active()||closing||epoch!==generation||!thread||!turn)return false;
      used=true;
      const matches=Array.from(records.values()).filter(r=>r.thread===thread&&visible(r.path));
      if(matches.length!==1)return false;
      const [r]=matches, from=prior.get(r)??(r.own?0:null);
      if(!r.data||r.blocked||from==null||from>=r.complete||r.complete-from>1024*1024||
         from>0&&r.data[from-1]!==10)return false;
      if(r.complete!==r.size)return false;
      const rows=[];
      let started=false,context=false,matched=false,confirmed=false;
      try{
        for(let at=from;at<r.complete;){
          const lf=r.data.indexOf(10,at);
          if(lf<0||lf>=r.complete)return false;
          rows.push(JSON.parse(decoder.decode(r.data.subarray(at,lf))));
          at=lf+1;
        }
        if(!text||typeof id!=='string'||!id)return false;
        if(offer&&(objective||offer.turn===turn||!priorOffer(r.data,from,thread,offer)))return false;
        if(objective)return startsGoal(rows,thread,turn,text,id,objective)?'goal':false;
        for(const {type,payload:item} of rows){
          if(type==='event_msg'&&['thread_goal_updated','thread_rolled_back'].includes(item.type))return false;
          if(type==='event_msg'&&item.type==='task_started'){
            const attribution=item.turn_attribution;
            if(started||item.turn_id!==turn||attribution?.turn_id!==turn||attribution.turn_trigger!=='user'||
               item.thread_id!=null&&item.thread_id!==thread)return false;
            started=true;
          }else if(type==='turn_context'){
            if(!started||context||item.turn_id!==turn||item.thread_id!=null&&item.thread_id!==thread)return false;
            context=true;
          }else if(type==='event_msg'&&['turn_aborted','task_complete'].includes(item.type))return false;
          else if(context&&type==='response_item'&&item.type==='message'&&item.role==='user'){
            const meta=item.internal_chat_message_metadata_passthrough;
            if(matched||item.id!==id||meta?.turn_id!==turn||
               !Array.isArray(meta.content_item_kinds)||meta.content_item_kinds.length!==1||meta.content_item_kinds[0]!=='user.text'||
               !Array.isArray(meta.content_item_metadata)||
               meta.content_item_metadata?.length!==1||meta.content_item_metadata[0]?.provenance?.type!=='user'||
               !Array.isArray(item.content)||item.content.length!==1||
               item.content[0]?.type!=='input_text'||item.content[0].text!==text)return false;
            matched=true;
          }else if(type==='event_msg'&&item.type==='item_completed'&&item.item?.type==='UserMessage'){
            // The native event has its own ID. Match the completed user
            // message by thread, turn and literal content instead.
            const parts=item.item.content;
            if(!matched||confirmed||item.thread_id!==thread||item.turn_id!==turn||
               typeof item.item.id!=='string'||!item.item.id||item.item.id===id||
               !Array.isArray(parts)||parts.length!==1||parts[0]?.type!=='text'||parts[0].text!==text)return false;
            confirmed=true;
          }
        }
      }catch {return false;}
      return confirmed?'text':false;
    }
    const matches=(...args)=>intent(...args)==='text';
    matches.intent=intent;
    return matches;
  }

  function append(r, data) {
    if (r.blocked) throw r.blocked;
    if (!data.byteLength) return 0;
    if (selected?.thread === r.thread) selected.question = null;
    const size = r.size + data.byteLength;
    if (size > maxBytes) {
      const error = fail('EFBIG');
      report(error);
      throw error;
    }
    if (size > r.data.length) {
      const grown = new Uint8Array(Math.min(maxBytes, Math.max(size, 4096, r.data.length * 2)));
      grown.set(r.data);
      r.data = grown;
    }
    r.data.set(data, r.size);
    const lf = data.lastIndexOf(10);
    if (lf !== -1) {
      const end = r.size + lf + 1;
      try {
        const {meta, title, goal, boundary, instruction, pref} = validate(r.data, r.complete, end, r.thread);
        if (meta) r.webosProvider=meta.model_provider==='ncodex_webos';
        r.pref={...r.pref,...pref};
        if (boundary) {
          r.boundary = boundary;
          r.instruction = instruction;
        }
        if (typeof meta?.cwd === 'string') r.cwd = meta.cwd;
        if (title && !r.title) r.title = title;
        if (goal && !r.goal) r.goal = goal;
      } catch (error) { report(error); throw error; }
      r.complete = end;
      clearTimeout(r.timer);
      r.timer = setTimeout(() => drain(r).catch(() => {}), 150);
    }
    r.size = size;
    r.mtimeMs = Date.now();
    const starting = !dirty.size;
    dirty.add(r);
    if (starting) notify('Saving conversation…', 'saving');
    return data.byteLength;
  }
  function attr(path) {
    mounted();
    if (folder(path)) return {type:'dir', mode:0o700, version:0};
    const r = visible(path);
    if (!r) throw fail('ENOENT');
    return {type:'file', mode:0o600, size:r.size, mtimeMs:r.mtimeMs, version:0};
  }
  function setattr(path, change) {
    const current = attr(path);
    if ((change.size != null && change.size !== current.size) ||
        (change.mode != null && (change.mode & 0o7777) !== current.mode) ||
        [change.uid, change.gid].some(value => value != null && value !== 1000)) denied();
    if (current.type === 'file' && Number.isFinite(change.mtimeMs)) visible(path).mtimeMs = change.mtimeMs;
  }
  function handle(r, flags) {
    const epoch = generation;
    let done = false;
    function scope() {
      check();
      if (!r.own && generation !== epoch) throw fail('ESTALE');
    }
    function guard() {
      mounted();
      if (done) throw fail('EBADF');
      scope();
    }
    const file = {
      getattr() { guard(); return attr(r.path); },
      setattr(change) { guard(); setattr(r.path, change); },
      async read(offset, length) {
        guard();
        if (!flags.read) throw fail('EBADF');
        if (![offset, length].every(n => Number.isSafeInteger(n) && n >= 0)) throw fail('EINVAL');
        if (!length || offset >= r.size) return new Uint8Array(0);
        await hydrate(r, scope);
        guard();
        return r.data.slice(offset, Math.min(offset + length, r.size));
      },
      // Closing drains writes already admitted. A concurrent clean close does
      // not revoke their receipt, but a session or selection change still does.
      async fsync() { guard(); await sync(r); scope(); },
      async close() {
        if (done) return;
        done = true;
        if (flags.write && !closing && (dirty.has(r) || writes.size)) await sync(r);
      },
    };
    async function write(offset, data) {
      guard();
      if (!(data instanceof Uint8Array)) throw fail('EINVAL');
      if (!r.data) await hydrate(r, scope);
      scope();
      if (!flags.append && offset !== r.size) throw fail('EROFS');
      return append(r, data);
    }
    if (flags.write) file.write = (offset, data) => {
      const task = write(offset, data);
      writes.set(task, r);
      const release = () => writes.delete(task);
      task.then(release, release);
      return task;
    };
    return file;
  }

  function invalidate() {
    closed = true;
    signal?.removeEventListener('abort', invalidate);
    for (const r of records.values()) {
      clearTimeout(r.timer);
      r.data = r.launch = r.snapshot = r.goalWork = null;
    }
    resumed = selected = undefined;
    dirty.clear();
    writes.clear();
    records.clear();
    dirs.clear();
  }
  signal?.addEventListener('abort', invalidate, {once:true});
  function close() {
    if (!closing) closing = flushAll().finally(invalidate);
    return closing;
  }
  const device = {
    getattr:attr, setattr,
    readdir(path) {
      if (attr(path).type !== 'dir') throw fail('ENOTDIR');
      const entries = new Map();
      const add = (item, type) => {
        if (item !== '/' && parent(item) === path) {
          const name = item.slice(item.lastIndexOf('/') + 1);
          entries.set(name, {name, type});
        }
      };
      for (const dir of dirs) add(dir, 'dir');
      for (const r of records.values()) if (r.own || r === selected) {
        add(r.path, 'file');
        if (r === selected) for (let dir = parent(r.path); dir !== '/'; dir = parent(dir)) add(dir, 'dir');
      }
      return Array.from(entries.values());
    },
    mkdir(path) {
      mounted();
      if (folder(path)) throw fail('EEXIST');
      if (!directory(path)) throw fail('EACCES');
      if (!folder(parent(path))) throw fail('ENOENT');
      if (dirs.size >= maxFiles * 3 + 1) throw fail('ENOSPC');
      for (let dir = path; dir !== '/'; dir = parent(dir)) dirs.add(dir);
    },
    open(path, flags) {
      if (attr(path).type === 'dir') throw fail('EISDIR');
      if (flags.truncate) denied();
      return handle(visible(path), flags);
    },
    create(path) {
      mounted();
      if (records.has(path) || folder(path)) throw fail('EEXIST');
      const r = makeRecord(path);
      for (const other of records.values()) {
        if (r.thread !== other.thread) continue;
        if (!Array.from(records.values()).some(item => item.thread === r.thread && visible(item.path))) {
          throw fail('EACCES');
        }
        r.name = other.name;
        r.nameVersion = other.nameVersion;
        break;
      }
      if (!folder(parent(path))) throw fail('ENOENT');
      if (records.size >= maxFiles) { report(fail('ENOSPC')); throw fail('ENOSPC'); }
      for (let dir = parent(path); dir !== '/'; dir = parent(dir)) dirs.add(dir);
      if (selected?.thread === r.thread) selected.question = null;
      records.set(path, r);
      return handle(r, {read:true, write:true});
    },
    rename:denied, remove:denied,
    close:() => close().catch(() => {}),
  };
  return {device, ready, pendingQuestion, recentWarnings, restored, submittedInput, list, select, prepare, resume, setName,
    goalOpen, goalWrite, unselect:() => select(null), flush, close};
}
