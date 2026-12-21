import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {MODEL,webosCommand} from '../bridge.mjs';
import {desktopShell,desktopRequest} from '../desktop.mjs';
import {appMcp,appServer,result} from '../app-mcp.mjs';
import {qualified} from '../mcp-calls.mjs';
import {weatherMcp} from '../weather-mcp.mjs';

const bytes=s=>new TextEncoder().encode(s);
const operation=()=> 'op_'+randomUUID().replaceAll('-','');
const stream=(type,item,extra={})=>'event: '+type+'\r\ndata: '+JSON.stringify({type,output_index:0,item,...extra})+'\r\n\r\n';
const done=(item,i=0)=>stream('response.output_item.done',item,{output_index:i});
const completed=(...output)=>stream('response.completed',null,{response:{status:'completed',output}});
const full=(...output)=>output.map(done).join('')+completed(...output);
const weather={id:'forecast',description:'Fixture forecast',parameters:{type:'object',required:['city'],
  properties:{city:{type:'string',minLength:2,maxLength:120}},additionalProperties:false}};
const group={type:'namespace',name:'mcp__weather',tools:[{type:'function',name:'forecast'}]};
const sample={city:'São Paulo, 27, BR',window:7};
function call(id='first',args=sample) {
  return {type:'function_call',id:'fc_'+id,namespace:'mcp__weather',name:'forecast',call_id:id,arguments:JSON.stringify(args)};
}
function pipes(body,signal=new AbortController().signal) {
  const writes=[];
  return {signal,args:[],writes,stdin:new ReadableStream({start(r){
    const data=bytes(body);
    r.enqueue(data.slice(0,4));r.enqueue(data.slice(4));r.close();
  }}),stdout:new WritableStream({write(chunk){writes.push(chunk);}})};
}
async function fixture(custom) {
  const life=new AbortController(),calls=[],alive={now:true};
  const api={catalog:()=>[{id:'weather'}],weather:async(city,window,signal)=>{
    calls.push({city,window,signal});
    return {app:'weather',window:window??'7',place:city};
  }};
  const registrations=custom??weatherMcp(api,weather);
  const guest=appMcp(registrations,()=>alive.now,life.signal);
  const command=guest.commands.weather_mcp;
  async function invoke(packet,signal){
    const io=pipes(typeof packet==='string'?packet:JSON.stringify(packet)+'\n',signal);
    const code=await command(io);
    if (code) {
      assert.equal(io.writes.length,0);
      return null;
    }
    const raw=Buffer.concat(io.writes).toString('utf8');
    assert.equal(raw.indexOf('\n'),raw.length-1);
    return JSON.parse(raw);
  }
  const list=()=>invoke({method:'tools/list'});
  const {listing,result:{tools}}=await list();
  const packet=(args=sample,providerCall='first')=>({method:'tools/call',listing,providerCall,
    params:{name:'forecast',arguments:args},link:null,request:{operation:operation(),tool:'mcp__weather__forecast'}});
  function select(item=call(),groups=[group]){
    const response=guest.calls.start(groups);
    const chunk=bytes(full(...(Array.isArray(item)?item:[item])));
    for(const byte of chunk)response.push(Uint8Array.of(byte));
    return response;
  }
  return {guest,api,life,alive,tools,calls,invoke,list,packet,select};
}

test('the native descriptor feeds discovery, with one window field and no app permissions or requests',async()=>{
  const h=await fixture();
  assert.equal(h.calls.length,0);
  assert.deepEqual(Object.keys(h.guest.commands),['weather_mcp']);
  assert.deepEqual(h.tools.map(t=>t.name),['forecast']);
  const {inputSchema:schema,description}=h.tools[0];
  assert.ok(description.startsWith(weather.description));
  assert.deepEqual(schema.properties.city,weather.parameters.properties.city);
  assert.deepEqual(schema.required,weather.parameters.required);
  assert.equal(schema.additionalProperties,false);
  assert.equal(schema.properties.window.type,'integer');
  assert.deepEqual(Object.keys(weather.parameters.properties),['city']);
  const id=randomUUID();
  for(const resume of [undefined,id]){
    const config=desktopShell(id,MODEL,resume,h.guest.config)[5];
    assert.match(config,/\[mcp_servers\.weather\.tools\.forecast\]\napproval_mode = "approve"/);
    assert.doesNotMatch(config,/mcp_servers\.wordcraft|webos weather|Portland|Maine/);
  }
  assert.deepEqual(weatherMcp(null,weather),[]);
  assert.deepEqual(weatherMcp({...h.api,catalog:()=>[{id:'other'}]},weather),[]);
  assert.throws(()=>weatherMcp(h.api,{...weather,id:'other'}));
  assert.throws(()=>appMcp([...weatherMcp(h.api,weather),...weatherMcp(h.api,weather)],()=>true,h.life.signal));
  for(const bad of ['','_weather','weather_', 'a__b','bad.app','a b','1abc','Abc','a'.repeat(65)])assert.throws(()=>qualified(bad,'forecast'));
  for(const bad of ['','_f','a__b','a--b','save_','x'.repeat(55)])assert.throws(()=>qualified('weather',bad));
});

