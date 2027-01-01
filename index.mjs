import {descriptor as documentTool,documentQuery,findDocuments} from '../files/src/open-document.mjs';
import {descriptor as audioTool,convertRecording,audioFailure} from '../files/src/convert-audio.mjs';
import {flipPhotoCopy,flipVectorCopy} from '../files/src/photo-copy.mjs';
import {vectorMcp} from './photocraft-mcp.mjs';
import {linkedPhotoMcp} from './photo-editor-mcp.mjs';
import {fileAnswers,filesMcp} from './files-mcp.mjs';
import {descriptor as forecast} from '../pohoda/lib/client/forecast-command.ts';
import {warningPanel} from './tool-warnings.mjs';
import {appConnector} from './app-connector.mjs';
import {desktopMcp} from './desktop-mcp.mjs';
import {weatherMcp} from './weather-mcp.mjs';
import {wordcraftMcp} from './wordcraft-mcp.mjs';
import {gridcraftMcp} from './gridcraft-mcp.mjs';
import {notebookMcp} from './notebook-mcp.mjs';
import {openvikingMcp} from './openviking-mcp.mjs';
import {deckcraftMcp} from './deckcraft-mcp.mjs';
import {pdfcraftMcp} from './pdfcraft-mcp.mjs';
import {cadcraftMcp,opencadstudioMcp} from './cadcraft-mcp.mjs';
import {guitarcraftMcp} from './guitarcraft-mcp.mjs';
import {solidcraftMcp} from './solidcraft-mcp.mjs';
import {warmTerminal} from './warm.mjs';
import {mount as mountTerminal} from '../terminal/index.mjs';
import {projectFs} from './project.mjs';
import {MODEL, profiles, bin, installProfile, spawnWarm, resumeProfile} from './models.mjs';
import {webosCommand} from './bridge.mjs';
import {resumeCommand,resumeDirectory,resumeInput,resumeReminder} from './resume.mjs';
import {createHistory,savedChoice} from './history.mjs';
import {desktopCommand,prepareDesktopShell,returnShell} from './desktop.mjs';
import {appsPanel} from './apps-panel.mjs';
import {installSelection} from './selection.mjs';
import {terminalOutput} from '../terminal-arm64/output.mjs';
import disk from './runtime-lock.json';
import './style.css';

