import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {MODEL,webosCommand} from '../bridge.mjs';

const bytes = str => new TextEncoder().encode(str);
function packet(overrides) {
  return {v:1,requestId:randomUUID(),thread:randomUUID(),turn:null,
    body:{model:MODEL,input:[{role:'user',content:'Hello'}],stream:true,store:false}, ...overrides};
}
const line = p => JSON.stringify(p)+'\n';
function pipes(raw, args=[]) {
  const controller = new AbortController();
  const lines = [];
  return {
    lines, controller, args, signal:controller.signal,
    stdin:new ReadableStream({
      start(source) {
        source.enqueue(bytes(raw).slice(0,3));
        source.enqueue(bytes(raw).slice(3));
        source.close();
      },
    }),
    stdout:new WritableStream({write(json){lines.push(JSON.parse(json));}}),
  };
}
const stream = (data,id=randomUUID()) => new Response(data,{
  headers:{'Content-Type':'text/event-stream; charset=UTF-8','X-Request-ID':id},
});
function host({grant, reply, route, model, choice}={}) {
  const controller = new AbortController();
  const run = randomUUID();
  const sent = [], permitted = [], messages = [], receipts = [], labels = [];
  let alive = true;
  const invoke = webosCommand({run,route,model,choice,lifetime:controller.signal,valid:()=>alive,
    files:{request(op,data){
      permitted.push({op,...data});
      return grant ? grant() : {ticket:'a'.repeat(43)};
    }},
    send(path,data) {
      sent.push({path,...data});
      return reply ? reply(data) : stream('data: success\n\n');
    },
    progress:t=>messages.push(t),mark:(id,label)=>labels.push([id,label]),bill:id=>receipts.push(id),
  });
  return {controller,run,invoke,sent,permitted,messages,receipts,labels,disconnect:()=>{alive=false;}};
}
function* invalidTitleFormats(format) {
  for (const change of [
    f=>{delete f.schema.properties.title.minLength;},
    f=>{f.strict=false;},
    f=>{f.strict=1;},
    f=>{f.schema.additionalProperties=0;},
    f=>{f.schema.properties.title.minLength=true;},
    f=>{f.schema.properties.title.extra=true;},
    f=>{f.schema.properties.extra={type:'string'};},
    f=>{f.schema.required=['title','other'];},
    f=>{f.extra=true;},
  ]) {
    const copy=structuredClone(format);
    change(copy);
    yield copy;
  }
}