test('one completed call and exact arguments yield one receipt; repeated deliveries and provider IDs fail',async()=>{
  const h=await fixture();
  h.select();
  const packet=h.packet({window:7,city:sample.city});
  const result=await h.invoke(packet);
  assert.deepEqual(result.request,packet.request);
  assert.deepEqual(Object.keys(result).sort(),['request','result']);
  assert.equal(result.result.isError,false);
  const value=JSON.parse(result.result.content[0].text);
  assert.equal(h.calls.length,1);
  assert.deepEqual(value,await desktopRequest(h.api,['weather',sample.city,'--window','7'],h.life.signal));
  assert.equal(await h.invoke(packet),null);
  assert.equal(await h.invoke(h.packet()),null);
  h.select();
  assert.equal(await h.invoke(h.packet()),null);
  h.select(call('two'));
  assert.equal(await h.invoke({...h.packet(sample,'two'),request:packet.request}),null);
  assert.equal(h.calls.length,2);
});

test('unadvertised, partial, mixed and last-window calls are rejected, including malformed metadata',async()=>{
  const h=await fixture();
  const r=h.guest.calls.start([group]);
  for(const data of ['malformed\n\n',stream('response.output_item.added',call()),stream('response.output_text.delta',call()),
    done({...call(),status:'in_progress'}),done({...call(),namespace:'mcp__other'}),
    done({...call(),namespace:'mcp',name:'weather__forecast'}),done({...call(),name:'not_forecast'})]){
    r.push(bytes(data));
    assert.equal(await h.invoke(h.packet()),null);
  }
  h.select(call(),[]);
  assert.equal(await h.invoke(h.packet()),null);
  h.select();
  for (const change of [{providerCall:undefined},{providerCall:''},{providerCall:'unknown'},{providerCall:{}},
    {listing:undefined},{request:{}},{request:{...h.packet().request,tool:'mcp__wordcraft__forecast'}},
    {params:{name:'forecast',arguments:sample,_meta:{callId:'first'}}},
    {params:{name:'forecast',arguments:{city:sample.city,window:8}}},{params:{name:'lookup',arguments:sample}}])
    assert.equal(await h.invoke({...h.packet(),...change}),null);
  const {listing}=await h.list();
  assert.equal(await h.invoke(h.packet()),null);
  assert.equal(await h.invoke({...h.packet(),listing}),null);
  h.select(call('next'));
  assert.equal(await h.invoke(h.packet(sample,'next')),null);
  assert.equal(h.calls.length,0);
  assert.ok(await h.invoke({...h.packet(sample,'next'),listing}));
  assert.equal(h.calls.length,1);
});

test('provider calls and arguments cannot be exchanged across tabs or matched to a neighboring call',async()=>{
  const left=await fixture(),right=await fixture();
  const body={city:'Salem'};
  left.select([call(),call('second',body)]);
  assert.equal(await right.invoke(left.packet()),null);
  right.select(call('second',body));
  assert.equal(await left.invoke(right.packet(body,'second')),null);
  assert.equal(await left.invoke(left.packet(body,'first')),null);
  assert.equal(await left.invoke(left.packet(sample,'second')),null);
  assert.equal(right.calls.length+left.calls.length,0);
  assert.ok(await left.invoke(left.packet(body,'second')));
  assert.ok(await left.invoke(left.packet()));
  assert.equal(right.calls.length,0);
  assert.deepEqual(left.calls.map(x=>x.city),[body.city,sample.city]);
  right.guest.calls.reset();
  assert.equal(await right.invoke(right.packet(body,'second')),null);
});

