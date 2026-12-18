// Browser-only UI. The Linux guest never gets a DOM node or event, and
// unshared paths are shown only in the user's window picker.
export function appsPanel(host,signal,{focus,hideCosts}) {
  const {make}=host.ui;
  const button=(label,handler,cls='')=>{
    const element=make('button',cls,label);
    element.type='button';
    element.addEventListener('click',event=>{
      if(event.isTrusted&&!signal.aborted&&element.isConnected&&!element.disabled)handler(event);
    });
    return element;
  };
  const toggle=button('Apps',()=>panel.hidden?show():hide());
  toggle.title='Open an app or work on a document';
  toggle.setAttribute('aria-expanded','false');
  const strip=make('div','qcodex-live');
  const location=make('strong',''),activity=make('span','');
  activity.setAttribute('role','status');
  const info=make('div','');
  info.append(location,activity);
  const view=button('View',event=>api.view(event));
  view.title='Take over in the editor';
  const undo=button('Undo',event=>perform(()=>api.history('undo',event)));
  const redo=button('Redo',event=>perform(()=>api.history('redo',event)));
  undo.title='Undo the last change by you or qcodex';
  redo.title='Redo the last change';
  const stop=button('×',()=>api.stop(),'qcodex-stop');
  stop.setAttribute('aria-label','Close editor link');
  stop.title='Close editor link and pause desktop actions. Bash and Files stay connected.';
  const allow=button('Allow requests',event=>api.resume(event));
  strip.append(info,view,undo,redo,stop,allow);
  strip.hidden=true;

  const panel=make('section','qcodex-apps');
  panel.hidden=true;
  panel.setAttribute('aria-label','WebOS apps and documents');
  const heading=make('div','qcodex-actions');
  heading.append(make('h3','','Apps and documents'),button('Close',()=>hide()));
  const description=make('p','','qcodex can open apps and read or edit one document at a time without asking. Results can go to the model and saved chat. GridCraft AutoSave can save edits.');
  const pause=button('Pause desktop actions',()=>api.stop(),'qcodex-stop');
  pause.title='Bash and WebOS Files stay connected.';
  const message=make('p','qcodex-apps-message');
  message.setAttribute('role','status');
  const windows=make('div','qcodex-picker');
  const input=make('input','');
  input.type='search';
  input.placeholder='Search apps';
  input.setAttribute('aria-label','Search apps');
  input.autocomplete='off';
  const results=make('div','qcodex-launchers');
  const hint=make('p','','In Bash, type webos help. In qcodex, ask in your own words.');
  panel.append(heading,description,pause,message,windows,make('h4','','Open an app'),input,results,hint);
  function hide(restore=true){
    panel.hidden=true;
    toggle.setAttribute('aria-expanded','false');
    results.replaceChildren();
    windows.replaceChildren();
    if(restore)focus();
  }
  function show(){
    hideCosts();
    panel.hidden=false;
    toggle.setAttribute('aria-expanded','true');
    message.textContent=input.value='';
    paint();
    input.focus();
  }
  function explain(error){
    message.textContent=error?.message||'Check the current window and try again.';
  }
  async function perform(fn){
    try{await fn();}
    catch(error){if(!signal.aborted)explain(error);}
  }
  function launch(id){
    if(api.state().busy)return;
    message.textContent='';
    void perform(async()=>{
      const result=await api.open(id,signal);
      if(signal.aborted)return;
      if(result.editor===false)hide(false);
      else if(result.next)message.textContent='Choose the window above to start live editing.';
      else message.textContent=result.status;
    });
  }
  function search(){
    const query=input.value.trim().toLowerCase();
    const {busy,linked,paused}=api.state();
    const matches=api.catalog().filter(({id,name})=>!query||[id,name].some(x=>x.toLowerCase().includes(query)))
      .sort((a,b)=>Number(b.editor)-Number(a.editor)||a.name.localeCompare(b.name));
    results.replaceChildren();
    if(!matches.length)results.append(make('p','','No matching apps.'));
    for(const {id,name,editor} of matches){
      const item=button(name,()=>launch(id));
      item.dataset.appId=id;
      if(editor)item.append(make('small','','Live editing'));
      item.disabled=busy||!!linked||paused;
      results.append(item);
    }
  }
  function paint(){
    if(signal.aborted)return;
    const {linked,busy,paused,notice}=api.state();
    strip.hidden=!linked&&!paused&&!busy;
    location.textContent=linked?linked.name+' · '+linked.path:paused?'Desktop actions paused':'Checking desktop…';
    location.title=linked?'Window '+linked.window+' · '+linked.path:'';
    view.title=linked?.separateCursor?'Show WordCraft and keep editing together':'Take over in the editor';
    activity.textContent=notice;
    view.hidden=undo.hidden=redo.hidden=!linked;
    undo.disabled=redo.disabled=busy;
    stop.hidden=paused;
    allow.hidden=!paused;
    allow.disabled=busy;
    if(panel.hidden)return;
    pause.hidden=paused||!!linked||busy;
    windows.replaceChildren();
    if(linked||paused){
      windows.append(make('p','',paused?'Choose Allow requests to use apps again.':
        linked?.separateCursor?'You can type and switch workspaces. The flag marks where qcodex is writing. Use × to close the link.':
        'Use × to close the link before changing editors.'));
    }else{
      const choices=api.choices(true);
      if(choices.length)windows.append(make('h4','','Open documents'));
      else windows.append(make('p','','No documents ready. Open WordCraft, GridCraft, CADCraft or PdfCraft to get started.'));
      for(const choice of choices){
        const row=make('div','qcodex-choice');
        const name=make('div','');
        name.append(make('strong','',choice.path),make('small','',choice.name+' · Window '+choice.window));
        const use=button(choice.busy?'In use':'Edit together',()=>perform(async()=>{
          message.textContent='';
          await api.share(choice.window,signal,true);
          hide();
        }));
        use.disabled=busy||choice.busy;
        use.setAttribute('aria-label',use.textContent+' in '+choice.name+' window '+choice.window+' '+choice.path);
        row.append(name,use);
        windows.append(row);
      }
    }
    search();
  }
  panel.addEventListener('keydown',event=>{
    if(event.key==='Escape'){event.stopPropagation();hide();}
    if(event.key==='Enter'&&event.target===input&&results.querySelectorAll('button').length===1){
      event.preventDefault();
      const item=results.querySelector('button');
      if(event.isTrusted&&!item.disabled)launch(item.dataset.appId);
    }
  });
  input.addEventListener('input',search);
  const api=host.connectDesktop({signal,notify:paint});
  signal.addEventListener('abort',()=>{hide(false);strip.hidden=true;toggle.disabled=true;},{once:true});
  return {api,toggle,strip,panel,hide};
}
