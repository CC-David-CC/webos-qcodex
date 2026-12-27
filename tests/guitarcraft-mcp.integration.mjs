import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {guitarcraftMcp} from '../guitarcraft-mcp.mjs';
import {appMcp,result} from '../app-mcp.mjs';
import {MODEL,webosCommand} from '../bridge.mjs';
import {desktopShell} from '../desktop.mjs';
import {fileAnswers} from '../files-mcp.mjs';
import native from '../../guitarcraft/webos/native-catalog.json' with {type:'json'};

const namespace='mcp__guitarcraft',output='/workspace/Study.gp';
const payload=answer=>JSON.parse(answer.content[0].text);
function channel(packet,signal){
  const writes=[];
  return {args:[],signal,writes,stdin:new ReadableStream({start(c){
    c.enqueue(Buffer.from(JSON.stringify(packet)+'\n'));c.close();
  }}),stdout:new WritableStream({write(chunk){writes.push(chunk);}})};
}

async function harness(t){
  const controller=new AbortController(),{signal}=controller;
  t.after(()=>controller.abort());
  const state={linked:null},edits=[];
  const attach=path=>{
    state.linked={app:'guitarcraft',window:'18',link:randomUUID(),path:path?.slice(11)??'Untitled',sharedView:true};
    return {app:'guitarcraft',window:'18',status:'Ready',linked:true,path};
  };
  const api={
    state:()=>state,catalog:()=>[{id:'guitarcraft'}],
    async newGuitarcraft(){return attach();},
    async openDocument(path){return attach(path);},
    async guitarcraft(link,name,args,active,request){
      assert.equal(link,state.linked.link);
      assert.equal(request.tool,namespace+'__'+name);
      assert.ok(Object.isFrozen(request));
      active.throwIfAborted();
      if(name==='score_info')return result({input:state.linked.path==='Untitled'?'@current':output,tracks:[]});
      edits.push([name,args]);
      const receipt={path:args.output,bytes:1240,sha256:'2'.repeat(64),acceptedRevision:randomUUID()+'.1'};
      if(name==='convert')return result({...receipt,linkedScoreUnchanged:true});
      state.linked=null;
      return {...result(receipt),status:'saved',savedPath:args.output.slice(11)};
    },
  };
  const answers=fileAnswers(api,{submittedInput:()=>()=>true},signal);
  const providers=guitarcraftMcp(api,answers);
  const guest=appMcp(providers,()=>true,signal);
  const send=async(packet,active=signal)=>{
    const pipe=channel(packet,active);
    const code=await guest.commands.guitarcraft_mcp(pipe);
    if(code){assert.equal(pipe.writes.length,0);return null;}
    return JSON.parse(Buffer.concat(pipe.writes).toString());
  };
  const {result:menu,listing}=await send({method:'tools/list'});
  const tools=[{type:'namespace',name:namespace,tools:menu.tools.map(t=>
    ({type:'function',name:t.name,description:t.description,parameters:t.inputSchema}))}];
  let response,link=null;
  const thread=randomUUID();
  const relay=webosCommand({run:randomUUID(),lifetime:signal,valid:()=>true,appCalls:guest.calls,
    choice:answers.begin,model(){},progress(){},bill(){},
    files:{async request(){return {ticket:'x'.repeat(43)};}},send:async()=>response});
  async function select(name,args={}){
    const id=randomUUID(),call_id='call_'+id,operation='op_'+id.replaceAll('-','');
    const item={type:'function_call',id:'fc_'+id,namespace,name,call_id,arguments:JSON.stringify(args)};
    const events=[{type:'response.output_item.done',output_index:0,item},
      {type:'response.completed',response:{status:'completed',output:[item]}}];
    response=new Response(events.map(e=>'event: '+e.type+'\ndata: '+JSON.stringify(e)+'\n\n').join(''),
      {headers:{'content-type':'text/event-stream'}});
    const body={v:1,thread,turn:randomUUID(),requestId:randomUUID(),body:{model:MODEL,stream:true,store:false,
      input:[{type:'message',id:randomUUID(),role:'user',content:[{type:'input_text',text:'GuitarCraft study'}]}],tools}};
    assert.equal(await relay(channel(body,signal)),0);
    return {method:'tools/call',listing,providerCall:call_id,params:{name,arguments:args},
      request:{operation,tool:namespace+'__'+name},link};
  }
  async function call(name,args){
    const packet=await select(name,args);
    const answer=await send(packet);
    assert.ok(answer,name);
    assert.deepEqual(answer.request,packet.request);
    if(Object.hasOwn(answer,'link'))link=answer.link;
    return answer.result;
  }
  return {api,answers,call,select,send,state,attach,edits,menu,guest};
}