test('interruption, stale grant and schema rejection never start an unapproved call',async()=>{
  const h=await fixture();
  const signal=AbortSignal.abort();
  h.select().cancel();
  assert.equal(await h.invoke(h.packet()),null);
  h.select(call('stop'));
  assert.equal(await h.invoke(h.packet(sample,'stop'),signal),null);
  assert.equal(await h.invoke(h.packet(sample,'stop')),null);
  h.select(call('old'));
  h.guest.calls.start([group]);
  assert.equal(await h.invoke(h.packet(sample,'old')),null);
  let i=0;
  for (const bad of [{},{city:'a'},{city:'x'.repeat(121)},{city:'Aiea',lat:0},{city:'Aiea',window:'7'},
    {city:'Aiea',window:0},{city:'Aiea',window:3.5},{city:'Aiea',window:2**53}]){
    const id='no'+(++i);
    h.select(call(id,bad));
    assert.equal((await h.invoke(h.packet(bad,id))).result.isError,true);
  }
  h.select(call('blocked'));
  h.alive.now=false;
  assert.equal(await h.invoke(h.packet(sample,'blocked')),null);
  h.alive.now=true;
  h.life.abort();
  assert.equal(await h.invoke(h.packet(sample,'blocked')),null);
  assert.equal(h.calls.length,0);
});

test('unrelated app callbacks receive only the checked operation and no metadata; cancellation discards late output',async()=>{
  for (const cause of ['stop','close','renew','supersede']) {
    const start=Promise.withResolvers(),finish=Promise.withResolvers();
    const tools=[{name:'forecast',inputSchema:weather.parameters,description:'fixture'}];
    const server=appServer(tools,async(...args)=>{
      start.resolve(args);
      await finish.promise;
      return {result:result('late')};
    });
    const h=await fixture([{app:'weather',tools,server}]),args={city:'Salem'},ctl=new AbortController();
    h.select(call('first',args));
    const packet=h.packet(args);
    const reply=h.invoke(packet,ctl.signal);
    const argsSeen=await start.promise;
    assert.equal(argsSeen.length,5);
    assert.deepEqual(argsSeen[4],packet.request);
    assert.ok(Object.isFrozen(argsSeen[4]));
    if (cause==='stop')ctl.abort();
    if (cause==='close')h.life.abort();
    if (cause==='renew')await h.list();
    if (cause==='supersede')h.guest.calls.start([group]);
    assert.equal(argsSeen[3].aborted,true);
    finish.resolve();
    assert.equal(await reply,null);
    assert.equal(await h.invoke(h.packet(args)),null);
  }
});

test('only a successful signed stream offers tools, with no synthetic receipts or extra model requests',async()=>{
  for (const mode of ['ok','denied','bad-type','failed','no-tools','text']) {
    const h=await fixture();
    let sent=0,charged=0;
    const provider=webosCommand({run:randomUUID(),lifetime:h.life.signal,valid:()=>true,appCalls:h.guest.calls,
      progress(){},bill(){charged++;},files:{async request(){return {ticket:'a'.repeat(43)};}},
      send:async()=>{
        sent++;
        const payload=mode==='text'?stream('response.output_text.delta',call()):done(call());
        return new Response(payload+(mode==='failed'?stream('response.failed',{}):completed(call())),{
          status:mode==='denied'?403:200,
          headers:{'content-type':mode==='bad-type'?'text/plain':'text/event-stream'}
        });
      }});
    const request={v:1,thread:randomUUID(),turn:randomUUID(),requestId:randomUUID(),
      body:{model:MODEL,input:[{role:'user',content:'fixture'}],stream:true,store:false,tools:mode==='no-tools'?[]:[group]}};
    assert.equal(await provider(pipes(JSON.stringify(request)+'\n')),0);
    const reply=await h.invoke(h.packet());
    assert.equal(Boolean(reply),mode==='ok',mode);
    assert.equal(h.calls.length,mode==='ok'?1:0);
    assert.equal(charged,1);
    assert.equal(sent,1);
  }
});

