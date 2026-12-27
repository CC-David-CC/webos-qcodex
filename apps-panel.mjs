// Browser-only UI. The Linux guest never gets a DOM node or event, and
// unshared paths are shown only in the user's window picker.
export function appsPanel(host,signal,{focus,hideCosts,documents}) {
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
  toggle.title='Open windows, editor access and apps';
  toggle.setAttribute('aria-expanded','false');
  const strip=make('div','qcodex-live');
  const location=make('strong',''),activity=make('span','');
  activity.setAttribute('role','status');
  const info=make('div','');
  info.append(location,activity);
  const view=button('View',event=>api.view(event));
  view.title='Show the linked editor';
  const undo=button('Undo',event=>perform(()=>api.history('undo',event)));
  const redo=button('Redo',event=>perform(()=>api.history('redo',event)));
  const stop=button('×',()=>api.stop(),'qcodex-stop');
  stop.setAttribute('aria-label','Close editor link');
  stop.title='Close editor link. Bash and Files stay connected.';
  const cancel=button('Cancel forecast',()=>api.cancelForecast());
  const places=make('div','');
  places.setAttribute('role','group');
  places.setAttribute('aria-label','Choose a place for Weather');
  places.style.cssText='flex-basis:100%;max-height:16vh;overflow:auto;overflow-wrap:anywhere';
  let offered,selected='';
  const restore=event=>{
    if(event.currentTarget===document.activeElement&&!matchMedia('(pointer: coarse)').matches)focus();
  };
  const dismiss=button('Dismiss',event=>{restore(event);selected='';api.dismissPlaces();paint();});
  const locations=make('div','');
  locations.setAttribute('role','group');
  locations.setAttribute('aria-label','Choose a document location');
  locations.style.cssText=places.style.cssText;
  const clear=button('Dismiss locations',event=>{restore(event);api.dismissDocuments?.();});
  let shown;
  strip.append(info,view,undo,redo,stop,cancel,places,dismiss,locations,clear);
  strip.hidden=true;

  const panel=make('section','qcodex-apps');
  panel.hidden=true;
  panel.setAttribute('aria-label','WebOS apps and documents');
  const heading=make('div','qcodex-actions');
  heading.append(make('h3','','Apps and documents'),button('Close',()=>hide()));
  const description=make('p','','qcodex can use one editor at a time without asking. Access below applies to window controls. Files in /workspace are separate. Results can go to the model and saved chat. GridCraft AutoSave can save edits.');
  const message=make('p','qcodex-apps-message');
  message.setAttribute('role','status');
  const headingCount=make('h4','','Open windows');
  const filter=make('input','');
  filter.type='search';
  filter.autocomplete='off';
  filter.placeholder='Find a window or document';
  filter.setAttribute('aria-label',filter.placeholder);
  filter.addEventListener('input',refresh);
  const windows=make('div','qcodex-picker');
  windows.setAttribute('role','region');
  windows.setAttribute('aria-label','Open windows');
  const guidance=make('p','qcodex-guidance');
  const input=make('input','');
  input.type='search';
  input.placeholder='Search apps';
  input.setAttribute('aria-label','Search apps');
  input.autocomplete='off';
  const results=make('div','qcodex-launchers');
  const hint=make('p','','In Bash, type webos help. In qcodex, ask in your own words.');
  panel.append(heading,description,message,headingCount,filter,windows,guidance,make('h4','','Open an app'),input,results,hint);
  function hide(restore=true){
    clearInterval(timer);
    lastKey='';
    lastRows=[];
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
    message.textContent=filter.value=input.value='';
    clearInterval(timer);
    timer=setInterval(refresh,750);
    paint();
    if(!matchMedia('(pointer: coarse)').matches)filter.focus({preventScroll:true});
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
  let searchKey='';
  function search(){
    const query=input.value.trim().toLowerCase();
    const {busy,linked}=api.state();
    const catalog=api.catalog();
    const key=JSON.stringify([query,!!linked,busy,catalog]);
    if(results.childElementCount&&key===searchKey)return;
    searchKey=key;
    const matches=catalog.filter(({id,name})=>!query||[id,name].some(x=>x.toLowerCase().includes(query)))
      .sort((a,b)=>Number(b.editor)-Number(a.editor)||a.name.localeCompare(b.name));
    results.replaceChildren();
    if(!matches.length)results.append(make('p','','No matching apps.'));
    for(const {id,name,editor} of matches){
      const item=button(name,()=>launch(id));
      item.dataset.appId=id;
      if(editor)item.append(make('small','','Live editing'));
      item.disabled=busy||!!linked;
      results.append(item);
    }
  }
  let lastRows=[],lastKey='',timer;
  const symbols={
    'read-write':['Read & edit','M4 16 15 5l4 4L8 20H4z M15 5l2-2 4 4-2 2'],
    write:['Edit only','M4 16 15 5l4 4L8 20H4z M15 5l2-2 4 4-2 2'],
    read:['Read only','M2 12Q12 -2 22 12Q12 26 2 12Z M15 12a3 3 0 1 1-6 0a3 3 0 1 1 6 0'],
    forecast:['Forecast','M3 16a4 4 0 0 1 2-7 6 6 0 0 1 12 1 4 4 0 1 1 0 8H6a4 4 0 0 1-3-2Z'],
    none:['No access','M6 6l12 12 M18 6 6 18']
  };
  function badge(access){
    const [label,d]=symbols[access]||symbols.none;
    const node=make('span','qcodex-access',label);
    node.dataset.access=access;
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    const path=document.createElementNS(svg.namespaceURI,'path');
    svg.setAttribute('viewBox','0 0 24 24');
    svg.setAttribute('aria-hidden','true');
    path.setAttribute('d',d);
    svg.append(path);
    node.prepend(svg);
    return node;
  }
  function refresh(){
    if(panel.hidden||signal.aborted)return;
    const {linked,busy}=api.state();
    const rows=api.directory?api.directory(true):api.choices(true);
    const query=filter.value.trim().toLowerCase();
    const key=JSON.stringify([rows,!!linked,busy,query]);
    if(key===lastKey&&rows.every((r,i)=>!r.same||r.same(lastRows[i])))return;
    const active=windows.contains(document.activeElement)?document.activeElement.dataset.pickerWindow:null;
    const top=windows.scrollTop;
    lastKey=key;
    lastRows=rows;
    const fragment=document.createDocumentFragment();
    const priority=r=>r.linked?0:r.access&&r.access!=='none'?1:2;
    const matches=rows.filter(r=>!query||[r.name,r.path,r.window,r.reason].some(x=>x?.toLowerCase().includes(query)))
      .sort((a,b)=>priority(a)-priority(b)||a.workspace-b.workspace||Number(a.window)-Number(b.window));
    headingCount.textContent='Open windows ('+rows.length+')';
    if(!matches.length)fragment.append(make('p','',rows.length?'No matching windows.':'No other windows open. Launch an app below.'));
    for(const choice of matches){
      const row=make('div','qcodex-choice');
      row.dataset.pickerWindow=choice.window;
      const name=make('div','');
      const title=make('strong','',choice.path||choice.name);
      title.dir='auto';
      const details=[choice.name, 'Window '+choice.window, 'Workspace '+choice.workspace];
      if(choice.minimized)details.push('Minimized');
      if(choice.rolled)details.push('Rolled up');
      name.append(title,make('small','',details.join(' · ')));
      const status=make('div','qcodex-status');
      status.append(badge(choice.access||'none'));
      if(choice.reason)status.append(make('small','',choice.reason));
      if(choice.linked)status.append(make('small','qcodex-linked','Connected'));
      row.append(name,status);
      if(choice.linked||choice.use){
        const use=button(choice.linked?'View':choice.access==='read'?'Connect':'Edit together',event=>{
          if(choice.linked){hide(false);api.view(event);return;}
          void perform(async()=>{
            message.textContent='';
            await choice.use(signal);
            hide();
          });
        });
        use.disabled=!choice.linked&&busy;
        use.dataset.pickerWindow=choice.window;
        use.setAttribute('aria-label',use.textContent+' in '+choice.name+' window '+choice.window+' '+choice.path);
        row.append(use);
      }
      fragment.append(row);
    }
    windows.replaceChildren(fragment);
    windows.scrollTop=top;
    if(active){
      const next=[...windows.querySelectorAll('button')].find(el=>el.dataset.pickerWindow===active&&!el.disabled);
      (next||filter).focus({preventScroll:true});
    }
  }
  function paint(){
    if(signal.aborted)return;
    const {linked,busy,notice,forecast,choices,documents:paths}=api.state();
    if(forecast||choices)selected='';
    strip.hidden=!linked&&!busy&&!choices&&!selected&&!paths;
    locations.hidden=clear.hidden=!paths;
    if(shown!==paths){
      shown=paths;
      locations.replaceChildren();
      if(paths?.error){
        locations.append(make('div','',paths.error));
      }else if(paths){
        locations.append(make('div','','Choose a location. In chat, reply with its number or exact path.'));
        paths.options.forEach(({folder,path},i)=>{
          const row=button('',event=>{restore(event);void paths.choose(i,event);});
          row.append(make('strong','',(i+1)+'. '+folder),make('small','',path));
          row.style.cssText='display:block;width:100%;text-align:left;white-space:normal;overflow-wrap:anywhere';
          row.lastChild.style.display='block';
          row.dir='auto';
          locations.append(row);
        });
      }
    }
    for(const button of locations.querySelectorAll('button'))button.disabled=busy;
    clear.disabled=busy;
    stop.hidden=!linked&&(!!forecast||!busy);
    cancel.hidden=!forecast;
    places.hidden=dismiss.hidden=!choices&&!selected;
    if(choices!==offered){
      offered=choices;
      places.replaceChildren();
      if(choices?.receipt){
        const {place,current,stale}=choices.receipt;
        const temperature=current.temperatureC===null?'':current.temperatureC+' °C / '+current.temperatureF+' °F';
        const label=[place,current.summary,temperature,stale?'Cached, may be outdated':'Fresh'].filter(Boolean).join(' · ');
        const result=make('div','',label+'. Reply in chat separately.');
        result.setAttribute('role','status');
        places.append(result);
      }else if(choices){
        places.append(make('div','','Which place? Reply in chat with its number or full label. Buttons show the forecast without replying.'));
        choices.labels.forEach((label,index)=>{
          const option=button((index+1)+'. '+label,async event=>{
            restore(event);
            try{await choices.choose(index,event);}
            catch{if(!signal.aborted&&!offered){selected='Could not confirm the forecast. Check Weather.';paint();}}
          });
          option.disabled=busy;
          places.append(option);
        });
      }
    }
    if(choices)for(const option of places.querySelectorAll('button'))option.disabled=busy;
    if(selected)places.textContent=selected;
    location.textContent=linked?linked.name+' · '+linked.path:paths?'Files':forecast||choices||selected?'Weather':'Checking desktop…';
    location.title=linked?'Window '+linked.window+' · '+linked.path:'';
    const guitar=linked?.app==='guitarcraft';
    const deck=linked?.app==='deckcraft',pdf=linked?.app==='pdfcraft',solid=linked?.app==='solidcraft',photo=linked?.app==='photocraft',cad=linked?.app==='cadcraft',ocs=linked?.app==='opencadstudio';
    const editorName={wordcraft:'WordCraft',gridcraft:'GridCraft',deckcraft:'DeckCraft'}[linked?.app];
    view.title=guitar?'Show the linked GuitarCraft score':ocs?'Show the linked OpenCADStudio drawing':cad?'Show the linked CADCraft drawing':photo?'Show the linked PhotoCraft canvas':solid?'Show the linked SolidCraft design':pdf?'Show the linked PDF':linked?.separateCursor&&editorName?'Show '+editorName+' and keep editing together':'Show the linked editor';
    activity.textContent=forecast?'Getting the forecast…':!linked&&choices?'':notice;
    view.hidden=!linked;
    undo.hidden=redo.hidden=!linked||deck||solid||photo||ocs||guitar;
    undo.disabled=redo.disabled=busy||deck||solid||photo||ocs||guitar;
    undo.title=cad?'Undo a recent qcodex edit in this drawing':pdf?'Undo a qcodex edit in Separate mode or the latest PDF edit in Shared mode':'Undo the last change by you or qcodex';
    redo.title=cad?'Redo a recent qcodex edit in this drawing':pdf?'Redo a qcodex edit in Separate mode or the latest PDF edit in Shared mode':'Redo the last change';
    if(panel.hidden)return;
    guidance.hidden=!linked;
    const tip=ocs?'You share the drawing. Use Undo and Redo in OpenCADStudio. A confirmed qcodex save ends this link. ':cad?'You share the drawing. Undo your own edits in CADCraft. After saving through qcodex, reopen the drawing to continue. ':
      photo?'You share the canvas and undo history. Previews can go to the model and saved chat. Saving a project through qcodex ends the link. ':
      solid?'You share the view and history. Use Undo and Redo in SolidCraft. Saving through qcodex ends the link. ':
      pdf?'You share the page view. PDF text and previews can go to the model and saved chat. Check Undo in PdfCraft for the history setting. ':
      deck?'You and qcodex have separate cursors. Use Undo in DeckCraft to check the history setting. ':
      linked?.app==='gridcraft'&&linked.separateCursor?'Your cell selection is separate. AutoSave can update this workbook. ':
      linked?.app==='wordcraft'&&linked.separateCursor?'You can type while qcodex works at the flag. ':'';
    guidance.textContent=linked?tip+'To change editors, close this panel and use × on the editor link. Your document stays open.':'';
    refresh();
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
  const api=host.connectDesktop({signal,notify:paint,documents});
  signal.addEventListener('abort',()=>{hide(false);strip.hidden=true;toggle.disabled=true;},{once:true});
  return {api,toggle,strip,panel,hide};
}
