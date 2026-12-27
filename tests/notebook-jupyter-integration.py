import os,sys,tempfile,shutil,json
from pathlib import Path
from playwright.sync_api import sync_playwright
root=Path(os.environ['NOTEBOOK_INTEGRATION_ROOT']).resolve()
installed=Path(os.environ['NOTEBOOK_DESKTOP_ADAPTER']).resolve()
with tempfile.TemporaryDirectory(prefix='nb-mcp-e2e-') as d:
 p=Path(d)
 shutil.copy(installed/'notebook.py',p/'notebook.py')
 bridge=(installed/'bridge.js').read_text().replace('  window.operate = async', '  window.__notebookProgram = api;\n  window.operate = async')
 bridge=bridge.replace('const {connectNotebookProgram}', 'const {connectNotebookProgram,saveNotebookCopy}').replace(
    'path:()=>path}', '''path:()=>path,saveCopy:(name,check)=>saveNotebookCopy({
       storage:"mirror",valid:current,path:p=>p,files:{
         async sync(){},async stat(p){if(!window.saved?.[p])throw Error("File not found.");return {};},
         async write(p,data,expected){if(expected!==null||window.saved?.[p])throw Error("overwrite");window.saved={[p]:data};return {};},
         async read(p){return {data:new TextEncoder().encode(window.saved[p])};}
       }},name,path,widget.context.model,check)}''')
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
    await call('list_cells',{});
    await call('read_cell',{position:1});
    const write=await call('write_cell',{position:1,source:'values = [4, 8, 12]'});
    const inserted=await call('insert_cell',{position:2,type:'code',source:'print(sum(values))'});
    await call('run_cell',{position:1});
    await call('run_cell',{position:2});
    const output=await call('read_output',{position:2});
    if(output.text!=='24\\n'||book.activeCell.model.id!==human||inputEvents!==0)throw Error('wrong output, changed human selection or self-cancelled edit');
    await call('read_cell',{position:1});
    await call('read_cell',{position:2});
    let refused=false;
    try{await call('write_cell',{position:1,source:'wrong'});}catch{refused=true;}
    if(!refused)throw Error('wrong target accepted');
    await call('insert_cell',{position:3,source:'raise RuntimeError("synthetic")'});
    const failure=await call('run_all',{});
    if(failure.cell!==3||failure.status!=='error')throw Error('did not stop on error '+JSON.stringify(failure));
    await call('read_cell',{position:3});
    await call('delete_cell',{position:3});
    const clean=await call('run_all',{});
    if(clean.status!=='completed'||clean.results.at(-1).text.trim()!=='24')throw Error('wrong rerun');
    const plot=await call('insert_cell',{position:3,type:'code',source:'import matplotlib.pyplot as plt\\nplt.plot(values, marker="o")\\nplt.xlabel("Measurement")\\nplt.ylabel("Value")\\nplt.show()'});
    await call('run_cell',{position:3});
    const kernel=frame.contentWindow.jupyterapp.shell.currentWidget.sessionContext.session.kernel;
    for(let i=0;i<240&&kernel.status!=='idle';i++)await new Promise(r=>setTimeout(r,500));
    if(kernel.status!=='idle')throw Error('Plot timed out');
    await new Promise(r=>setTimeout(r,300));
    const image=book.widgets[2].node.querySelector('.jp-OutputArea-output img');
    if(!image||!image.naturalWidth||!image.naturalHeight)throw Error('Plot was not displayed');
    const vision=await call('read_plot',{position:3,index:1});
    if(vision.content[0]?.type!=='image'||vision.content[0]?.mimeType!=='image/png'||!vision.content[0]?.data?.startsWith('iVBOR'))throw Error('Plot not returned as an MCP image');
    const data=frame.contentWindow.jupyterapp.shell.currentWidget.context.model.toJSON();
    const saved=await call('save_copy',{filename:'check.ipynb'});
    if(saved.status!=='saved'||JSON.stringify(data)!==window.saved['/Documents/check.ipynb'])throw Error('save copy mismatch');
    for(const filename of ['check.ipynb','../escape.ipynb']){
      let denied=false;
      try{await call('save_copy',{filename});}catch{denied=true;}
      if(!denied)throw Error('unsafe copy');
    }
    life.abort();return {output:output.text,cells:data.cells.length,notebook:data,humanSelectionUnchanged:true,plotDisplayed:true,plotReturnedToModel:true};
   }''')
   assert result['cells']==3 and result['notebook']['cells'][1]['outputs'][0]['text'].strip()=='24'
   assert result['notebook']['cells'][2]['outputs'][0]['data']['image/png']
   (root/'evidence').mkdir(exist_ok=True)
   (root/'evidence/synthetic-project.ipynb').write_text(json.dumps(result.pop('notebook'),indent=2)+'\n')
   print('PASS real Jupyter via QCodex MCP transport',result)
  finally:s.browser.close()