test('only the matching final output can confirm streamed identity, arguments and status',async()=>{
  const item=call(),other=call('other');
  const added=(change={})=>stream('response.output_item.added',{...item,arguments:'',status:'in_progress',...change});
  const delta=text=>stream('response.function_call_arguments.delta',null,{item_id:item.id,delta:text});
  const end=(args=item.arguments,extra={})=>stream('response.function_call_arguments.done',null,{item_id:item.id,arguments:args,...extra});
  const body=done(item)+completed(item),parts=delta(item.arguments.slice(0,8))+delta(item.arguments.slice(8));
  for (const change of [{},{name:undefined},{name:undefined,namespace:undefined}]) {
    const h=await fixture();
    const response=h.guest.calls.start([group]);
    response.push(bytes(added(change)+parts+end()+done(item)));
    assert.equal(await h.invoke(h.packet()),null);
    response.push(bytes(completed(item)));
    assert.ok(await h.invoke(h.packet()));
    assert.equal(h.calls.length,1);
  }
  const contradicted=[{id:other.id},{name:'lookup'},{namespace:'mcp__other'},{call_id:other.call_id},{arguments:'{}'}];
  for (const streamBody of [done(item),completed(item),done(item)+completed(),done(item)+completed(item,item),
    done(item)+body,added()+delta('{}')+body,added()+parts+end('{}')+body,
    added({status:'cancelled'})+body,added({status:'failed'})+body,
    added()+parts+end(undefined,{name:'wrong'})+body,
    added({name:undefined})+parts+end(undefined,{name:'wrong'})+body,
    ...[{namespace:'mcp__other'},{call_id:'other'},{name:'other'},{status:'incomplete'}].map(change=>
      added()+stream('response.function_call_arguments.delta',null,{item_id:item.id,delta:item.arguments,...change})+body),
    added()+delta('{"city":')+body,added({name:'fore'})+body,added({call_id:'f'})+body,
    ...contradicted.map(change=>added(change)+body),
    ...contradicted.map(change=>done(item)+completed({...item,...change})),
    done(item)+completed({...item,status:'failed'}),
    done(item)+stream('response.completed',null,{response:{status:'failed',output:[item]}}),
    done(item)+completed(item).replace('event: response.completed','event: response.failed')]) {
    const h=await fixture();
    h.guest.calls.start([group]).push(bytes(streamBody));
    assert.equal(await h.invoke(h.packet()),null);
    assert.equal(h.calls.length,0);
  }
  const h=await fixture();
  const response=h.guest.calls.start([group]);
  response.push(bytes(done(item)));
  h.guest.calls.interrupt('weather');
  response.push(bytes(completed(item)));
  assert.equal(await h.invoke(h.packet()),null);
});

test('a provisional match to another enabled tool cannot authorize either operation',async()=>{
  const tools=['forecast','lookup'].map(name=>({name,inputSchema:weather.parameters,description:'fixture'}));
  const server=appServer(tools,async()=>assert.fail('inconsistent selection dispatched'));
  const h=await fixture([{app:'weather',tools,server}]);
  const selection=h.guest.calls.start([{...group,tools:tools.map(t=>({type:'function',name:t.name}))}]);
  const earlier={...call(),name:'lookup',arguments:''};
  selection.push(bytes(stream('response.output_item.added',earlier)+full(call())));
  assert.equal(await h.invoke(h.packet()),null);
  const second=h.packet();
  second.params.name='lookup';
  second.request.tool='mcp__weather__lookup';
  assert.equal(await h.invoke(second),null);
});

