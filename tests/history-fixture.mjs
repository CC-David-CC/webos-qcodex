export const cwd = '/workspace/Documents/project1';
export const timestamp = '2026-12-17T12:00:00.000Z';
export const day = '/2026/12/17';
export const id = n => '019b019f-ae81-7c62-b098-' + String(n).padStart(12, '0');
export const path = n => day + '/rollout-2026-12-17T12-00-00-' + id(n) + '.jsonl';
export const line = (type, payload) => JSON.stringify({timestamp, type, payload}) + '\n';
export const event = message => line('event_msg', {type:'user_message', message, kind:'plain'});
export function rollout(n, message = 'Count the orange trees in row ' + n, paginated = false) {
  const thread = id(n);
  const meta = {session_id:thread, id:thread, timestamp, cwd, originator:'codex',
    cli_version:'0.0.0', source:'cli', model_provider:'ncodex_webos', base_instructions:null};
  if (paginated) meta.history_mode = 'paginated';
  const lines = [
    line('session_meta', meta),
    line('response_item', {type:'message', role:'user', content:[{type:'input_text', text:message}]}),
    event(message),
  ];
  return paginated
    ? lines.map((s, ordinal) => JSON.stringify({...JSON.parse(s), ordinal}) + '\n').join('')
    : lines.join('');
}
export const bytes = text => new TextEncoder().encode(text);
export const utf8 = bytes => new TextDecoder('utf-8', {fatal:true}).decode(bytes);
async function hash(buffer) {
  const result = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(result), x => x.toString(16).padStart(2, '0')).join('');
}
function pack(buffer) {
  return btoa(Array.from(buffer, b => String.fromCharCode(b)).join(''));
}
export function fixture() {
  const calls = [], records = new Map(), statuses = [];
  function status(message, state) { statuses.push({message, state}); }
  async function put(key, text, title = 'Orange grove') {
    const data = bytes(text);
    const sha256 = await hash(data);
    const prior = records.get(key)?.entry;
    const name = prior?.name ?? null, nameVersion = prior?.nameVersion ?? crypto.randomUUID();
    records.set(key, {entry:{path:key, bytes:data.length, sha256, title:name ?? title, name, nameVersion,
      cwd, updated:timestamp}, fallback:title, data});
    return sha256;
  }
  async function seed(count) {
    for (let i = 1; i <= count; i++) await put(path(i), rollout(i, undefined, i % 2 === 0), 'Grove ' + i);
  }
  function content(key) { return utf8(records.get(key).data); }
  const files = {
    async request(op, fields) {
      const {resource, run, path:key, expected, data} = fields;
      calls.push({op, ...fields});
      if (resource !== 'qcodex' || !run) throw Object.assign(Error('scope'), {status:403});
      if (op === 'history-list') return {entries:Array.from(records.values(), r => ({...r.entry}))};
      const current = records.get(key);
      if (expected !== (current?.entry.sha256 ?? null)) throw Object.assign(Error('stale'), {status:409});
      if (op === 'history-read') return {data:pack(current.data), sha256:current.entry.sha256, nameVersion:current.entry.nameVersion};
      if (op === 'history-name') {
        if (fields.nameVersion !== current.entry.nameVersion) throw Object.assign(Error('stale name'), {status:409});
        current.entry.name = fields.name;
        current.entry.nameVersion = crypto.randomUUID();
        current.entry.title = fields.name ?? current.fallback;
        const {sha256, name, nameVersion, title} = current.entry;
        return {sha256, name, nameVersion, title};
      }
      if (op === 'history-save') {
        const text = utf8(Uint8Array.from(atob(data), c => c.charCodeAt(0)));
        if (!text.endsWith('\n') || (current && !text.startsWith(content(key)))) throw Object.assign(Error('incomplete'), {status:422});
        const first = text.trimEnd().split('\n').map(JSON.parse).find(line => line.payload.type === 'user_message');
        const sha256 = await put(key, text, first?.payload?.message || 'Qcodex session');
        const {name, nameVersion, title} = records.get(key).entry;
        return {sha256, name, nameVersion, title, ...(!current ? {createdThread:true} : {})};
      }
      throw Object.assign(Error('unexpected request'), {status:400});
    },
  };
  return {files, put, seed, status, statuses, calls, content, records};
}
