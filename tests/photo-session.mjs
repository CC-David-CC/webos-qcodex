// Run the actual guest command, catalog and authenticated stream matcher with
// an in-process provider. No user profile, model, network or account required.
import {appMcp} from '../app-mcp.mjs';
import {MODEL,webosCommand} from '../bridge.mjs';
import {linkedPhotoMcp} from '../photo-editor-mcp.mjs';
import {fileAnswers} from '../files-mcp.mjs';

function io(body,signal){
  const chunks=[];
  return {args:[],signal,
    stdin:new ReadableStream({start(c){c.enqueue(new TextEncoder().encode(JSON.stringify(body)+'\n'));c.close();}}),
    stdout:new WritableStream({write(chunk){chunks.push(chunk);}}),
    async json(){return JSON.parse(await new Blob(chunks).text());}};
}
export async function photoSession(api,lifetime=new AbortController().signal) {
  const answers=fileAnswers(api,{submittedInput:()=>()=>true},lifetime);
  const registrations=await linkedPhotoMcp(api,answers,lifetime);
  if(registrations.length!==1)throw Error('Missing PhotoCraft registration');
  const guest=appMcp(registrations,()=>true,lifetime);
  async function invoke(packet,signal=lifetime) {
    const exchange=io(packet,signal);
    if(await guest.commands.photocraft_mcp(exchange))return null;
    return exchange.json();
  }
  const listing=await invoke({method:'tools/list'});
  const names=listing.result.tools.map(t=>t.name);
  const namespace='mcp__photocraft';
  const tools=[{type:'namespace',name:namespace,tools:listing.result.tools.map(t=>
    ({type:'function',name:t.name,description:t.description,parameters:t.inputSchema}))}];
  const thread=crypto.randomUUID();
  let response,link=null;
  const relay=webosCommand({run:crypto.randomUUID(),lifetime,valid:()=>true,appCalls:guest.calls,choice:answers.begin,
    model(){},progress(){},bill(){},files:{async request(op){if(op!=='authorize')throw Error(op);return {ticket:'x'.repeat(43)};}},
    send:async()=>response});
  async function select(name,args={},final={}) {
    const id=crypto.randomUUID(),call_id='call_'+id,operation='op_'+id.replaceAll('-','');
    const item={type:'function_call',id:'fc_'+id,namespace,name,call_id,arguments:JSON.stringify(args)};
    const events=[{type:'response.output_item.done',output_index:0,item},
      {type:'response.completed',response:{status:'completed',output:[{...item,...final}]}}];
    response=new Response(events.map(e=>'event: '+e.type+'\ndata: '+JSON.stringify(e)+'\n\n').join(''),
      {status:200,headers:{'content-type':'text/event-stream'}});
    const body={v:1,thread,turn:crypto.randomUUID(),requestId:crypto.randomUUID(),
      body:{model:MODEL,input:[{type:'message',id:crypto.randomUUID(),role:'user',
        content:[{type:'input_text',text:'PhotoCraft fixture'}]}],stream:true,store:false,tools}};
    if(await relay(io(body,lifetime)))throw Error('Incomplete provider response');
    return {method:'tools/call',listing:listing.listing,providerCall:call_id,params:{name,arguments:args},
      request:{operation,tool:namespace+'__'+name},link};
  }
  async function call(name,args={}) {
    const packet=await select(name,args);
    const answer=await invoke(packet);
    if(!answer||JSON.stringify(answer.request)!==JSON.stringify(packet.request))throw Error('Unconfirmed call');
    if(Object.hasOwn(answer,'link'))link=answer.link;
    return answer.result;
  }
  return {call,select,invoke,names,tools,config:guest.config};
}