test('the model gets the selected place clock for readings and issues, not the browser clock', async () => {
  async function forecast(timezone,time,issuedAt) {
    const value={app:'weather',window:'7',place:'Test',timezone,
      current:{time,temperatureC:-1},issuedAt,daily:[{date:'2026-12-21',minF:28}],stale:false};
    const copy=structuredClone(value);
    const api={catalog:()=>[{id:'weather'}],weather:async()=>value};
    const [provider]=weatherMcp(api,weather);
    const {result}=await provider.server({method:'tools/call',params:{name:'forecast',arguments:{city:'Test'}}},new AbortController().signal);
    assert.equal(result.isError,false);
    const out=JSON.parse(result.content[0].text);
    assert.deepEqual(copy,value);
    assert.equal(Date.parse(out.current.time),Date.parse(time));
    if (issuedAt) assert.equal(Date.parse(out.issuedAt),Date.parse(issuedAt));
    assert.deepEqual(out.daily,copy.daily);
    assert.equal(out.current.temperatureC,-1);
    return out;
  }
  const me=await forecast('America/New_York','2026-12-20T05:45:00+00:00','2026-12-20T04:34:00Z');
  assert.equal(me.current.time,'2026-12-20T00:45:00-05:00');
  assert.equal(me.issuedAt,'2026-12-19T23:34:00-05:00');
  assert.match(me.current.localTime,/2026-12-20 00:45/);
  const fall=await forecast('America/New_York','2026-11-01T06:30:00Z','2026-11-01T05:30:00Z');
  assert.equal(fall.current.time,'2026-11-01T01:30:00-05:00');
  assert.equal(fall.issuedAt,'2026-11-01T01:30:00-04:00');
  const asia=await forecast('Asia/Kathmandu','2026-12-20T19:13:14.607Z');
  assert.equal(asia.current.time,'2026-12-21T00:58:14.607+05:45');
  assert.equal(asia.issuedAt,undefined);
  const gmt=await forecast('UTC','2026-12-20T00:00:00Z');
  assert.equal(gmt.current.time,'2026-12-20T00:00:00+00:00');
  for(const zone of [undefined,'Wrong/Zone']){
    const fallback=await forecast(zone,'2026-12-20T05:45:00Z');
    assert.equal(fallback.current.time,'2026-12-20T05:45:00Z');
    assert.equal(fallback.current.localTime,undefined);
  }
});

test('a guest reaching a streamed function before final confirmation waits for that exact call once',async()=>{
  for (const lineEnd of ['\n','\r\n']) {
    const h=await fixture(),first=call(),second=call('second',{city:'Salem'});
    const stream=h.guest.calls.start([group],new AbortController().signal);
    const send=event=>stream.push(bytes(event.replaceAll('\r\n',lineEnd)));
    send(done(first)+done(second,1));
    const packet=h.packet();
    const early=h.invoke(packet);
    await new Promise(r=>setImmediate(r));
    assert.equal(h.calls.length,0);
    assert.equal(await h.invoke(h.packet()),null);
    assert.equal(await h.invoke(h.packet({city:'wrong'},'second')),null);
    assert.equal(await h.invoke(h.packet(sample,'unrelated')),null);
    const other=h.invoke(h.packet({city:'Salem'},'second'));
    await new Promise(r=>setImmediate(r));
    assert.equal(h.calls.length,0);
    send(completed(first,second));
    assert.deepEqual((await early)?.request,packet.request);
    assert.equal((await other)?.result.isError,false);
    assert.deepEqual(h.calls.map(c=>c.city),[sample.city,'Salem']);
    assert.equal(await h.invoke(packet),null);
    assert.equal(await h.invoke(h.packet()),null);
  }
});

test('an early call cannot survive a failed, changed, interrupted or superseded stream',async()=>{
  for (const reason of ['disconnect','stop','renew','cancel','interrupt','close','next','reset','invalid','mismatch','denied','truncated','elsewhere','inactive']) {
    const h=await fixture(),t=new AbortController(),command=new AbortController();
    const stream=h.guest.calls.start([group],t.signal);
    stream.push(bytes(done(call())));
    const reply=h.invoke(h.packet(),command.signal);
    await new Promise(r=>setImmediate(r));
    assert.equal(h.calls.length,0);
    if (reason==='disconnect') t.abort();
    if (reason==='stop') command.abort();
    if (reason==='renew') await h.list();
    if (reason==='cancel') stream.cancel();
    if (reason==='interrupt') h.guest.calls.interrupt('weather');
    if (reason==='close') h.life.abort();
    if (reason==='next') h.guest.calls.start([group],new AbortController().signal);
    if (reason==='reset') h.guest.calls.reset();
    if (reason==='invalid') stream.push(bytes('data: {\n\n'));
    if (reason==='mismatch') stream.push(bytes(completed(call('first',{city:'wrong'}))));
    if (reason==='denied') stream.push(bytes('data: {"type":"response.failed"}\n\n'));
    if (reason==='truncated') stream.push(bytes(completed()));
    if (reason==='elsewhere') stream.push(bytes(completed(call('other'))));
    if (reason==='inactive') {h.alive.now=false;stream.push(bytes(completed(call())));}
    assert.equal(await reply,null,reason);
    h.alive.now=true;
    stream.push(bytes(completed(call())));
    assert.equal(await h.invoke(h.packet()),null,reason);
    assert.equal(h.calls.length,0,reason);
  }
});