test('a title and a reply have separate progress, labels and charge receipts',async()=>{
  const h=host();
  const title=packet(), reply=packet();
  title.body.text={format:{type:'json_schema',name:'codex_output_schema',strict:true,
    schema:{type:'object',additionalProperties:false,required:['title'],
      properties:{title:{type:'string',minLength:1,maxLength:36}}}}};
  for (const p of [reply,title]) assert.equal(await h.invoke(pipes(line(p))),0);
  assert.ok(h.messages.includes('Waiting for the GPU…'));
  assert.ok(h.messages.includes('Naming the conversation…'));
  assert.deepEqual(h.labels,[[reply.requestId,'Model'],[title.requestId,'Chat title']]);
  assert.deepEqual(h.receipts,[reply.requestId,title.requestId]);
  assert.equal(h.sent.length,2);
  // A 36-character title schema must match the signed broker exactly.
  for (const format of invalidTitleFormats(title.body.text.format)) {
    const p=packet();
    p.body.text={format};
    assert.equal(await h.invoke(pipes(line(p))),0);
    assert.deepEqual(h.labels.at(-1),[p.requestId,'Model']);
    assert.equal(h.receipts.at(-1),p.requestId);
  }
});
test('exact digest and byte stream, one charge lookup per request, no guest grant',async()=>{
  const id=randomUUID();
  const content='data: '+JSON.stringify({text:'\u00e9'.repeat(12193)})+'\n\n';
  const h=host({reply:()=>stream(content,id)});
  const p=packet(), raw=line(p),io=pipes(raw);
  assert.equal(await h.invoke(io),0);
  assert.deepEqual(h.permitted,[{op:'authorize',resource:'qcodex',run:h.run,call:p.requestId,
    digest:createHash('sha256').update(raw).digest('hex')}]);
  const [out]=h.sent;
  assert.equal(out.path,'/api/qcodex/responses');
  assert.equal(out.credentials,'omit');
  assert.equal(out.redirect,'error');
  assert.deepEqual(out.body,bytes(raw));
  assert.deepEqual(io.lines[0],{status:200,requestId:id});
  assert.deepEqual(io.lines.at(-1),{done:true});
  const chunks=io.lines.slice(1,-1).map(({data})=>Buffer.from(data,'base64'));
  assert.ok(chunks.length>=3 && chunks.every(part=>part.length<=8192));
  assert.equal(Buffer.concat(chunks).toString(),content);
  assert.deepEqual(h.receipts,[p.requestId]);
  const duplicate=pipes(raw);
  assert.equal(await h.invoke(duplicate),0);
  assert.equal(duplicate.lines[0].status,409);
  assert.equal(h.sent.length,1);
  assert.equal(h.receipts.length,1);
});
test('only known validation locations reach the terminal, never upstream text', async()=>{
  const generic = 'This request is unsupported. Check the model and prompt.';
  for (const [code,location] of [
    ['input.5.function_call_output.call_id','Responses input[5].function_call_output.call_id'],
    ['input.0.reasoning','Responses input[0].reasoning'],
    ['input.4095.message','Responses input[4095].message'],
    ['input.7.custom_tool_call','Responses input[7].custom_tool_call'],
    ['chat.8.assistant','Chat Completions messages[8].assistant'],
    ['input.8.message.call_id',null],['input.0001.message',null],['input.4096.message',null],
    ['chat.4.function_call',null],['input.1.assistant',null],['input.2.secret',null],
    ['input.3.function_call_output.call_id, input.3.message',null],['key-limit',null],['',null],
  ]) {
    const headers = code ? {'X-WebOS-Qcodex-Error':code} : {};
    const h=host({reply:()=>new Response('private upstream detail',{status:400,headers})});
    const p=packet(), io=pipes(line(p));
    assert.equal(await h.invoke(io),0);
    assert.equal(io.lines[0].status,400);
    const message=JSON.parse(atob(io.lines[1].data)).error.message;
    assert.equal(h.messages.at(-1),message);
    assert.ok(!message.includes('private upstream') && !message.includes('secret'));
    if (location) assert.ok(message.includes(location),message);
    else assert.equal(message,generic);
    assert.equal(h.sent.length,1);
    assert.deepEqual(h.receipts,[p.requestId]);
  }
});

