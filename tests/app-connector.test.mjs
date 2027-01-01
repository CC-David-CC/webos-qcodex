import test from 'node:test';
import assert from 'node:assert/strict';
import {appConnector} from '../app-connector.mjs';
import {appServer,result} from '../app-mcp.mjs';
import {desktopShell} from '../desktop.mjs';

const names=['wordcraft','gridcraft','deckcraft','pdfcraft'];
const tools=[{name:'inspect',description:'Inspect the linked file.',
  inputSchema:{type:'object',properties:{},additionalProperties:false}}];

function terminal(account,workspace,id,{items=names,schema=tools,handle,rows,warnings}={}) {
  const life=new AbortController(),invoked=[];
  const providers=items.map(app=>({app,tools:schema,server:appServer(schema,async(name,args,link,signal)=>{
    const target={workspace,id,app};
    invoked.push(target);
    if(handle)await handle(signal);
    return {result:result(rows?{...target,warnings:rows}:target)};
  })}));
  const desktop={catalog:()=>items.map(app=>({id:app,name:app.toUpperCase()}))};
  const port=appConnector(account).connect({providers,desktop,alive:()=>true,signal:life.signal,warnings});
  async function send(app,packet) {
    const chunks=[];
    const io={args:[],signal:new AbortController().signal,
      stdin:new ReadableStream({start(ctrl){
        ctrl.enqueue(new TextEncoder().encode(JSON.stringify(packet)+'\n'));
        ctrl.close();
      }}),stdout:new WritableStream({write(chunk){chunks.push(chunk);}})};
    const status=await port.commands[app+'_mcp'](io);
    if(status) {
      assert.equal(chunks.length,0);
      return null;
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }
  async function plan(app,callId='same',operation='a') {
    const {listing}=await send(app,{method:'tools/list'});
    const namespace='mcp__'+app,name='inspect';
    const stream=port.calls.start([{type:'namespace',name:namespace,tools:[{type:'function',name}]}]);
    const item={type:'function_call',namespace,name,id:'fc_'+callId,call_id:callId,arguments:'{}'};
    for(const [type,extra] of [
      ['response.output_item.done',{output_index:0,item}],
      ['response.completed',{response:{status:'completed',output:[item]}}],
    ])stream.push(new TextEncoder().encode('event: '+type+'\ndata: '+JSON.stringify({type,...extra})+'\n\n'));
    return {method:'tools/call',params:{name,arguments:{}},providerCall:callId,listing,link:null,
      request:{operation:'op_'+operation.repeat(32),tool:namespace+'__'+name}};
  }
  return {port,invoked,life,plan,send};
}

test('four terminals in two workspaces share a menu and retain independent receipts and targets',async()=>{
  const account={};
  const group=names.map((_,i)=>terminal(account,Math.floor(i/2),i));
  const packets=await Promise.all(group.map((t,i)=>t.plan(names[i])));
  assert.equal(new Set(group.map(t=>t.port.config)).size,1);
  assert.equal(new Set(packets.map(p=>p.listing)).size,4);
  assert.equal(new Set(group.map(t=>t.port.calls)).size,4);
  const replies=await Promise.all(group.map((t,i)=>t.send(names[i],packets[i])));
  for(const [i,t] of group.entries()) {
    const expected={workspace:Math.floor(i/2),id:i,app:names[i]};
    assert.deepEqual(JSON.parse(replies[i].result.content[0].text),expected);
    assert.deepEqual(t.invoked,[expected]);
    assert.equal(await t.send(names[i],packets[i]),null);
    t.life.abort();
  }
});

test('two terminals cannot exchange a listing, even for the same namespace and call ID',async()=>{
  const session={},a=terminal(session,0,1),b=terminal(session,1,2);
  const left=await a.plan('wordcraft'),right=await b.plan('wordcraft');
  assert.equal(await b.send('wordcraft',left),null);
  assert.deepEqual(b.invoked,[]);
  assert.ok(await a.send('wordcraft',left));
  assert.ok(await b.send('wordcraft',right));
  assert.deepEqual(b.invoked,[{workspace:1,id:2,app:'wordcraft'}]);
  a.life.abort();
  b.life.abort();
});

test('closing a terminal interrupts only its own work and the last close retires the menu',async()=>{
  const session={},begun=Promise.withResolvers();
  const a=terminal(session,0,1,{handle:async signal=>{
    begun.resolve();
    await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
    signal.throwIfAborted();
  }});
  const b=terminal(session,0,2);
  const left=await a.plan('deckcraft'),right=await b.plan('pdfcraft');
  const action=a.send('deckcraft',left);
  await begun.promise;
  a.life.abort();
  assert.equal(await action,null);
  assert.equal(await a.send('deckcraft',{method:'tools/list'}),null);
  assert.ok(await b.send('pdfcraft',right));
  const c=terminal(session,0,3);
  assert.equal(c.port.config,b.port.config);
  b.life.abort();
  c.life.abort();
  const d=terminal(session,0,4);
  assert.notEqual(d.port.config,b.port.config);
  d.life.abort();
});

test('new login, different visibility or a changed schema never reuse the old catalog',async()=>{
  const current={},other={};
  assert.equal(appConnector(current),appConnector(current));
  assert.notEqual(appConnector(other),appConnector(current));
  assert.throws(()=>appConnector(undefined));
  const a=terminal(current,0,1),b=terminal(other,0,1);
  const c=terminal(current,1,2,{items:['wordcraft']});
  const d=terminal(current,0,3,{schema:[{...tools[0],description:'Different documentation.'}]});
  for(const t of [b,c,d])assert.notEqual(t.port.config,a.port.config);
  assert.equal(c.port.commands.gridcraft_mcp,undefined);
  assert.equal(c.port.config.some(line=>line.includes('gridcraft')),false);
  assert.ok(Object.isFrozen(a.port.config));
  assert.doesNotMatch(a.port.config.join('\n'),/command =|args =|127\.0\.0\.1:[2-9]/);
  for(const t of [a,b,c,d])t.life.abort();
});

test('compact config preserves desktop instructions and only names pinned tools',()=>{
  const signal=new AbortController();
  const providers=[['files','convert_audio'],['photocraft','doc_inspect']].map(([app,name])=>
    ({app,tools:[{...tools[0],name}],server(){}}));
  const {config}=appConnector({}).connect({providers,alive:()=>true,signal:signal.signal});
  assert.deepEqual(config.filter(line=>line.startsWith('enabled_tools')),
    ['enabled_tools = ["convert_audio"]','enabled_tools = ["doc_inspect"]']);
  const profile=lines=>desktopShell(undefined,undefined,undefined,lines).at(-1).split('\n')[0];
  const old=providers.flatMap(({app,tools})=>['[mcp_servers.'+app+']',
    '[mcp_servers.'+app+'.tools.'+tools[0].name+']\napproval_mode = "approve"']);
  assert.equal(profile(old),profile(config));
  assert.notEqual(profile(config),profile([]));
  signal.abort();
});

test('only the requesting terminal gets its own warnings, once, after a successful delivery',async()=>{
  const account={},a=[],b=[],rows=['Drive starts at zero','The supply cannot absorb 18.39 µJ'];
  const left=terminal(account,0,1,{items:['solidcraft'],rows,warnings:g=>a.push(g)});
  const right=terminal(account,0,2,{items:['solidcraft'],rows:['Other design'],warnings:g=>b.push(g)});
  const packet=await left.plan('solidcraft'),other=await right.plan('solidcraft');
  assert.equal(await right.send('solidcraft',packet),null);
  assert.deepEqual(b,[]);
  assert.deepEqual(a,[]);
  const answer=await left.send('solidcraft',packet);
  assert.equal(answer.result.isError,false);
  assert.deepEqual(JSON.parse(answer.result.content[0].text).warnings,rows);
  assert.deepEqual(a,[{name:'SolidCraft',items:rows,more:0}]);
  assert.deepEqual(b,[]);
  assert.equal(await left.send('solidcraft',packet),null);
  assert.equal(a.length,1);
  assert.ok(await right.send('solidcraft',other));
  assert.deepEqual(b,[{name:'SolidCraft',items:['Other design'],more:0}]);
  left.life.abort();
  right.life.abort();
});

test('a detached warning panel never turns a successful edit into a failed operation',async()=>{
  const w=terminal({},0,1,{rows:['Review the range'],warnings:()=>{throw Error('detached');}});
  const reply=await w.send('gridcraft',await w.plan('gridcraft'));
  assert.equal(reply.result.isError,false);
  assert.equal(w.invoked.length,1);
  w.life.abort();
});