test('a timed-out guest request cannot execute later or borrow a later response',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const h=await fixture(),stream=h.guest.calls.start([group],new AbortController().signal);
  stream.push(bytes(done(call())));
  const reply=h.invoke(h.packet());
  await new Promise(r=>setImmediate(r));
  t.mock.timers.tick(5001);
  assert.equal(await reply,null);
  stream.push(bytes(completed(call())));
  assert.equal(await h.invoke(h.packet()),null);
  h.select();
  assert.equal(await h.invoke(h.packet()),null);
  assert.equal(h.calls.length,0);
  h.select(call('fresh'));
  assert.ok(await h.invoke(h.packet(sample,'fresh')));
  assert.equal(h.calls.length,1);
});

test('the signed bridge settles early dispatch only after a matching final event, including split streams',async()=>{
  for (const end of ['verified','wrong','truncated','stopped']) {
    const h=await fixture(),sent=Promise.withResolvers(),transport=new AbortController();
    let body,bills=0;
    const handler=webosCommand({run:randomUUID(),lifetime:h.life.signal,valid:()=>true,
      appCalls:h.guest.calls,progress(){},bill(){bills++;},
      files:{async request(){return {ticket:'a'.repeat(43)};}},
      send:async()=>new Response(new ReadableStream({start(controller){
        body=controller;
        controller.enqueue(bytes(done(call())));
      }}),{headers:{'content-type':'text/event-stream'}})});
    const io=pipes(JSON.stringify({v:1,thread:randomUUID(),turn:randomUUID(),requestId:randomUUID(),
      body:{model:MODEL,input:[{role:'user',content:'fixture'}],stream:true,store:false,tools:[group]}})+'\n',transport.signal);
    const first=handler({...io,stdout:new WritableStream({write(line){if (JSON.parse(line).data)sent.resolve();}})});
    await sent.promise;
    const reply=h.invoke(h.packet());
    await new Promise(r=>setImmediate(r));
    assert.equal(h.calls.length,0);
    if(end==='stopped')transport.abort();
    else {
      if(end!=='truncated') {
        const final=bytes(completed(end==='verified'?call():call('other')));
        for (const b of final)body.enqueue(Uint8Array.of(b));
      }
      body.close();
    }
    await first;
    assert.equal(Boolean(await reply),end==='verified',end);
    assert.equal(h.calls.length,Number(end==='verified'));
    assert.equal(bills,1);
    assert.equal(await h.invoke(h.packet()),null);
  }
});

test('only the current visible forecast choices signal a wait to a goal',async()=>{
  const pair=['Portland, Maine, US','Portland, Oregon, US'];
  async function run(labels,mode){
    const choices=Object.freeze(labels);
    const current={labels:mode==='replaced'?Object.freeze([...choices]):choices};
    const api={catalog:()=>[{id:'weather'}],state:()=>({choices:mode==='dismissed'?null:current}),
      weather:async()=>({app:'weather',window:'17',choices,...(mode==='forecast'?{current:{}}:{})})};
    const [provider]=weatherMcp(api,weather);
    const {result}=await provider.server({method:'tools/call',params:{name:'forecast',
      arguments:{city:'Portland'}}},new AbortController().signal);
    assert.equal(result.isError,false);
    assert.ok(!result.content[0].text.includes('awaitUserInput'));
    return result._meta;
  }
  const marker={'ksu.codes/awaitUserInput':'weather-place-v1'};
  assert.deepEqual(await run(pair),marker);
  assert.deepEqual(await run(Array.from({length:15},(_,i)=>'Place '+i)),marker);
  for(const mode of ['replaced','dismissed','forecast'])assert.equal(await run(pair,mode),undefined);
  for(const invalid of [[],['One'],['Same','Same'],['One',null],['One',''],Array.from({length:16},(_,i)=>'Town '+i)])
    assert.equal(await run(invalid),undefined);
});