test('the guest offers every native function and two window controls in fresh and resumed sessions',async t=>{
  const h=await harness(t);
  assert.equal(h.menu.tools.length,native.tools.length+2);
  for(const entry of native.tools)
    assert.deepEqual(h.menu.tools.find(t=>t.name===entry.name).inputSchema,entry.inputSchema);
  assert.deepEqual(payload(await h.call('list_commands')),native.commands);
  for(const resume of [undefined,randomUUID()]){
    const config=desktopShell(randomUUID(),MODEL,resume,h.guest.config)[5];
    assert.match(config,/mcp__guitarcraft.*new_score.*open_score.*song.update.*Study.pdf/);
    for(const {name} of h.menu.tools)assert.ok(config.includes('[mcp_servers.guitarcraft.tools.'+name+']'));
  }
  assert.deepEqual(guitarcraftMcp({...h.api,catalog:()=>[]},h.answers),[]);
  assert.deepEqual(guitarcraftMcp({...h.api,newGuitarcraft:null},h.answers),[]);
});

test('create, inspect, save, relink, export and transpose through the authenticated guest route',async t=>{
  const h=await harness(t);
  assert.equal(payload(await h.call('new_score')).input,'@current');
  assert.equal(payload(await h.call('score_info',{path:'@current'})).input,'@current');
  const saved=await h.call('edit',{input:'@current',output,steps:[{command:'song.update',args:{tempo:96}}]});
  assert.equal(payload(saved).path,output);
  assert.equal(h.state.linked,null);
  assert.equal(payload(await h.call('open_score',{path:output})).input,output);
  assert.equal(payload(await h.call('convert',{input:output,output:'/workspace/Study.pdf'})).linkedScoreUnchanged,true);
  assert.equal(h.state.linked.path,'Study.gp');
  assert.equal(payload(await h.call('transpose',{input:output,output:'/workspace/Copy.gp',semitones:1})).path,'/workspace/Copy.gp');
  assert.equal(h.state.linked,null);
  assert.deepEqual(h.edits.map(e=>e[0]),['edit','convert','transpose']);
});

test('cancellation, stale links, unsafe paths and spoofed or replayed calls cannot acquire a writer',async t=>{
  const h=await harness(t);
  assert.ok((await h.call('open_score',{path:'/workspace/../lost.gp'})).isError);
  assert.equal(h.state.linked,null);
  await h.call('new_score');
  const args={input:'@current',output,steps:[{command:'bar.append'}]};
  assert.ok((await h.call('edit',{...args,input:'/workspace/Other.gp'})).isError);
  assert.ok((await h.call('edit',{...args,output:'/workspace/../escape.gp'})).isError);
  const packet=await h.select('edit',args);
  assert.equal(await h.send({...packet,params:{name:'edit',arguments:{...args,output:'/workspace/Wrong.gp'}}}),null);
  const canceled=await h.select('edit',args);
  assert.equal(await h.send(canceled,AbortSignal.abort()),null);
  h.attach('/workspace/Another.gp');
  assert.ok((await h.call('edit',args)).isError);
  assert.equal(h.edits.length,0);
  const second=await harness(t);
  await second.call('new_score');
  const once=await second.select('edit',args);
  assert.equal((await second.send(once)).result.isError,false);
  assert.equal(await second.send(once),null);
  assert.equal(second.edits.length,1);
  assert.equal(h.edits.length,0);
});
