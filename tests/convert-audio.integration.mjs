import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {descriptor as audioTool,audioFailure} from '../../files/src/convert-audio.mjs';
import {descriptor as documentTool} from '../../files/src/open-document.mjs';
import {MODEL,webosCommand} from '../bridge.mjs';
import {appMcp} from '../app-mcp.mjs';
import {desktopShell} from '../desktop.mjs';
import {filesMcp} from '../files-mcp.mjs';

const conversion={file:'/workspace/Audio/Meeting.wav',output:'Meeting.flac'};
const command='convert_audio',namespace='mcp__files';
const api={catalog:()=>[{id:'files'}],openDocument:()=>assert.fail('Unexpected open')};
const options={audioTool,audioFailure};
function message(body,signal){
  const output=[];
  return {args:[],signal,output,stdin:new ReadableStream({start(c){
    c.enqueue(Buffer.from(JSON.stringify(body)+'\n'));c.close();
  }}),stdout:new WritableStream({write(chunk){output.push(chunk);}})};
}
test('a previous Desktop keeps Files opens without advertising conversion',()=>{
  const signal=new AbortController().signal;
  const guest=appMcp(filesMcp(api,documentTool,null,options),()=>true,signal);
  assert.deepEqual(guest.config.filter(x=>x.startsWith('[mcp_servers.files.tools.')).length,1);
  const text=desktopShell(randomUUID(),MODEL,undefined,guest.config)[5];
  assert.match(text,/open_document/);
  assert.doesNotMatch(text,/convert_audio/);
});

test('one authenticated conversion, no command replay, no raw account errors or generic shell arguments',async()=>{
  const lifetime=new AbortController(),{signal}=lifetime;
  const calls=[];
  const providers=filesMcp({...api,async convertAudio(file,output,cancel,request){
    cancel.throwIfAborted();
    assert.ok(Object.isFrozen(request));
    calls.push({file,output,request});
    if(calls.length>1)throw new Error('private details');
    return {path:'/workspace/Audio/Meeting.flac',format:'flac',durationSeconds:2,bytes:1024};
  }},documentTool,null,options);
  const guest=appMcp(providers,()=>true,signal);
  const config=desktopShell(randomUUID(),MODEL,undefined,guest.config)[5];
  assert.match(config,/convert_audio/);
  assert.match(config,/\[mcp_servers.files.tools.convert_audio\]/);
  const invoke=async packet=>{
    const io=message(packet,signal),code=await guest.commands.files_mcp(io);
    if(code){assert.equal(io.output.length,0);return null;}
    return JSON.parse(Buffer.concat(io.output).toString());
  };
  const {listing,result}=await invoke({method:'tools/list'});
  assert.deepEqual(result.tools.map(t=>t.name),['open_document',command]);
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
      input:[{type:'message',id:randomUUID(),role:'user',content:[{type:'input_text',text:'Convert my recording to FLAC.'}]}],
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
    {path:'/workspace/Audio/Meeting.flac',format:'flac',durationSeconds:2,bytes:1024});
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