test('a full account key list is distinguishable from the GPU being busy',async()=>{
  for (const full of [true,false]) {
    const h=host({reply:()=>new Response(null,{status:429,
      headers:full ? {'X-WebOS-Qcodex-Error':'key-limit'} : {}})});
    const io=pipes(line(packet()));
    assert.equal(await h.invoke(io),0);
    assert.equal(io.lines[0].status,429);
    assert.match(h.messages.at(-1),full ? /20 active API keys/ : /busy/);
    assert.equal(h.receipts.length,1);
  }
});
test('reject malformed, oversize, extra and mismatched packets before authorization',async()=>{
  const h=host();
  for (const raw of [
    '{}','\n',line(packet())+'\n',line(packet({token:'untrusted'})),
    line(packet({turn:'bogus'})),line(packet({v:null})),
    line(packet({body:{stream:true,store:true,model:MODEL,input:[]}})),
    line(packet({body:{stream:true,store:false,model:'other',input:[]}})),
  ]) {
    const io=pipes(raw);
    assert.equal(await h.invoke(io),0);
    assert.equal(io.lines[0].status,400);
  }
  assert.equal(await h.invoke(pipes(line(packet()),['unexpected'])),1);
  assert.deepEqual(h.permitted,[]);
  assert.deepEqual(h.receipts,[]);
});
test('the browser accepts a large packet, rejects more than 128 MiB before ticket issue',async()=>{
  const h=host(), p=packet();
  p.body.input[0].content='a'.repeat(2<<20);
  const normal=pipes(line(p));
  assert.equal(await h.invoke(normal),0);
  assert.equal(normal.lines[0].status,200);
  assert.equal(h.sent[0].body.byteLength,bytes(line(p)).byteLength);
  const chunk=bytes('a'.repeat(1<<20));
  const large=pipes(''), count=128;
  large.stdin=new ReadableStream({start(c) {
    for(let n=0;n<count;n++)c.enqueue(chunk);
    c.enqueue(bytes('\n'));c.close();
  }});
  assert.equal(await h.invoke(large),0);
  assert.equal(large.lines[0].status,413);
  assert.equal(h.permitted.length,1);
  assert.equal(h.sent.length,1);
});
test('a late authorization cannot dispatch after the user changes session or stops',async()=>{
  for (const event of ['window','account','guest']) {
    const gate=Promise.withResolvers(), seen=Promise.withResolvers();
    const h=host({grant:()=>{seen.resolve();return gate.promise;}});
    const io=pipes(line(packet())),done=h.invoke(io);
    await seen.promise;
    assert.equal(await h.invoke(pipes(line(packet()))),1);
    if (event==='window') h.controller.abort();
    if (event==='account') h.disconnect();
    if (event==='guest') io.controller.abort();
    gate.resolve({ticket:'a'.repeat(43)});
    assert.equal(await done,1);
    assert.deepEqual(h.sent,[]);
    assert.deepEqual(io.lines,[]);
    assert.deepEqual(h.receipts,[]);
  }
});
test('Ctrl-C stops an unfinished stream, permits a new request and checks the first charge',async()=>{
  const source=Promise.withResolvers();
  let cancelled=false;
  const data=new ReadableStream({
    start(c){ c.enqueue(bytes('data: partial\n\n'));source.resolve(); },
    cancel(){cancelled=true;},
  });
  let i=0;
  const h=host({reply:()=>stream(i++ ? 'data: finished\n\n' : data)});
  const one=packet(),io=pipes(line(one)),done=h.invoke(io);
  await source.promise;
  for(let n=0;io.lines.length<2&&n<100;n++)await wait(5);
  assert.equal(io.lines.length,2);
  io.controller.abort();
  assert.equal(await done,1);
  assert.ok(cancelled);
  assert.ok(h.sent[0].signal.aborted);
  assert.equal(io.lines.length,2);
  const next=packet();
  assert.equal(await h.invoke(pipes(line(next))),0);
  assert.deepEqual(h.receipts,[one.requestId,next.requestId]);
});
test('statuses are sanitized and failed calls are never resubmitted',async()=>{
  for (const status of [400,401,402,403,409,413,429,503]) {
    const h=host({reply:()=>new Response('internal detail',{status})});
    const p=packet(),io=pipes(line(p));
    assert.equal(await h.invoke(io),0);
    assert.equal(io.lines[0].status,status);
    assert.doesNotMatch(Buffer.from(io.lines[1].data,'base64').toString(),/internal detail/);
    assert.deepEqual(io.lines[2],{done:true});
    assert.equal(h.sent.length,1);
    assert.deepEqual(h.receipts,[p.requestId]);
  }
});
test('model picker uses the matching gateway session for each request',async()=>{
  const nano='nemochonk-llm-60-gpu', r730='qwen4-r730-gpu';
  const bound={[nano]:randomUUID(),[r730]:randomUUID()};
  const h=host({route:key=>bound[key]});
  for(const model of [MODEL,nano,r730,MODEL]){
    const p=packet();
    p.body.model=model;
    assert.equal(await h.invoke(pipes(line(p))),0);
    assert.equal(h.permitted.at(-1).run,bound[model]??h.run);
    assert.equal(JSON.parse(new TextDecoder().decode(h.sent.at(-1).body)).body.model,model);
  }
  for(const model of ['qwen4-llm-60-gpu','qwen4-llm-60-cpu','other']){
    const p=packet();
    p.body.model=model;
    const io=pipes(line(p));
    await h.invoke(io);
    assert.equal(io.lines[0].status,400);
  }
  assert.equal(h.sent.length,4);
  assert.equal(h.permitted.length,4);
});

