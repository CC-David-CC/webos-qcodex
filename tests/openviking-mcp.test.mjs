import test from 'node:test';
import assert from 'node:assert/strict';
import {appConnector} from '../app-connector.mjs';
import {openvikingMcp} from '../openviking-mcp.mjs';

const names=['list','read','find','search','grep','write','remember','forget'];
const descriptor={version:1,tools:names.map(name=>({name,description:name,inputSchema:{
  type:'object',properties:{query:{type:'string',maxLength:360}},additionalProperties:false,
  required:name==='find'?['query']:[]
}}))};

function make(handle,account={}) {
  const life=new AbortController(), run=crypto.randomUUID(), calls=[];
  let active=true;
  const alive=()=>active;
  const files={async request(method,body){
    calls.push({method,body});
    const reply={action:body.action,tool:body.tool,result:{isError:false,content:[{type:'text',text:'fixture'}]}};
    return handle?await handle(reply,()=>{active=false;}):reply;
  }};
  const providers=openvikingMcp(descriptor,files,run,alive);
  const port=appConnector(account).connect({providers,alive,signal:life.signal,desktop:{catalog:()=>[]}});
  async function send(data) {
    const chunks=[];
    const io={args:[],signal:life.signal,
      stdin:new ReadableStream({start(c){
        c.enqueue(new TextEncoder().encode(JSON.stringify(data)+'\n'));c.close();
      }}),stdout:new WritableStream({write(chunk){chunks.push(chunk);}})};
    return await port.commands.openviking_mcp(io)?null:JSON.parse(Buffer.concat(chunks).toString());
  }
  async function plan(query='museum') {
    const {listing}=await send({method:'tools/list'});
    const name='find',namespace='mcp__openviking',args={query};
    const stream=port.calls.start([{type:'namespace',name:namespace,tools:[{type:'function',name}]}]);
    const item={type:'function_call',namespace,name,id:'fc_x',call_id:'call_x',arguments:JSON.stringify(args)};
    for(const [type,extra] of [['response.output_item.done',{output_index:0,item}],
      ['response.completed',{response:{status:'completed',output:[item]}}]])
      stream.push(new TextEncoder().encode('event: '+type+'\ndata: '+JSON.stringify({type,...extra})+'\n\n'));
    return {method:'tools/call',params:{name,arguments:args},link:null,providerCall:item.call_id,listing,
      request:{tool:namespace+'__find',operation:'op_'+'a'.repeat(32)}};
  }
  return {plan,send,run,calls,port,life};
}

test('memory is absent without the signed version and complete, scoped menu',()=>{
  const files={request(){}};
  for(const d of [undefined,{}, {...descriptor,version:2},{...descriptor,tools:descriptor.tools.slice(1)},
    {...descriptor,tools:descriptor.tools.map(t=>t.name==='write'?{...t,name:'set_acl'}:t)}])
    assert.deepEqual(openvikingMcp(d,files,'run',()=>true),[]);
});

test('the terminal owns one confirmed command, without a user selector or file link',async()=>{
  const t=make(), command=await t.plan();
  const spoofed=structuredClone(command);
  spoofed.params.arguments.query='elsewhere';
  assert.equal(await t.send(spoofed),null);
  assert.equal((await t.send(command)).result.content[0].text,'fixture');
  assert.equal(await t.send(command),null);
  assert.deepEqual(t.calls,[{method:'openviking',body:{resource:'qcodex',run:t.run,
    action:command.request.operation,tool:'find',arguments:{query:'museum'}}}]);
  t.life.abort();
});

test('sibling terminals may reuse the same provider call ID but cannot swap listings',async()=>{
  const user={}, a=make(null,user), b=make(null,user);
  const left=await a.plan(),right=await b.plan();
  assert.equal(await b.send(left),null);
  assert.equal(await a.send(right),null);
  assert.equal((await a.send(left)).result.isError,false);
  assert.equal((await b.send(right)).result.isError,false);
  assert.notEqual(a.calls[0].body.run,b.calls[0].body.run);
  a.life.abort();b.life.abort();
});

test('stale account and mismatched replies cannot expose text or cause a retry',async()=>{
  for(const handle of [(value,expire)=>{expire();return value;},value=>({...value,action:'wrong'}),
    value=>({...value,tool:'write'}),()=>{throw Error('sensitive fixture');}]) {
    const t=make(handle);
    const reply=await t.send(await t.plan());
    assert.ok(!reply||reply.result.isError);
    assert.ok(!JSON.stringify(reply).includes('fixture'));
    assert.equal(t.calls.length,1);
    t.life.abort();
  }
});

test('oversized queries and document links never reach the account',async()=>{
  for (const [q,link] of [['x'.repeat(361),null],['valid',{document:1}]]) {
    const t=make();
    const packet=await t.plan(q);
    const reply=await t.send({...packet,link});
    assert.ok(!reply||reply.result.isError);
    assert.equal(t.calls.length,0);
    t.life.abort();
  }
});

test('the published limit counts code points and an oversized note never reaches the service',async()=>{
  for(const end of ['x','🪐']) {
    const text='x'.repeat(359)+end, t=make(), other=make();
    const menu=await t.send({method:'tools/list'});
    assert.equal(menu.result.tools.find(t=>t.name==='find').inputSchema.properties.query.maxLength,360);
    assert.equal((await t.send(await t.plan(text))).result.isError,false);
    assert.equal(t.calls[0].body.arguments.query,text);
    const refused=(await other.send(await other.plan(text+'x'))).result;
    assert.equal(refused.isError,true);
    assert.match(refused.content[0].text,/360 characters/);
    assert.equal(other.calls.length,0);
    t.life.abort();other.life.abort();
  }
});
