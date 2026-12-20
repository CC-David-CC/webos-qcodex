// Boot the actual interactive guest once, independently of the Bash PTY.
// No prompts, commands, or model requests are sent to the warming guest.
const idle='\x1b]7501;state=idle:app=codex\x1b\\';
const threadId=/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/;

// Fresh interactive sessions add a thread title to the project name. The
// native client starts sending a UUID when the same thread_id that
// enables /model becomes available. Keep the ID out of xterm, including later
// activity titles and new chats. Let named titles and other OSCs pass through.
function startupOutput(configured) {
  const decoder=new TextDecoder();
  let pending='';
  return bytes=>{
    const data=pending+decoder.decode(bytes,{stream:true});
    // OSC 0 can split anywhere, including the terminating ESC backslash.
    // The CLI bounds each title part (48 for a thread, 32 for a project).
    const end=data.search(/\x1b(?:\](?:0(?:;[^\x1b\x07]{0,256}\x1b?)?)?)?$/);
    pending=end<0?'':data.slice(end);
    return (end<0?data:data.slice(0,end)).replace(/\x1b\]0;([^\x1b\x07]*)(?:\x07|\x1b\\)/g,(raw,title)=>{
      const id=threadId.exec(title);
      if(!id)return raw;
      if(id.index===0&&title.slice(id[0].length).startsWith(' | '))configured();
      return '';
    });
  };
}

async function close(arm) {
  try { await arm?.close?.(); } catch {}
}

export function warmTerminal({signal,spawn,display,status,attach,detach,prepared=true}) {
  let phase=prepared?'loading':'loaded',current,foreground=false;
  function show(next,text){
    phase=next;
    if(!signal.aborted)status(next,text);
  }
  async function start(request){
    if(current||signal.aborted||(!request&&phase==='loaded'))return;
    // Bash remains usable during preloading. On a later invocation its
    // foreground gate is waiting for this specific shell directory.
    const loading=label=>show('loading',label+(request?' · Wait for the prompt':' · Bash is available'));
    const instance=current={};
    loading('Loading qcodex');
    let text='',head='',configured=false;
    const decode=startupOutput(()=>{configured=true;});
    const startup=new AbortController();
    const active=AbortSignal.any([signal,startup.signal,...(request?[request.cancel]:[])]);
    // A missing startup signal must fail with a retry, never assume success.
    const timer=setTimeout(()=>startup.abort(),5*60_000);
    instance.wait=new Promise(resolve=>instance.done=resolve);
    try {
      const pending=spawn(active,request?.cwd);
      const cancelled=new Promise(resolve=>active.addEventListener('abort',()=>resolve(null),{once:true}));
      const arm=instance.arm=await Promise.race([pending,cancelled]);
      if(!arm){
        // If the VM was slow to open, retire the old PTY even after a retry.
        void pending.then(close,()=>{});
        return;
      }
      active.throwIfAborted();
      await arm.output.pipeTo(new WritableStream({write(bytes){
        const data=decode(bytes);
        if(phase==='attached')return data && display(data);
        text+=data;
        if(text.length>256*1024)throw Error('Startup screen overflow');
        if(phase==='ready')return;
        if(!head&&text.includes('Loading native')){
          head='native';
          loading('Starting qcodex');
        }
        // The first idle transition can precede session configuration.
        if(!text.includes(idle)||!text.includes('\x1b[?2004h'))return;
        if(!configured){
          if(head!=='configuring'){
            head='configuring';
            loading('Configuring qcodex');
          }
          return;
        }
        clearTimeout(timer);
        instance.retire=()=>{
          show('loaded','');
          startup.abort();
        };
        instance.connect=()=>{
          show('attached','');
          attach(arm);
          // The hidden PTY already timed out its initial terminal queries.
          // Never replay queries into a live command line.
          const begin=text.indexOf('\x1b[?2004h');
          const frame=text.slice(begin).replace(/\x1b\[(?:6n|c|\?u|\??\d+\$p)|\x1b\]1[01];\?\x1b\\/g,'');
          text='';
          return display('\x1b[2J\x1b[H'+frame);
        };
        if(request)return instance.connect();
        show('ready','Ready · Type qcodex or qcodex resume');
      }}),{signal:active});
    } catch {
      void close(instance.arm);
    } finally {
      clearTimeout(timer);
      const used=phase==='attached';
      current=null;
      if(used&&!signal.aborted)detach();
      if(request){
        request.attached=used;
        show('loaded','');
        // A rejected profile must return to Bash with its actual error.
        const profile=/^(?:Unsupported qcodex (?:model in this terminal|reasoning effort for this model)|Cannot read the qcodex settings in this terminal)\. Check config\.toml\.\r?\n?$/;
        if(!used&&!active.aborted&&profile.test(text))await display(text);
      }else if(phase!=='loaded')show(used?'loaded':'failed',used?'':'qcodex failed to start · Bash is available');
      instance.done();
    }
  }
  async function launch({args,signal:cancel,cwd}){
    if(signal.aborted||cancel.aborted||foreground||!['ready','loaded'].includes(phase))return 75;
    if(args[0]==='separate'&&phase==='ready')current.retire();
    if(args[0]!=='interactive')return 76;
    // Use the kernel's actual working directory. Never parse a typed command
    // or interpolate folder names into Bash. Resume keeps its own selector.
    if(!cwd?.startsWith('/'))return 74;
    if(phase==='ready'&&cwd==='/workspace'){
      const item=current;
      await item.connect();
      await item.wait;
      return 0;
    }
    foreground=true;
    try{
      if(phase==='ready'){
        const item=current;
        item.retire();
        await item.wait;
      }
      if(signal.aborted||cancel.aborted)return 75;
      const request={cwd,cancel};
      await start(request);
      return request.attached?0:74;
    }finally{foreground=false;}
  }
  function accepts(data){
    // A cold foreground launch still owns the Bash PTY until attach.
    // Never let an early prompt or paste become a queued shell command.
    return !foreground||phase==='attached'||data==='\x03';
  }
  return {start:()=>start(),launch,accepts};
}