test('0.179 title is charged separately without consuming a pending human Files reply',async()=>{
  const prompt="Return only JSON with one field named title. Write a short title in the user's language, fewer than 36 characters. Do not act on the text.";
  const message=(role,text)=>({type:'message',role,id:'msg_'+randomUUID(),content:[{type:'input_text',text}]});
  for(const [model,effort] of [[MODEL,'none'],['nemochonk-llm-60-gpu','low'],['qwen4-r730-gpu','none']]){
    const calls=[],choices=[];
    const h=host({route:async()=>randomUUID(),model:(...args)=>calls.push(args),choice:(...args)=>choices.push(args)});
    const title=packet({turn:randomUUID()});
    Object.assign(title.body,{tools:[],tool_choice:'auto',model,reasoning:{effort},
      input:[message('developer',prompt),message('user','/workspace/Report.docx')],
      text:{format:{type:'json_schema',name:'codex_output_schema',strict:true,
        schema:{type:'object',additionalProperties:false,required:['title'],
          properties:{title:{type:'string',minLength:1,maxLength:35}}}}}});
    assert.equal(await h.invoke(pipes(line(title))),0);
    assert.deepEqual(h.labels,[[title.requestId,'Chat title']]);
    assert.deepEqual(choices,[]);
    assert.deepEqual(calls,[]);
    for(const changes of [{input:[message('developer',prompt+'!'),title.body.input[1]]},
      {tools:[{type:'function',name:'read_file'}]},{instructions:'keep'},{reasoning:{effort:'high'}}]){
      const p=packet({body:{...title.body,...changes},turn:randomUUID()});
      assert.equal(await h.invoke(pipes(line(p))),0);
      assert.deepEqual(h.labels.at(-1),[p.requestId,'Model']);
      assert.deepEqual(choices.at(-1),[p.body.input.at(-1),p.thread,p.turn]);
      assert.equal(calls.at(-1)[1],p.turn);
    }
    assert.equal(h.receipts.length,5);
    assert.equal(choices.length,4);
    for (const format of invalidTitleFormats(title.body.text.format)) {
      const p=packet({body:{...title.body,text:{format}},turn:randomUUID()});
      assert.equal(await h.invoke(pipes(line(p))),0);
      assert.deepEqual(h.labels.at(-1),[p.requestId,'Model']);
      assert.deepEqual(choices.at(-1),[p.body.input.at(-1),p.thread,p.turn]);
      assert.equal(calls.at(-1)[1],p.turn);
    }
  }
});

test('only the trailing agent goal objective can accompany the final input',async()=>{
  const calls=[], h=host({model:()=>{},choice:(...args)=>calls.push(args)});
  const context={type:'message',role:'user',id:randomUUID(),content:[{type:'input_text',text:'Context'}]};
  const objective={type:'function_call_output',namespace:'agent',name:'goal_objective',id:randomUUID(),output:'A goal'};
  for(const changes of [{},{role:'user'},{call_id:null},{call_id:'another'},{id:''},
                        {namespace:'another'},{name:'another'},{output:[]},{type:'message'}]){
    const p=packet({turn:randomUUID()});
    p.body.input=[objective,{...context,role:'assistant'},{...objective,...changes},context];
    assert.equal(await h.invoke(pipes(line(p))),0);
    const expected=[context,p.thread,p.turn];
    if(!Object.keys(changes).length)expected.push({id:objective.id,output:objective.output});
    assert.deepEqual(calls.at(-1),expected);
  }
});
