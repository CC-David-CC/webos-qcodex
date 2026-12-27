import test from 'node:test';
import assert from 'node:assert/strict';
import {appMcp} from '../app-mcp.mjs';
import {notebookMcp} from '../notebook-mcp.mjs';
import {desktopShell} from '../desktop.mjs';

test('Notebook tools are scoped to a listed, connected window and confirmed calls',async t=>{
  const life=new AbortController();t.after(()=>life.abort());
  let linked=null,revision='r1';
  const calls=[];
  const api={
    catalog:()=>[{id:'notebook',editor:true}],state:()=>({linked}),
    directory:()=>[{window:'7',app:'notebook',access:'read-write',busy:false}],
    async share(id){assert.equal(id,'7');linked={app:'notebook',window:'7',link:'link1'};return linked;},
    async run(link,command,args){
      assert.equal(link,'link1');assert.equal(command,'notebook-cells');calls.push(args);
      if(args.action==='list')return {revision,cells:[{id:'one',type:'code',position:1}]};
      if(args.revision!==revision)throw Error('stale');
      if(args.action==='read')return {revision,id:args.id,position:1,source:'x'};
      if(args.action==='image')return {id:args.id,revision,index:args.index,mimeType:'image/png',data:'iVBORw0KGgoAAAANSUhEUg=='};
      if(args.action==='write')revision='r2';
      return {id:args.id,revision,status:'changed'};
    },
  };
  const providers=notebookMcp(api,life.signal);
  assert.equal(providers.length,1);
  const port=appMcp(providers,()=>true,life.signal);
  const guide=desktopShell(undefined,undefined,undefined,port.config)[5];
  assert.match(guide,/mcp__notebook.*list_windows.*connect_window.*list_cells/);
  assert.match(guide,/write_cell.*insert_cell.*run_all.*save_copy/s);
  assert.match(guide,/stale revision.*list again/i);
  assert.match(guide,/teaching graph.*matplotlib.*plt\.show\(\)/i);
  assert.match(guide,/read_plot.*vision-capable model/i);
  assert.doesNotMatch(desktopShell(undefined,undefined,undefined,[])[5],/For an open Python Notebook/);
  async function send(packet){
    const chunks=[];
    const io={args:[],signal:life.signal,stdin:new ReadableStream({start(c){c.enqueue(new TextEncoder().encode(JSON.stringify(packet)+'\n'));c.close();}}),stdout:new WritableStream({write(c){chunks.push(c);}})};
    const status=await port.commands.notebook_mcp(io);
    return status?null:JSON.parse(Buffer.concat(chunks).toString());
  }
  const listing=await send({method:'tools/list'});
  assert.equal(listing.result.tools.length,12);
  let link=null,number=0;
  async function call(name,args){
    const callId='c'+(++number),namespace='mcp__notebook';
    const stream=port.calls.start([{type:'namespace',name:namespace,tools:[{type:'function',name}]}]);
    const item={type:'function_call',namespace,name,id:'fc_'+callId,call_id:callId,arguments:JSON.stringify(args)};
    for(const [type,extra] of [['response.output_item.done',{output_index:0,item}],['response.completed',{response:{status:'completed',output:[item]}}]])
      stream.push(new TextEncoder().encode('event: '+type+'\ndata: '+JSON.stringify({type,...extra})+'\n\n'));
    const reply=await send({method:'tools/call',params:{name,arguments:args},providerCall:callId,listing:listing.listing,link,request:{operation:'op_'+number.toString(16).padStart(32,'0'),tool:namespace+'__'+name}});
    if(Object.hasOwn(reply,'link'))link=reply.link;
    return reply.result;
  }
  assert((await call('connect_window',{window:7})).isError);
  assert.equal(JSON.parse((await call('list_windows',{})).content[0].text).windows[0].window,'7');
  assert.equal(JSON.parse((await call('connect_window',{window:7})).content[0].text).connected,true);
  assert.equal(JSON.parse((await call('list_cells',{})).content[0].text).cells[0].position,1);
  assert((await call('write_cell',{position:1,source:'wrong'})).isError);
  assert(!(await call('read_cell',{position:1})).isError);
  assert((await call('write_cell',{source:'wrong'})).isError);
  assert(!(await call('write_cell',{position:1,source:'print(2)'})).isError);
  assert.deepEqual(calls.at(-1),{action:'write',id:'one',revision:'r1',position:1,source:'print(2)'});
  const plot=await call('read_plot',{position:1,index:1});
  assert.deepEqual(plot.content[0],{type:'image',mimeType:'image/png',data:'iVBORw0KGgoAAAANSUhEUg=='});
  assert.equal(JSON.parse(plot.content[1].text).index,1);
  assert((await call('write_cell',{id:'one',revision:'r1',source:'wrong'})).isError);
  assert.equal(calls.length,4);
  linked={app:'notebook',window:'8',link:'link2'};
  assert((await call('list_cells',{})).isError);
});
