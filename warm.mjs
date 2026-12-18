// Boot the actual interactive guest once, independently of the Bash PTY.
// No prompts, commands, or model requests are sent to the warming guest.
export function warmTerminal({signal,spawn,display,status,attach,detach}) {
  let phase='loading',current;
  function show(next,text){
    phase=next;
    if(!signal.aborted)status(next,text);
  }
  async function start(){
    if(current||signal.aborted)return;
    const instance=current={};
    show('loading','Loading qcodex · Bash is available');
    let text='',head='',decoder=new TextDecoder();
    const ready=new Promise(resolve=>instance.done=resolve);
    instance.wait=ready;
    try {
      const arm=instance.arm=await spawn();
      if(signal.aborted)return;
      for await(const bytes of arm.output){
        if(signal.aborted)break;
        if(phase==='attached'){
          await display(new Uint8Array(bytes));
          continue;
        }
        text+=decoder.decode(bytes,{stream:true});
        if(text.length>256*1024)throw Error('Startup screen overflow');
        if(phase==='ready')continue;
        if(!head&&text.includes('Loading native')){
          head='native';
          show('loading','Starting qcodex · Bash is available');
        }
        // The pinned CLI emits this OSC on its first idle transition.
        if(text.includes('\x1b]7501;state=idle:app=codex\x1b\\')){
          instance.connect=()=>{
            show('attached','');
            attach(arm);
            // The hidden PTY already timed out its initial terminal queries.
            // Never replay queries into a live command line.
            const begin=text.indexOf('\x1b[?2004h');
            const frame=text.slice(Math.max(0,begin)).replace(/\x1b\[(?:6n|c|\?u|\??\d+\$p)|\x1b\]1[01];\?\x1b\\/g,'');
            text='';
            return display('\x1b[2J\x1b[H'+frame);
          };
          show('ready','Ready · Type qcodex or qcodex resume');
        }
      }
    } catch {
      if(!signal.aborted)instance.arm?.close?.();
    } finally {
      const used=phase==='attached';
      current=null;
      if(used&&!signal.aborted)detach();
      show(used?'loaded':'failed',used?'':'qcodex failed to start · Bash is available');
      instance.done();
    }
  }
  async function launch({args,signal:cancel}){
    if(signal.aborted||cancel.aborted)return 75;
    if(phase==='loaded')return 76;
    if(phase!=='ready')return 75;
    if(args[0]!=='interactive')return 76;
    const item=current;
    await item.connect();
    await item.wait;
    return 0;
  }
  return {start,launch};
}
