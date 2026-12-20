import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {MODEL,webosCommand} from '../bridge.mjs';
import {appMcp} from '../app-mcp.mjs';
import {desktopShell} from '../desktop.mjs';
import {photoMcp,vectorMcp,photoOperands} from '../photocraft-mcp.mjs';

const conversion={file:'/workspace/Pictures/Team Board.png',output:'New Board.png'};
const command='flip_copy',namespace='mcp__photocraft';
const api={catalog:()=>[{id:'files'},{id:'photocraft'}]};
function message(body,signal){
  const output=[];
  return {args:[],signal,output,stdin:new ReadableStream({start(c){
    c.enqueue(Buffer.from(JSON.stringify(body)+'\n'));c.close();
  }}),stdout:new WritableStream({write(chunk){output.push(chunk);}})};
}
test('offer a separate copy only when Files and PhotoCraft are available',()=>{
  assert.deepEqual(photoMcp(api),[]);
  for(const id of ['files','photocraft']){
    assert.deepEqual(photoMcp({catalog:()=>[{id}],flipPhoto(){}}),[]);
  }
});

test('a literal photo request pins both names and the direction',()=>{
  const {file,output}=conversion;
  for(const request of [
    'Flip '+file+' horizontally and save as '+output+'.',
    'Please mirror "'+file+'" horizontally in PhotoCraft and export the result as "'+output+'".',
    'In PhotoCraft, flip horizontally a copy of '+file+' as '+output,
  ])assert.deepEqual(photoOperands(request),{photo:conversion});
  for(const request of [
    'Do not flip '+file+' horizontally and save as '+output,
    'Flip '+file+' vertically and save as '+output,
    'Flip '+file+' horizontally and save as '+output+' or Other.png',
    'Flip '+file+' horizontally and save as /workspace/New.png',
    'Flip '+file+' horizontally and replace the original',
    'Flip '+file+' horizontally as '+output+' and email it',
  ])assert.deepEqual(photoOperands(request),{});
});

test('one authenticated horizontal flip, no command replay, no raw account errors or generic shell arguments',async()=>{
  const lifetime=new AbortController(),{signal}=lifetime;
  const calls=[];
  const providers=photoMcp({...api,async flipPhoto(file,output,cancel,request){
    cancel.throwIfAborted();
    assert.ok(Object.isFrozen(request));
    calls.push({file,output,request});
    if(calls.length>1)throw new Error('private details');
    return {path:'/workspace/Pictures/New Board.png',format:'png',width:96,height:64,bytes:715};
  }});
  const guest=appMcp(providers,()=>true,signal);
  const config=desktopShell(randomUUID(),MODEL,undefined,guest.config)[5];
  assert.match(config,/flip_copy/);
  assert.match(config,/\[mcp_servers.photocraft.tools.flip_copy\]/);
  const invoke=async packet=>{
    const io=message(packet,signal),code=await guest.commands.photocraft_mcp(io);
    if(code){assert.equal(io.output.length,0);return null;}
    return JSON.parse(Buffer.concat(io.output).toString());
  };
  const {listing,result}=await invoke({method:'tools/list'});
  assert.deepEqual(result.tools.map(t=>t.name),[command]);
  const tools=[{type:'namespace',name:namespace,tools:result.tools.map(t=>
    ({type:'function',name:t.name,description:t.description,parameters:t.inputSchema}))}];
  let reply;
  const relay=webosCommand({run:randomUUID(),lifetime:signal,valid:()=>true,appCalls:guest.calls,
    model(){},progress(){},bill(){},files:{async request(){return {ticket:'a'.repeat(43)};}},send:async()=>reply});
  const thread=randomUUID();
  async function choose(args){
    const call_id='call_'+randomUUID(),operation='op_'+randomUUID().replaceAll('-','');
    const item={type:'function_call',id:'fc_'+randomUUID(),namespace,name:command,call_id,arguments:JSON.stringify(args)};
    const events=[{type:'response.output_item.done',output_index:0,item},
      {type:'response.completed',response:{status:'completed',output:[item]}}];
    reply=new Response(events.map(e=>'event: '+e.type+'\ndata: '+JSON.stringify(e)+'\n\n').join(''),
      {headers:{'content-type':'text/event-stream'}});
    const body={v:1,thread,turn:randomUUID(),requestId:randomUUID(),body:{model:MODEL,
      input:[{type:'message',id:randomUUID(),role:'user',content:[{type:'input_text',text:'Flip /workspace/Pictures/Team Board.png horizontally and save as New Board.png.'}]}],
      stream:true,store:false,tools}};
    assert.equal(await relay(message(body,signal)),0);
    return {method:'tools/call',listing,providerCall:call_id,params:{name:command,arguments:args},
      request:{operation,tool:namespace+'__'+command},link:null};
  }
  const first=await choose(conversion);
  assert.equal((await providers[0].server(first,signal)).result.isError,true);
  assert.equal(calls.length,0);
  const committed=await invoke(first);
  assert.deepEqual(JSON.parse(committed.result.content[0].text),
    {path:'/workspace/Pictures/New Board.png',format:'png',width:96,height:64,bytes:715});
  assert.deepEqual(calls,[{...conversion,request:first.request}]);
  assert.equal(await invoke(first),null);
  for(const bad of [{...conversion,args:['-version']},{file:conversion.file},{...conversion,output:5}]){
    assert.equal((await invoke(await choose(bad))).result.isError,true);
  }
  assert.equal(calls.length,1);
  const uncertain=await invoke(await choose(conversion));
  assert.equal(uncertain.result.isError,true);
  assert.doesNotMatch(JSON.stringify(uncertain),/private details/);
  assert.match(uncertain.result.content[0].text,/check files/i);
  assert.equal(calls.length,2);
  lifetime.abort();
});

test('the two flip_copy tools require different file types and exact namespaces',async()=>{
  const args={file:'/workspace/Pictures/Signal.svg',output:'Signal East.svg'};
  const prompt='Flip '+args.file+' horizontally, then export a copy as "'+args.output+'". Keep the original unchanged.';
  assert.deepEqual(photoOperands(prompt),{vector:args});
  for(const text of ['In PhotoCraft, '+prompt,prompt.replace('East.svg','East.png'),
    prompt.replace('horizontally','vertically'),prompt+' Then do it again.']){
    assert.deepEqual(photoOperands(text),{});
  }
  const lifetime=new AbortController(),{signal}=lifetime;
  const client={catalog:()=>['files','photocraft','vectorcraft'].map(id=>({id})),
    flipPhoto:()=>assert.fail('Wrong editor'),flipVector:()=>assert.fail('Wrong identity')};
  const [photo]=photoMcp(client),[vector]=vectorMcp(client);
  const config=appMcp([photo,vector],()=>true,signal).config.join('\n');
  assert.ok(config.includes('[mcp_servers.vectorcraft.tools.flip_copy]'));
  assert.ok(config.includes('[mcp_servers.photocraft.tools.flip_copy]'));
  for(const [to,other] of [[photo,vector],[vector,photo]]) {
    const reply=await to.server({method:'tools/call',params:{name:'flip_copy',arguments:args},
      request:{operation:'op_'+'a'.repeat(32),tool:'mcp__'+other.app+'__flip_copy'}},signal);
    assert.equal(reply.result.isError,true);
  }
  lifetime.abort();
});
