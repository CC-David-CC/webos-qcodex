// Included in the pinned qcodex disk worker at build time. Keep this function
// self-contained. It sees only requests from the read-only Linux disk driver.
export function publicDisk({disk, bytes, blockSize, parts}) {
  const pending = new Map(), recent = new Map();
  const digest = async data => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),
    n => n.toString(16).padStart(2,'0')).join('');
  const read = async (response, length) => {
    const declared = response.headers.get('content-length');
    if (!response.body || (declared !== null && Number(declared) !== length)) {
      await response.body?.cancel();
      throw Error('Unexpected public disk response');
    }
    const reader = response.body.getReader(), data = new Uint8Array(length);
    let at = 0;
    try {
      for (;;) {
        const {value, done} = await reader.read();
        if (done) break;
        if (at + value.length > length) throw Error('Oversized public disk response');
        data.set(value,at);
        at += value.length;
      }
      if (at !== length) throw Error('Incomplete public disk response');
      return data;
    } finally {
      await reader.cancel().catch(()=>{});
      reader.releaseLock();
    }
  };
  async function download(base, number) {
    const [hash, packed, rawHash] = parts[number];
    const start = number * blockSize, length = Math.min(blockSize, bytes - start);
    const options = {credentials:'omit',mode:'same-origin',redirect:'error'};
    // The fallback uses the original EROFS file, with the same hash check.
    if (typeof DecompressionStream !== 'function') {
      const r = await fetch(base,{...options,cache:'no-store',
        headers:{range:'bytes='+start+'-'+(start+length-1)}});
      if (r.status !== 206) { await r.body?.cancel(); throw Error('Disk range unavailable'); }
      const data = await read(r,length);
      if (await digest(data) !== rawHash) throw Error('Wrong disk range');
      return data;
    }
    for (const cache of ['default','reload']) {
      try {
        const r = await fetch(new URL('parts/'+hash,base),{...options,cache});
        if (r.status !== 200) { await r.body?.cancel(); throw Error('Missing public disk block'); }
        const compressed = await read(r,packed);
        if (await digest(compressed) !== hash) throw Error('Wrong compressed disk block');
        const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip'));
        const data = await read(new Response(stream),length);
        if (await digest(data) !== rawHash) throw Error('Wrong disk block');
        return data;
      } catch (error) {
        if (cache === 'reload') throw error;
      }
    }
  }
  function part(base, number) {
    if (recent.has(number)) return recent.get(number);
    if (!pending.has(number)) {
      const task = download(base,number).then(data => {
        // Small, per-guest window for overlapping reads. The runtime owns
        // its usual memory cache. Persistent storage is the HTTP cache only.
        if (recent.size === 8) recent.delete(recent.keys().next().value);
        recent.set(number,data);
        return data;
      }).finally(()=>pending.delete(number));
      pending.set(number,task);
    }
    return pending.get(number);
  }
  return async function imageRange(input, options) {
    const base = new URL(input);
    const match = /^bytes=(\d+)-(\d+)$/.exec(options?.headers?.range);
    if (base.origin !== self.location.origin || base.username || base.password || base.search ||
        base.hash || !base.pathname.endsWith('/assets/qcodex/'+disk+'/linux.erofs') ||
        !match || (options.method && options.method !== 'GET')) throw Error('Unexpected disk request');
    const start = Number(match[1]), end = Math.min(bytes,Number(match[2])+1);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= end ||
        end-start > 4*1024*1024) throw Error('Invalid disk range');
    const data = new Uint8Array(end-start), jobs = [];
    for (let i=Math.floor(start/blockSize); i*blockSize<end; ++i) {
      const offset = i*blockSize;
      jobs.push(Promise.resolve(part(base,i)).then(b=>{
        data.set(b.subarray(Math.max(0,start-offset),Math.min(b.length,end-offset)),Math.max(0,offset-start));
      }));
    }
    await Promise.all(jobs);
    return new Response(data,{status:206,headers:{
      'Content-Range':'bytes '+start+'-'+(end-1)+'/'+bytes, 'Content-Length':String(end-start),
      'Accept-Ranges':'bytes', ETag:'"'+disk+'"',
    }});
  };
}