test('a cancelled or undelivered forecast leaves no buttons from that call',async()=>{
  for(const way of ['before-return','reset','writing','lost-output','new-offer','delivered']){
    const ctl=new AbortController();
    let visible,dismissed=0;
    function offer(){
      const labels=Object.freeze(['Portland, ME','Portland, OR']);
      return {labels,dismiss(){dismissed++;visible=undefined;}};
    }
    const first=offer(),next=offer();
    const api={catalog:()=>[{id:'weather'}],state:()=>({choices:visible}),weather:async()=>{
      visible=first;
      if(way==='before-return')ctl.abort();
      if(way==='reset')h.guest.calls.reset();
      return {app:'weather',window:'7',choices:first.labels};
    }};
    const h=await fixture(weatherMcp(api,weather));
    h.select();
    const io=pipes(JSON.stringify(h.packet())+'\n',ctl.signal);
    io.stdout=new WritableStream({write(bytes){
      const answer=JSON.parse(new TextDecoder().decode(bytes));
      assert.deepEqual(Object.keys(answer).sort(),['request','result']);
      assert.deepEqual(answer.result._meta,{'ksu.codes/awaitUserInput':'weather-place-v1'});
      if(way==='new-offer')visible=next;
      if(way==='lost-output')throw Error('connection closed');
      if(way!=='delivered')ctl.abort();
    }});
    const code=await h.guest.commands.weather_mcp(io);
    assert.equal(code,way==='delivered'?0:1,way);
    ctl.abort();
    h.guest.calls.reset();
    assert.equal(visible,way==='new-offer'?next:way==='delivered'?first:undefined,way);
    assert.equal(dismissed,way==='new-offer'||way==='delivered'?0:1,way);
  }
});

test('a large echoed catalog preserves the exact final command and one use across chunk boundaries',async()=>{
  const item=call(),tools=[group,{type:'namespace',name:'mcp__editor',
    tools:Array.from({length:150},(_,i)=>({type:'function',name:'edit_'+i,
      description:'Résumé 🌱 '.repeat(150),parameters:{type:'object'}}))}];
  const response={id:'r_large',tools};
  const body=stream('response.created',null,{response})+
    stream('response.in_progress',null,{response})+done(item)+
    stream('response.completed',null,{response:{...response,status:'completed',output:[item]}});
  for(const step of [8192,23,65536,body.length*4]) {
    const h=await fixture();
    const flow=h.guest.calls.start([group]);
    const data=bytes(step===8192?body.replaceAll('\r\n','\n'):body);
    for(let i=0;i<data.length;i+=step)flow.push(data.subarray(i,i+step));
    assert.ok(await h.invoke(h.packet()));
    assert.equal(await h.invoke(h.packet()),null);
    assert.equal(h.calls.length,1);
  }
});

test('large response metadata never authorizes an unlisted, incomplete or changed call',async()=>{
  const item=call(),response={status:'completed',tools:[{...group,description:'m'.repeat(200000)}]};
  const finish=output=>stream('response.completed',null,{response:{...response,output}});
  const header=stream('response.created',null,{response});
  const changed={...item,arguments:JSON.stringify({...sample,window:8})};
  for(const [body,offered] of [
    [header+done(item),[group]],
    [header+done(item)+finish([changed]),[group]],
    [header+done(item)+finish([item]),[]],
    [header+done(item)+finish([item,item]),[group]],
    [header+done(item)+finish([item]).replace('event: response.completed','event: response.in_progress'),[group]],
    [header+stream('response.failed',null,{response})+full(item),[group]],
    [header+done({...item,arguments:' '.repeat(65537)+item.arguments})+
      finish([{...item,arguments:' '.repeat(65537)+item.arguments}]),[group]],
  ]) {
    const h=await fixture(),flow=h.guest.calls.start(offered);
    flow.push(bytes(body));
    assert.equal(await h.invoke(h.packet()),null);
    assert.equal(h.calls.length,0);
  }
});

test('the verifier retains the byte limit for the response as a whole',async()=>{
  const h=await fixture(),flow=h.guest.calls.start([group]);
  const block=bytes(':'+ ' '.repeat(65533)+'\n\n');
  assert.equal(block.byteLength,65536);
  for(let i=0;i<512;i++)flow.push(block);
  flow.push(bytes(full(call())));
  assert.equal(await h.invoke(h.packet()),null);
  assert.equal(h.calls.length,0);
});