export function mount(host) {
  const {make} = host.ui;
  const account = host.session?.();
  const root = make('section','window-content qcodex');
  const intro = make('div','qcodex-intro');
  const title = make('h2','','qcodex');
  const description = make('p','','Open Bash in this browser. Use Bash while qcodex loads. Type qcodex when ready. Switch GPUs with /model during a chat. The first start can download over 100 MB and take a minute or more. Your browser can reuse these downloads.');
  const status = make('p','qcodex-note');
  status.setAttribute('role','status');
  const button = (label, fn) => {
    const el = make('button','',label);
    el.type = 'button';
    el.addEventListener('click', e => { if (e.isTrusted) fn(); });
    return el;
  };
  let selected = MODEL;
  const choice = make('select','qcodex-model');
  choice.setAttribute('aria-label','Starting model');
  for (const [id,name] of profiles) choice.add(new Option(name,id));
  const restore = make('input','');
  restore.type = 'checkbox';
  restore.checked = true;
  const useSaved = make('label','qcodex-use-saved-model');
  useSaved.append(restore, 'Use saved model and reasoning on resume');
  const start = button('Open terminal', startShell);
  const manage = button('Manage saved chats', showHistory);
  manage.className = 'qcodex-secondary';
  const actions = make('div','qcodex-actions');
  actions.append(start, manage);
  const card = make('div','qcodex-card');
  const details = make('dl','');
  for (const [label,value] of [
    ['Files','All your WebOS Files appear in /workspace. Commands run automatically and can read, replace or delete them.'],
    ['Cost','Uses WebOS credits (CC). Replies, chat titles and goal steps can each use credits. Opening Bash is free.'],
    ['Apps','qcodex can open apps and edit one document at a time without asking. Use × to close an editor link.'],
    ['Memory','Ask OpenViking to remember or forget notes of up to 360 characters. Saved notes belong to this account and may go to the model in future chats.'],
    ['History','File text, local images and command output may go to the model and be saved in your private chats. Wait for Saved before closing.'],
  ]) details.append(make('dt','',label),make('dd','',value));
  card.append(title,description,choice,useSaved,details,actions,status);
  intro.append(card);
  root.append(intro);

  const life = new AbortController();
  const turns = new AbortController();
  const warnings=warningPanel(make,turns.signal);
  let desktop,apps,reminder,accountMemory;
  const {signal} = life;
  let session, ctx, vm, pty, renderer, terminal, screen, home, history, run, monitor, closing = false;
  const owner = () => host.session?.() === account &&
    account?.public?.kind === 'registered' && (!ctx || ctx.valid());
  const same = () => !host.signal.aborted && owner();
  const valid = () => !signal.aborted && same();
  function guard() { if (!valid()) throw new DOMException('Session changed.', 'AbortError'); }
  let input = {state:'waiting',message:'Starting Linux…'};
  function state(kind,message) {
    input = {state:kind,message};
    renderer?.refreshStatus?.();
  }
  const top = make('div','qcodex-top');
  const label = make('strong','','/model · Switch GPU');
  choice.addEventListener('change',()=>{
    if (!choice.disabled && profiles.has(choice.value)) selected = choice.value;
  });
  const saved = make('span','qcodex-save','History ready');
  const costs = button('0 CC',toggleCosts);
  costs.className = 'qcodex-cost';
  const breakdown = make('section','qcodex-bills');
  breakdown.setAttribute('aria-label','Model requests');
  breakdown.hidden = true;
  costs.setAttribute('aria-expanded','false');
  costs.title = 'See request costs for this window';
  const summary = make('p','');
  const amounts = make('ol','');
  const hideCosts = button('Close',toggleCosts);
  const refresh = button('Check pending',()=>{
    if (!valid()) return;
    for (const [id,line] of receipts) if (line.cc === null && !line.busy) void receipt(id);
  });
  const controls = make('div','qcodex-actions');
  controls.append(refresh,hideCosts);
  breakdown.append(make('strong','','Model requests in this window'),summary,amounts,
    make('p','','A goal may use several requests. /goal pause stops future turns. The current turn can finish and use more credits. Press Esc while Working to interrupt it. See API requests in Account Management for the full billing history.'),controls);
  breakdown.addEventListener('keydown',event=>{
    if (event.key==='Escape') { event.stopPropagation(); toggleCosts(); }
  });
  const end = button('End session', () => finish('Terminal closed.'));
  const files = button('Files', () => { if (same()) host.desktop.launch('files'); });
  top.append(label,saved,costs,files,end);
  const receipts = new Map();
  function toggleCosts() {
    apps?.hide(false);
    breakdown.hidden = !breakdown.hidden;
    costs.setAttribute('aria-expanded',String(!breakdown.hidden));
    if (breakdown.hidden) {
      costs.focus();
      return;
    }
    showReceipts();
    hideCosts.focus();
  }
  function showReceipts() {
    const lines = [...receipts.values()];
    const waiting = lines.filter(c => c.cc === null).length;
    const count = lines.length-waiting;
    const total = lines.reduce((n, c) => n+(c.cc ?? 0),0);
    costs.textContent = total.toLocaleString('en-US')+' CC'+(waiting?' · '+waiting+' pending':'');
    if (breakdown.hidden) return;
    refresh.hidden = !valid() || !waiting;
    refresh.disabled = !lines.some(c=>c.cc===null && !c.busy);
    summary.textContent = lines.length ? count+' settled, '+waiting+' pending. '+total.toLocaleString('en-US')+' CC settled.'
      : 'No model requests yet. Opening the terminal is free.';
    amounts.replaceChildren(...lines.map((c,i)=>{
      const row = make('li','');
      row.append(make('span','', (i+1)+'. '+c.label+' · '+c.time),make('strong','',c.cc===null?'Pending':c.cc.toLocaleString('en-US')+' CC'));
      return row;
    }).reverse());
  }
  function mark(call,kind,active,target) {
    if (receipts.has(call) || !valid()) return;
    receipts.set(call,{cc:null,busy:true,run:active,label:kind+' · '+target,time:new Date().toLocaleTimeString()});
    showReceipts();
  }
  async function receipt(call) {
    const entry = receipts.get(call);
    if (!entry || entry.cc !== null || !valid()) return;
    entry.busy = true;
    showReceipts();
    for (let n=0;valid() && n<15;n++) {
      if (n) await new Promise(resolve=>setTimeout(resolve,Math.min(10000,n*600)));
      if (!valid()) return;
      try {
        const info = await ctx.files.request('receipt',{resource:'qcodex',run:entry.run,call});
        if (!valid()) return;
        if (info.pending === false && Number.isSafeInteger(info.cc) && info.cc >= 0) {
          entry.cc = info.cc;
          entry.busy = false;
          showReceipts();
          return;
        }
      } catch { /* A delayed receipt stays pending. Never resubmit a model call. */ }
    }
    entry.busy = false;
    if (valid()) showReceipts();
  }
  const historyState = (message,kind) => {
    if (!valid()) return;
    if (kind==='saving') reminder?.clear();
    saved.dataset.state = kind;
    saved.textContent = message;
  };
  const retire = id => {
    if (id && owner()) void ctx.files.request('stop',{resource:'qcodex',run:id}).catch(()=>{});
  };
  async function connect() {
    ctx = await host.storage.accountFileContext();
    guard();
    if (ctx.owner !== account.public.sub) throw new Error();
    const registration = await ctx.files.request('start',{resource:'qcodex',model:selected});
    if (!valid() || !registration.run || registration.model !== selected) {
      retire(registration.run);
      throw new Error();
    }
    run = registration.run;
    accountMemory = registration.openviking;
    clearInterval(monitor);
    monitor = setInterval(() => { if (!same()) stop(); },350);
  }
  async function showHistory() {
    if (!valid() || manage.disabled) return;
    restore.disabled = choice.disabled = start.disabled = manage.disabled = true;
    status.textContent = 'Finding saved chats…';
    try {
      await connect();
      guard();
      const sessionId = run;
      const request = (op,fields) => ctx.files.request('history-'+op,{resource:'qcodex',run:sessionId,...fields});
      let {entries} = await request('list');
      guard();
      const panel = make('section','qcodex-card qcodex-chats');
      const note = make('p','qcodex-note');
      note.setAttribute('role','status');
      const list = make('ul','');
      const back = button('Back',()=>{
        if (!valid() || back.disabled || run !== sessionId) return;
        clearInterval(monitor);
        retire(sessionId);
        run = undefined;
        status.textContent = '';
        intro.replaceChildren(card);
        restore.disabled = choice.disabled = start.disabled = manage.disabled = false;
        manage.focus();
      });
      const mode = restore.checked
        ? 'Resume uses the model and reasoning saved with each chat, when recorded.'
        : 'Resume uses your starting model, '+profiles.get(selected)+'.';
      const guide = make('p','',mode+' Goals do not restart automatically. Use /goal to check status. Deleting a saved chat leaves your WebOS Files and billing receipts in place.');
      panel.append(make('h2','','Saved chats'), guide, back, note, list);
      function render() {
        list.replaceChildren();
        if (!entries.length) note.textContent = 'No saved chats.';
        for (const entry of entries) {
          const item = make('li','');
          const label = make('strong','',entry.title || 'Untitled');
          label.dir = 'auto';
          const when = new Date(entry.updated).toLocaleString();
          const summary = make('div','');
          summary.append(label,make('p','',entry.cwd+' · '+when));
          const choices = make('div','qcodex-actions');
          let picked;
          try { picked=savedChoice(entry); } catch { /* Leave malformed rows unavailable. */ }
          const resume = button('Resume',async()=>{
            const active=()=>valid()&&!closing&&!terminal&&run===sessionId&&resume.isConnected;
            if (!picked || back.disabled || !active()) return;
            list.inert = back.disabled = true;
            note.textContent = 'Checking the selected chat…';
            const pending=createHistory({files:ctx.files,valid:owner,run:sessionId,
              status:(...args)=>{if(history===pending)historyState(...args);}});
            try {
              const settings=await pending.prepare(picked,active);
              if (!active()) return;
              if (restore.checked && resumeProfile(settings)===null) {
                note.textContent='The saved model or reasoning level is unavailable. Go Back, choose a starting model and clear “Use saved model and reasoning on resume”.';
                return;
              }
              history=pending;
              void startShell(picked);
            } catch (error) {
              if (active()) note.textContent = error.code==='ESTALE'
                ? 'The chat changed. Go back and reopen the list.'
                : 'Could not open this chat. Check your connection and try again.';
            } finally {
              if (history!==pending) void pending.close().catch(()=>{});
              if (active()) {
                list.inert = back.disabled = false;
                resume.focus();
              }
            }
          });
          resume.disabled=!picked;
          const cancel = button('Cancel',()=>{ choices.replaceChildren(resume,remove); remove.focus(); });
          const confirm = button('Delete permanently',async()=>{
            if (back.disabled || !valid() || run !== sessionId || !confirm.isConnected) return;
            back.disabled = true;
            list.inert = true;
            note.textContent = 'Deleting saved chat…';
            try {
              await request('delete',{path:entry.path,expected:entry.sha256,nameVersion:entry.nameVersion,
                ...(entry.goalVersion ? {goalVersion:entry.goalVersion} : {})});
              if (!valid() || run !== sessionId) return;
              ({entries} = await request('list'));
              if (!valid() || run !== sessionId) return;
              note.textContent = 'Saved chat deleted.';
              render();
            } catch (error) {
              if (valid()) note.textContent = error.status === 409
                ? 'The chat changed. Go back and reopen the list.'
                : 'Could not confirm deletion. Go back and reopen the list.';
            } finally {
              list.inert = back.disabled = false;
              if (valid()) back.focus();
            }
          });
          confirm.className = 'qcodex-danger';
          const remove = button('Delete…',()=>{ choices.replaceChildren(cancel,confirm); cancel.focus(); });
          remove.className = 'qcodex-secondary';
          choices.append(resume,remove);
          item.append(summary,choices);
          list.append(item);
        }
      }
      render();
      intro.replaceChildren(panel);
      back.focus();
    } catch {
      retire(run);
      run = undefined;
      if (!valid()) return;
      status.textContent = 'Could not list your chats. Check your sign-in and try again.';
      restore.disabled = choice.disabled = start.disabled = manage.disabled = false;
    }
  }
  // Each additional GPU has its own server-enforced model binding. Keep
  // history and desktop tools on the original session through a switch.
  const routes = new Map();
  async function route(target) {
    guard();
    if (closing || !profiles.has(target)) throw Error();
    if (routes.has(target)) return routes.get(target);
    const bound = await ctx.files.request('start',{resource:'qcodex',model:target});
    if (!valid() || closing || !bound.run || bound.model !== target) {
      retire(bound.run);
      throw Error();
    }
    routes.set(target,bound.run);
    return bound.run;
  }
  function stop() {
    if (signal.aborted) return;
    clearInterval(monitor);
    turns.abort();
    life.abort();
    showReceipts();
    vm?.stop();
    home?.close();
    // Already accepted writes can finish after the window closes, while the
    // authenticated account is unchanged. Never keep a model request alive.
    for (const id of routes.values()) retire(id);
    routes.clear();
    if (history) void history.close().catch(()=>{}).finally(()=>retire(run));
    else retire(run);
    if (!same()) {
      screen?.terminal.reset();
      root.replaceChildren(make('p','qcodex-note','This account session ended.'));
    }
  }
  async function finish(message) {
    if (closing || signal.aborted) return;
    closing = true;
    turns.abort();
    python.hidden=loading.hidden=true;
    state('closed','Closing Linux…');
    end.disabled = true;
    let lost = false;
    try {
      // Stop execution first. Only already received history may still flush.
      vm?.stop();
      await history?.flush();
    } catch { lost = true; }
    stop();
    state('closed', (lost ? 'Some chat history could not be saved. ' : '')+message+' Reopen qcodex to start again.');
  }
  host.onDispose(stop);
  function canSend(bytes) {
    return valid() && !closing && !!pty && input.state==='ready' && warm.accepts(bytes);
  }
  function send(bytes) {
    if (!canSend(bytes)) return;
    // Terminal shortcuts belong to the foreground program. They never disconnect the editor.
    void pty.write(bytes).catch(() => { if (valid()) state('ready','Input could not be sent. Check the terminal.'); });
  }
  const python=make('div','qcodex-loading');
  const pyText=make('span','','Loading Python…');
  pyText.setAttribute('role','status');
  const pyProgress=make('progress','');
  pyProgress.setAttribute('aria-label','Starting Python');
  const pyRetry=button('Retry',()=>preparePython());
  pyRetry.hidden=python.hidden=true;
  python.append(pyText,pyProgress,pyRetry);
  async function preparePython(){
    python.hidden=pyProgress.hidden=false;
    pyRetry.hidden=true;
    python.dataset.phase='loading';
    pyText.textContent='Loading Python…';
    try{
      // Isolated mode ignores startup files and the user's workspace.
      const result=await vm.exec('/usr/bin/python3',['-I','-c','import sys; print(sys.version.split()[0])'],
        {cwd:'/workspace',signal:turns.signal});
      if(turns.signal.aborted)return;
      const version=String(result.stdout).trim();
      if(result.exitCode!==0||!/^3\.\d+\.\d+$/.test(version))throw Error();
      python.dataset.phase='ready';
      pyText.textContent='Python '+version+' ready · Type python3';
    }catch{
      if(turns.signal.aborted)return;
      python.dataset.phase='failed';
      pyText.textContent='Could not start Python';
      pyRetry.hidden=false;
    }finally{pyProgress.hidden=true;}
  }
  const loading=make('div','qcodex-loading');
  const progress=make('progress','');
  progress.setAttribute('aria-label','Starting qcodex');
  const stage=make('span','', 'Starting Linux…');
  stage.setAttribute('role','status');
  const retry=button('Retry',()=>warm.start());
  retry.hidden=true;
  loading.append(stage,progress,retry);
  let warm,shell;
  function attach() {
    if(host.connectDesktop){
      apps=appsPanel(host,turns.signal,{documents:{documentQuery,findDocuments,convertRecording,flipPhotoCopy,flipVectorCopy},focus:()=>screen?.terminal.focus(),hideCosts:()=>{
        if(!breakdown.hidden)toggleCosts();
      }});
      desktop=apps.api;
      files.before(apps.toggle);
    }
    session = {cols:96,rows:28,inputStatus:()=>{
      const message=input.state==='ready' && reminder?.text();
      return message ? {...input,message} : input;
    }};
    terminal = mountTerminal({...host, terminal:{
      accountHome:()=>true, workspacePath:'/workspace',
      terminalSession:()=>session,
      sendTerminal:(_id, data)=>send(data),
      sendTerminalBytes:(_id, data)=>send(data),
      attachTerminalRenderer(_id, view) { renderer=view; return ()=>{renderer=null;}; },
      resizeTerminal(_id,cols,rows) {
        Object.assign(session,{cols,rows});
        if (pty && valid() && !closing) pty.resize(cols,rows);
      },
    }});
    screen = terminal.element.querySelector('[data-serial-view]');
    screen.dataset.architecture = 'aarch64';
    installSelection(screen,root,host.ui,turns.signal);
    intro.remove();
    root.append(top,breakdown,python,loading,warnings.element,terminal.element);
    if(apps)top.after(apps.strip,apps.panel);
  }
  async function startShell(initial) {
    if (!valid() || closing || terminal || (initial ? !history : start.disabled)) return;
    restore.disabled = choice.disabled = start.disabled = manage.disabled = true;
    status.textContent = 'Connecting to your WebOS account…';
    try {
      if (!initial) await connect();
      guard();
      attach();
      if (!initial) history = createHistory({files:ctx.files,valid:owner,run,status:historyState});
      reminder=resumeReminder(history,turns.signal,()=>renderer?.refreshStatus?.(),warnings.restore);
      const answers=fileAnswers(desktop,history,turns.signal);
      const submitted=resumeInput(screen.terminal.textarea,turns.signal,terminal.element,()=>{
        if (!canSend('\r')) return false;
        reminder.clear();
        answers.submitted();
      });
      const base = new URL('assets/qcodex/' + disk.disk.sha256 + '/',document.baseURI);
      const [{createKernel},{createAccountHome},wordcraft,gridcraft,deckcraft,pdfcraft,solidcraft,photocraft] = await Promise.all([
        import(new URL('dist/web.mjs',base).href),
        import(new URL('storage/browser/account-home.mjs',document.baseURI).href),
        wordcraftMcp(desktop,answers,turns.signal),
        gridcraftMcp(desktop,answers,turns.signal),
        deckcraftMcp(desktop,answers,turns.signal),
        pdfcraftMcp(desktop,answers,turns.signal),
        solidcraftMcp(desktop,answers,turns.signal),
        linkedPhotoMcp(desktop,answers,turns.signal),
        history.ready,
      ]);
      guard();
      home = createAccountHome({...ctx,valid,
        onChange:()=>window.dispatchEvent(new Event('codi-guest-files-changed'))});
      const device = projectFs(home,{valid,signal,notifyError:() => {
        if (valid()) host.ui.feedback('Could not save a file. Check for changes in Files.');
      }});
      const memoryRun=run;
      const memory=openvikingMcp(accountMemory,ctx.files,memoryRun,
        ()=>run===memoryRun&&valid()&&!closing);
      const providers=[...memory,...weatherMcp(desktop,forecast),...filesMcp(desktop,documentTool,answers,{audioTool,audioFailure}),...photocraft,...vectorMcp(desktop),...desktopMcp(desktop),...wordcraft,...gridcraft,...deckcraft,...pdfcraft,...solidcraft,...notebookMcp(desktop,turns.signal),...cadcraftMcp(desktop,answers),...opencadstudioMcp(desktop,answers),...guitarcraftMcp(desktop,answers)];
      const guest=appConnector(account).connect({
        desktop,providers,alive:()=>valid()&&!closing,signal:turns.signal,answers,warnings:warnings.show,
      });
      const command = webosCommand({selected,route,appCalls:guest.calls,files:ctx.files,run,valid:()=>(!initial||submitted())&&valid()&&!closing,lifetime:turns.signal,model:desktop?.model,
        choice:answers.begin,
        progress:message=>{ if (valid() && !closing) state('ready',message); },mark,bill:receipt});
      const exitId=crypto.randomUUID();
      const options=()=>({cols:session.cols,rows:session.rows,cwd:'/workspace',signal,
        env:{TERM:'xterm-256color',LANG:'C.UTF-8',PS1:'\\w $ ',PATH:bin+':'+'/usr/local/bin:/usr/bin:/bin:/run/kw/bin'}});
      warm=warmTerminal({
        signal:turns.signal,prepared:!initial,
        spawn:(startup,cwd='/workspace')=>spawnWarm(vm,{...options(),cwd},startup),
        display:data=>new Promise(resolve=>renderer.write(data,resolve)),
        attach:arm=>{pty=arm;arm.resize(session.cols,session.rows);},
        detach:()=>{pty=shell;shell.resize(session.cols,session.rows);},
        status:(phase,text)=>{
          if(phase==='attached')python.hidden=true;
          loading.dataset.phase=phase;
          loading.hidden=!text;
          stage.textContent=text;
          progress.hidden=phase!=='loading';
          retry.hidden=phase!=='failed';
        },
      });
      let opened=false;
      function ready(message='Terminal ready. WebOS Files are in /workspace.') {
        if (!valid() || closing) return;
        state('ready',message);
        screen.dataset.qcodexReady = 'true';
      }
      // Keep the initial account and history run bound to its original
      // model. The response bridge routes each actual request by its model.
      const profile=restore.checked ? resumeProfile : undefined;
      let picker=resumeCommand({history,valid,profile,initial,selected:()=>{
        opened=true;
        if (pty) ready();
      }});
      vm = await createKernel({
        // Keep each verified 512 KiB piece in the kernel's read-only cache.
        // Fetching two halves separately can download the same piece twice.
        distro:{kind:'http',url:new URL('linux.erofs',base).href,readOnly:true,chunkSize:512*1024},
        worker:true,cpus:1,signal,
        mounts:{'/workspace':device,'/opt/webos-qcodex-home/sessions':history.device},
        commands:{['qcodex_gate_'+exitId.replaceAll('-','')]:warm.launch,webos_responses:command,webos_resume:request=>reminder.select(picker,request),
          ...guest.commands,
          ...(desktop?{webos:desktopCommand(desktop,valid,turns.signal,exitId,()=>{guest.calls.reset();answers.reset();reminder.clear();warnings.clear();desktop.leaveModel?.();})}:{})},
      });
      if (!valid() || closing) { vm.stop(); return; }
      await installProfile(vm,selected,signal,guest.apps,providers);
      async function open(args){
        const config=options();
        if (initial) config.cwd=await resumeDirectory(initial,device);
        guard();
        if (closing) return;
        const next=await vm.spawn('/bin/bash',args,config);
        guard();
        if (closing) return;
        shell=pty=next;
        pty.resize(session.cols,session.rows);
      }
      const pipe=()=>shell.output.pipeTo(terminalOutput(()=>valid()&&!closing&&renderer,turns.signal),{signal});
      if (initial) state('waiting','Opening the selected chat…');
      await open(await prepareDesktopShell(vm,signal,exitId,selected,initial?.id,guest.config));
      if (closing) return;
      void preparePython();
      if (initial) {
        // Do not let buffered input from a cancelled or failed resume run
        // as Bash commands. Preserve the VM and its settings across PTYs.
        loading.hidden=true;
        if (opened) ready();
        await pipe();
        if (!valid() || closing) return;
        reminder.clear();
        pty=null;
        state('waiting','Returning to Bash…');
        const result=await shell.ended;
        if (!valid() || closing) return;
        const failed=!opened || result.type!=='exit' || result.code!==0;
        picker=resumeCommand({history,valid,profile});
        await open(returnShell());
        ready(failed?'The saved chat did not open. Check Saved chats and try again. Bash is ready.':undefined);
      } else {
        ready();
        screen.terminal.focus();
        void warm.start();
      }
      if (!closing) await pipe();
      if (valid()) await finish('Shell exited.');
    } catch {
      if (!same() || signal.aborted || closing) { if (!same()) stop(); return; }
      if (!terminal) {
        status.textContent = 'Could not connect. Check your sign-in and qcodex access, then try again.';
        restore.disabled = choice.disabled = start.disabled = manage.disabled = false;
      } else await finish(initial ? 'The saved chat could not be opened or continued.' : 'Linux stopped. Check your connection.');
    }
  }
  if (!same()) {
    restore.disabled = choice.disabled = start.disabled = manage.disabled = true;
    status.textContent = 'Sign in to WebOS to use qcodex.';
  }
  return {element:root, focus:()=>screen ? screen.terminal.focus() : intro.querySelector('button:not(:disabled)')?.focus(),
    dispose() { stop(); terminal?.dispose(); }};
}
