import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {MODEL,webosCommand} from '../bridge.mjs';
import {appMcp} from '../app-mcp.mjs';
import {desktopShell} from '../desktop.mjs';
import {photoMcp,vectorMcp,photoOperands} from '../photocraft-mcp.mjs';
import {fileAnswers} from '../files-mcp.mjs';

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
  assert.match(config,/call the matching flip_copy FIRST/);
  assert.match(config,/Skip the shell/);
  assert.match(config,/verified|verifies/);
  assert.match(config,/path, width and height/);
  assert.match(config,/Never overwrite or retry automatically/);
  assert.doesNotMatch(desktopShell(randomUUID(),MODEL,undefined,[])[5],/flip_copy FIRST/);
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

test('horizontal copy goals accept a named copy and reporting instructions without changing either name',()=>{
  for(const [editor,key,ext] of [['PhotoCraft','photo','png'],['VectorCraft','vector','svg']]){
    const file='/workspace/Documents/Flag.'+ext, output='FlagCopy.'+ext;
    const start='In '+editor+' mirror '+file+' horizontally';
    const named=start+' into a new copy named '+output;
    const instructions='. Keep the source unchanged. Use the editor tools and report the saved name and image dimensions. Leave the result open.';
    for(const ask of [
      named+ ' in the same folder'+instructions,
      named+'. Keep the original intact.',
      start+' and save a copy named '+output+'. Leave the copy open.',
      'Please flip horizontally "'+file+'" to a copy called "'+output+'". Report the dimensions.',
      'Mirror "'+file+'" horizontally and export the copy as "'+output+'". Do not change the source.',
      named+' in the original folder. Keep the source file untouched. Report the saved filename and dimensions.',
    ])assert.deepEqual(photoOperands(ask),{[key]:{file,output}},ask);
    for(const text of [
      named+' or Other.'+ext, named+' in a different folder', named+' and send it',
      named+'. Keep the source unchanged unless specified.', named+'. Leave the result open and delete its source.',
      named+'. Report the saved name and dimensions. Then upload everything.',
      named.replace('horizontally','vertically'), named.replace('horizontally','diagonally'),
      named.replace('horizontally','horizontally and vertically'),named.replace('horizontally',''),
      'Do not '+named, named+'. Wait for confirmation.', named+'. '+instructions+'\n'+named,
      named.replace(output,'/workspace/Documents/'+output), named.replace(output,'folder/'+output),
      named.replace(output,'FlagCopy.'+(ext==='png'?'svg':'png')),
      named.replace(output,'"'+output), named.replace(file,'/workspace/'+file),
      named.replace(editor,editor==='PhotoCraft'?'VectorCraft':'PhotoCraft'),
      named+instructions+' Or use Another.'+ext, named+'. Do not save the copy.'
    ])assert.deepEqual(photoOperands(text),{},text);
  }
});
test('the exact copy request stays bound to the current signed goal or ordinary input',t=>{
  const thread=randomUUID(),turn=randomUUID(),file='/workspace/Images/Two Blocks.svg',output='Flipped Blocks.svg';
  const ask='Mirror "'+file+'" horizontally into a new copy named "'+output+'" in the same folder. Leave the result open.';
  for(const kind of ['goal','text','missing']){
    const lifetime=new AbortController(),signal=lifetime.signal,checks=[];
    t.after(()=>lifetime.abort());
    const last={type:'message',role:'user',id:randomUUID(),content:[{type:'input_text',text:kind==='text'?ask:'Context'}]};
    const objective=kind==='text'?undefined:{id:randomUUID(),output:ask};
    const history={submittedInput(){return {intent(t,u,text,id,o){
      checks.push([t,u,text,id,o]);return kind==='missing'?false:kind;
    }}}};
    const files=fileAnswers({beginFileInput(){return {verify(s){assert.equal(s,signal)}}}},history,signal);
    files.submitted();
    const pick=files.begin(last,thread,turn,objective);
    assert.deepEqual(pick.vector,{file,output});
    const target=pick.limit.check(signal);
    assert.deepEqual(target,kind==='missing'?undefined:kind==='text'?{vector:{file,output}}:{ordinary:true});
    assert.deepEqual(checks,[[thread,turn,last.content[0].text,last.id,objective]]);
    lifetime.abort();
    assert.equal(pick.limit.check,undefined);
  }
});

test('the first-call and completion instructions follow the available artwork servers',()=>{
  for(const choice of [[],['photocraft'],['vectorcraft'],['photocraft','vectorcraft']]){
    const config=desktopShell(randomUUID(),MODEL,undefined,choice.map(id=>'[mcp_servers.'+id+']'))[5];
    const guidance=JSON.parse(config.split('\n')[0].slice('developer_instructions = '.length));
    assert.equal(guidance.split('call the matching flip_copy FIRST').length,choice.length?2:1);
    for(const app of ['photocraft','vectorcraft'])
      assert.equal(guidance.includes('mcp__'+app+', function flip_copy'),choice.includes(app));
    if(choice.length)assert.match(guidance,/Skip the shell.*leaves its window open.*Do not link, inspect or reopen.*Stop on refusal/);
  }
});

test('one matched VectorCraft flip reaches only the SVG writer and cannot be replayed',async()=>{
  const lifetime=new AbortController(),{signal}=lifetime;
  const args={file:'/workspace/Pictures/Signal.svg',output:'Reflection.svg'};
  const namespace='mcp__vectorcraft',calls=[];
  const providers=vectorMcp({
    catalog:()=>[{id:'files'},{id:'vectorcraft'}],
    async flipVector(file,output,cancel,request){
      cancel.throwIfAborted();
      calls.push({file,output,tool:request.tool});
      return {path:'/workspace/Pictures/'+output,format:'svg'};
    }
  });
  const guest=appMcp(providers,()=>true,signal);
  const invoke=async packet=>{
    const io=message(packet,signal),code=await guest.commands.vectorcraft_mcp(io);
    return code?null:JSON.parse(Buffer.concat(io.output).toString());
  };
  const {listing,result}=await invoke({method:'tools/list'});
  const tools=[{type:'namespace',name:namespace,tools:result.tools.map(t=>
    ({type:'function',name:t.name,description:t.description,parameters:t.inputSchema}))}];
  const call_id='call_'+randomUUID(),operation='op_'+randomUUID().replaceAll('-','');
  const item={type:'function_call',id:'fc_'+randomUUID(),namespace,name:command,call_id,arguments:JSON.stringify(args)};
  const events=[{type:'response.output_item.done',output_index:0,item},{type:'response.completed',response:{status:'completed',output:[item]}}];
  guest.calls.start(tools).push(new TextEncoder().encode(events.map(e=>'event: '+e.type+'\ndata: '+JSON.stringify(e)+'\n\n').join('')));
  const packet={method:'tools/call',listing,providerCall:call_id,params:{name:command,arguments:args},
    request:{operation,tool:namespace+'__'+command},link:null};
  assert.equal((await invoke(packet)).result.isError,false);
  assert.equal(await invoke(packet),null);
  assert.deepEqual(calls,[{...args,tool:packet.request.tool}]);
  lifetime.abort();
});
