// xterm lets a foreground TUI take the mouse. Keep plain text drags local
// while allowing its ordinary clicks, scrolling and keyboard shortcuts.
export function installSelection(surface,root,{make,feedback},signal) {
  const terminal=surface.terminal;
  const screen=surface.querySelector('.xterm-screen');
  if (!terminal||!screen||signal.aborted) return;
  const menu=make('div','qcodex-copy');
  const button=make('button','','Copy');
  button.type='button';
  menu.setAttribute('role','menu');
  button.setAttribute('role','menuitem');
  menu.append(button);
  menu.hidden=true;
  root.append(menu);
  const doc=surface.ownerDocument;
  let drag,selected='';
  const close=()=>{menu.hidden=true;selected='';};
  const capture={signal,capture:true};
  function cell(event) {
    const box=screen.getBoundingClientRect();
    if(!box.width||!box.height)return null;
    const col=Math.max(0,Math.min(terminal.cols,Math.round((event.clientX-box.left)*terminal.cols/box.width)));
    const row=Math.max(0,Math.min(terminal.rows-1,Math.floor((event.clientY-box.top)*terminal.rows/box.height)));
    return (row+terminal.buffer.active.viewportY)*terminal.cols+col;
  }
  doc.addEventListener('pointerdown',event=>{
    if(!menu.contains(event.target))close();
    drag=null;
    if(!event.isTrusted||event.pointerType!=='mouse'||!screen.contains(event.target))return;
    if(event.button===2){
      selected=terminal.getSelection();
      return;
    }
    if(event.button!==0||event.shiftKey||event.altKey||event.ctrlKey||event.metaKey||
       terminal.modes.mouseTrackingMode==='none')return;
    const start=cell(event);
    if(start==null)return;
    drag={start,id:event.pointerId,cols:terminal.cols,buffer:terminal.buffer.active};
  },capture);
  function update(event) {
    if(!drag||event.pointerId!==drag.id||!event.isTrusted)return;
    if(drag.cols!==terminal.cols||drag.buffer!==terminal.buffer.active){drag=null;return;}
    const end=cell(event);
    if(end==null)return;
    if(drag.start===end){
      if(drag.moved)terminal.clearSelection();
      return;
    }
    drag.moved=true;
    const start=Math.min(drag.start,end);
    terminal.select(start%drag.cols,Math.floor(start/drag.cols),Math.abs(end-drag.start));
  }
  doc.addEventListener('pointermove',event=>{if(event.buttons===1)update(event);},capture);
  doc.addEventListener('pointerup',event=>{
    update(event);
    if(!drag?.moved){drag=null;return;}
    // xterm forwards mouseup to the foreground app and clears its selection.
    // Restore the range after those listeners, unless another input took over.
    const last=drag;
    doc.defaultView.requestAnimationFrame(()=>{
      if(!signal.aborted&&last===drag){update(event);drag=null;}
    });
  },capture);
  doc.addEventListener('mousemove',event=>{
    if(terminal.modes.mouseTrackingMode==='none')return;
    // In any-motion mode even hovering over a selection counts as user input.
    if(drag?.moved||(!event.buttons&&terminal.hasSelection()&&screen.contains(event.target)))
      event.stopPropagation();
  },capture);
  surface.addEventListener('keydown',()=>{drag=null;},capture);
  doc.addEventListener('pointercancel',()=>{drag=null;},capture);
  surface.addEventListener('mousedown',event=>{
    if(event.button!==2||!selected)return;
    event.preventDefault();
    event.stopPropagation();
  },capture);
  surface.addEventListener('contextmenu',event=>{
    if(!event.isTrusted)return;
    const text=selected||terminal.getSelection();
    if(!text)return;
    event.preventDefault();
    event.stopPropagation();
    selected=text;
    menu.hidden=false;
    const box=root.getBoundingClientRect();
    const scaleX=box.width/root.offsetWidth,scaleY=box.height/root.offsetHeight;
    menu.style.left=Math.max(0,Math.min(root.clientWidth-menu.offsetWidth,(event.clientX-box.left)/scaleX))+'px';
    menu.style.top=Math.max(0,Math.min(root.clientHeight-menu.offsetHeight,(event.clientY-box.top)/scaleY))+'px';
    button.focus({preventScroll:true});
  },capture);
  button.addEventListener('click',async event=>{
    if(!event.isTrusted||menu.hidden||!selected||!surface.isConnected)return;
    const value=selected;
    close();
    terminal.focus();
    try{await navigator.clipboard.writeText(value);}
    catch{if(!signal.aborted)feedback('Copy was blocked. Check browser clipboard access.');}
  },{signal});
  menu.addEventListener('keydown',event=>{
    if(event.key==='Escape'){
      event.preventDefault();
      event.stopPropagation();
      close();
      terminal.focus();
    }
  },{signal});
  menu.addEventListener('focusout',close,{signal});
  doc.defaultView.addEventListener('blur',()=>{drag=null;close();},{signal});
  signal.addEventListener('abort',()=>{drag=null;close();menu.remove();},{once:true});
}
