import os,sys,tempfile,shutil,json
from pathlib import Path
from playwright.sync_api import sync_playwright
root=Path(os.environ['NOTEBOOK_INTEGRATION_ROOT']).resolve()
installed=Path(os.environ['NOTEBOOK_DESKTOP_ADAPTER']).resolve()
with tempfile.TemporaryDirectory(prefix='nb-mcp-e2e-') as d:
 p=Path(d)
 shutil.copy(installed/'notebook.py',p/'notebook.py')
 bridge=(installed/'bridge.js').read_text().replace('  window.operate = async', '  window.__notebookProgram = api;\n  window.operate = async')
 (p/'bridge.js').write_text(bridge)
 shutil.copytree(installed/'runtime',p/'runtime',symlinks=True)
 sys.path.insert(0,str(p))
 import notebook
 old=notebook.route_asset
 def route(r):
  url=r.request.url.split('?')[0]
  name=url.rsplit('/',1)[-1]
  if url.endswith('/program.mjs') or url.endswith('/cell-mcp.mjs'):
   return r.fulfill(path=root/'notebook'/name,content_type='text/javascript',headers=notebook.ISOLATION)
  if '/qcodex/' in url and name in ('notebook-mcp.mjs','app-mcp.mjs','mcp-calls.mjs','app-transport.mjs'):
   return r.fulfill(path=root/'webos-qcodex'/name,content_type='text/javascript',headers=notebook.ISOLATION)
  return old(r)
 notebook.route_asset=route
 with sync_playwright() as pw:
  s=notebook.Session(pw,notebook.scratch(),out=p)
  try:
   result=s.page.evaluate('''async () => {
    const {appMcp}=await import('/qcodex/app-mcp.mjs');
    const {notebookMcp}=await import('/qcodex/notebook-mcp.mjs');
    const bridge=window.__notebookProgram,frame=document.querySelector('iframe');
    const book=frame.contentWindow.jupyterapp.shell.currentWidget.content;
    const human=book.activeCell.model.id,life=new AbortController();let inputEvents=0;bridge.onInput(()=>inputEvents++,life.signal);
    let linked=null;const guard=Object.assign(()=>{}, {refresh:async()=>{}});
    const host={catalog:()=>[{id:'notebook',editor:true}],state:()=>({linked}),
      directory:()=>[{window:'7',app:'notebook',access:'read-write',busy:false}],
      async share(){return linked={app:'notebook',window:'7',link:'link1'}},
      async run(link,command,args){if(link!=='link1'||command!=='notebook-cells')throw Error('bad link');const stamp=bridge.stamp();bridge.review(command,args,stamp);return bridge.execute(command,args,stamp,guard)}};
    const port=appMcp(notebookMcp(host,life.signal),()=>true,life.signal);
    async function send(packet){const chunks=[];const io={args:[],signal:life.signal,stdin:new ReadableStream({start(c){c.enqueue(new TextEncoder().encode(JSON.stringify(packet)+'\\n'));c.close()}}),stdout:new WritableStream({write(c){chunks.push(c)}})};if(await port.commands.notebook_mcp(io))throw Error('transport failure');return JSON.parse(new TextDecoder().decode(new Blob(chunks).stream?new Uint8Array(await new Blob(chunks).arrayBuffer()):chunks[0]))}
    const listing=await send({method:'tools/list'});let link=null,n=0;
    async function call(name,args){const id='c'+(++n),ns='mcp__notebook';const stream=port.calls.start([{type:'namespace',name:ns,tools:[{type:'function',name}]}]);const item={type:'function_call',namespace:ns,name,id:'fc_'+id,call_id:id,arguments:JSON.stringify(args)};for(const [type,extra] of [['response.output_item.done',{output_index:0,item}],['response.completed',{response:{status:'completed',output:[item]}}]])stream.push(new TextEncoder().encode('event: '+type+'\\ndata: '+JSON.stringify({type,...extra})+'\\n\\n'));const reply=await send({method:'tools/call',params:{name,arguments:args},providerCall:id,listing:listing.listing,link,request:{operation:'op_'+n.toString(16).padStart(32,'0'),tool:ns+'__'+name}});if(Object.hasOwn(reply,'link'))link=reply.link;if(reply.result.isError)throw Error(JSON.stringify(reply.result));return name==='read_plot'?reply.result:JSON.parse(reply.result.content[0].text)}
    await call('list_windows',{});await call('connect_window',{window:7});
    const list=await call('list_cells',{}),a=list.cells[0].id;
    const write=await call('write_cell',{id:a,revision:list.revision,source:'values = [4, 8, 12]'});
    const inserted=await call('insert_cell',{revision:write.revision,position:2,type:'code',source:'print(sum(values))'});
    await call('run_cell',{id:a,revision:inserted.revision});
    await call('run_cell',{id:inserted.id,revision:inserted.revision});
    const output=await call('read_output',{id:inserted.id,revision:inserted.revision});
    if(output.text!=='24\\n'||book.activeCell.model.id!==human||inputEvents!==0)throw Error('wrong output, changed human selection or self-cancelled edit');
    const plot=await call('insert_cell',{revision:inserted.revision,position:3,type:'code',source:'import matplotlib.pyplot as plt\\nplt.plot(values, marker="o")\\nplt.xlabel("Measurement")\\nplt.ylabel("Value")\\nplt.show()'});
    await call('run_cell',{id:plot.id,revision:plot.revision});
    const kernel=frame.contentWindow.jupyterapp.shell.currentWidget.sessionContext.session.kernel;
    for(let i=0;i<240&&kernel.status!=='idle';i++)await new Promise(r=>setTimeout(r,500));
    if(kernel.status!=='idle')throw Error('Plot timed out');
    await new Promise(r=>setTimeout(r,300));
    const image=book.widgets[2].node.querySelector('.jp-OutputArea-output img');
    if(!image||!image.naturalWidth||!image.naturalHeight)throw Error('Plot was not displayed');
    const vision=await call('read_plot',{id:plot.id,revision:plot.revision,index:1});
    if(vision.content[0]?.type!=='image'||vision.content[0]?.mimeType!=='image/png'||!vision.content[0]?.data?.startsWith('iVBOR'))throw Error('Plot not returned as an MCP image');
    const data=frame.contentWindow.jupyterapp.shell.currentWidget.context.model.toJSON();
    life.abort();return {output:output.text,cells:data.cells.length,notebook:data,humanSelectionUnchanged:true,plotDisplayed:true,plotReturnedToModel:true};
   }''')
   assert result['cells']==3 and result['notebook']['cells'][1]['outputs'][0]['text'].strip()=='24'
   assert result['notebook']['cells'][2]['outputs'][0]['data']['image/png']
   (root/'evidence').mkdir(exist_ok=True)
   (root/'evidence/synthetic-project.ipynb').write_text(json.dumps(result.pop('notebook'),indent=2)+'\n')
   print('PASS real Jupyter via QCodex MCP transport',result)
  finally:s.browser.close()
