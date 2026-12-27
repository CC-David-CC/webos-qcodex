import {photoOperands} from './photocraft-mcp.mjs';
import {appServer,refused,result} from './app-mcp.mjs';

// The client checks this out-of-band signal on a live Files result. Never
// use document contents or the assistant's words to decide goal progress.
function awaitingChoice(api,outcome) {
  const rows=outcome?.choices;
  if(outcome?.status!=='Choose a document location'||!Array.isArray(rows)||rows.length<2||rows.length>8)return false;
  const options=api.state?.()?.documents?.options;
  return options===rows&&rows.every(({path,folder})=>
    typeof path==='string'&&path.startsWith('/workspace/')&&typeof folder==='string')&&
    new Set(rows.map(r=>r.path)).size===rows.length;
}

// Both namespaces must use the same one-use literal reply, live chooser
// and checked Files opener. Only the final linked receipt differs.
export async function openSavedDocument(api,answers,file,signal,opened,editor) {
  try {
    const outcome=await (answers?.take(file,signal,editor)??api.openDocument(file,signal,undefined,undefined,undefined,editor));
    const offer=outcome?.choices&&api.state?.()?.documents;
    const discard=offer&&offer.options===outcome.choices?()=>{
      if(api.state()?.documents===offer)api.dismissDocuments();
    }:undefined;
    if(!discard)signal.throwIfAborted();
    const pending=awaitingChoice(api,outcome);
    if(opened&&!pending){
      discard?.();
      signal.throwIfAborted();
      return opened(outcome);
    }
    const reply=result(outcome);
    if(pending)reply._meta={'ksu.codes/awaitUserInput':'document-location-v1'};
    return discard?{result:reply,discard}:{result:reply};
  } catch(error) {
    signal.throwIfAborted();
    const known=[
      'The requested file does not match your selection. Reply with its full path.',
      'Specify the exact DOCX, XLSX, PPTX, PDF, SC, PCRAFT, DXF, Guitar Pro or MusicXML filename or /workspace/ path.',
      'Specify the exact DOCX, XLSX, PPTX, PDF, SC, PCRAFT or DXF filename or /workspace/ path.',
      'Choose the saved document in Files, then use Apps to connect its editor.',
      'No saved file matches that exact name or path.',
      'Another editor is linked. Keep that document connected.',
      'The document or folder changed. Check the file in Files before continuing.',
      'This file already has a different or unavailable window. Check the editor first.',
    ];
    return {result:refused(known.includes(error?.message)?error.message:
      'Opening the document was not confirmed. Check Files and the editor. Do not retry automatically.')};
  }
}

// The Files app owns the descriptor and search. Desktop owns the user choice,
// exact account file and editor. No app token or raw inventory enters the VM.
export function filesMcp(api,descriptor,answers,{audioTool,audioFailure}={}) {
  if(!api?.openDocument||!api.catalog().some(entry=>entry.id==='files'))return [];
  if(descriptor.id!=='open_document')throw Error('Unexpected Files command');
  const tools=[{name:descriptor.id,description:descriptor.description,inputSchema:descriptor.parameters}];
  // A workspace with an older Desktop retains its document tool. The
  // conversion tool requires the matching Files implementation on the host.
  if(api.convertAudio && audioTool?.id==='convert_audio' && typeof audioFailure==='function')
    tools.push({name:audioTool.id,description:audioTool.description,inputSchema:audioTool.parameters});
  const server=appServer(tools,async(name,args,link,signal,request)=>{
    if(link!=null)return {result:refused('Files does not accept editor links.')};
    if(name===descriptor.id)return openSavedDocument(api,answers,args.file,signal);
    if(!request||request.tool!=='mcp__files__convert_audio')
      return {result:refused('This conversion has no current request. Check Files before continuing.')};
    try {
      const saved=await api.convertAudio(args.file,args.output,signal,request);
      signal.throwIfAborted();
      return {result:result(saved)};
    } catch(error) {
      signal.throwIfAborted();
      return {result:refused(audioFailure(error))};
    }
  });
  return [{app:'files',tools,server}];
}

// Only compare a fresh standalone reply with the literal options currently on
// screen. Do not inspect command text, earlier messages or terminal keystrokes.
export function documentReply(offer,last) {
  if(!Array.isArray(offer?.options)||last?.role!=='user'||last.type!=='message'||last.content?.length!==1)return;
  const part=last.content[0];
  if(part?.type!=='input_text'||typeof part.text!=='string')return;
  const matches=offer.options.filter(option=>part.text===option.path||part.text===option.folder);
  if(matches.length===1)return {offer,index:offer.options.indexOf(matches[0])};
}

// This can only narrow a tool call. One named recording and one named
// destination must match literally. Do not synthesize a path or run a
// command from text. All writes still require the current broker operation.
function audioOperands(text) {
  if(typeof text!=='string'||!/\b(?:convert(?:ed|ing)?|transcod(?:e|ed|ing))\b/iu.test(text)||
     !/\.(?:wav|flac)\b/iu.test(text))return;
  if(text.length>8192||/[\r\n]/u.test(text)||text.match(/\.(?:flac|wav)\b/igu).length!==2)return {};
  const ask=text.replace(/\b(?:do not|don['’]t|never) (?:overwrite|replace|change|delete)\b/igu,'');
  if(/\b(?:not|instead of|never|except|don['’]t)\b/iu.test(ask)||/\sor\s/iu.test(ask))return {};
  const start=text.indexOf('/workspace/');
  if(start<1||start!==text.lastIndexOf('/workspace/')||!/\s|"/u.test(text[start-1]))return {};
  const source=/^(\/workspace\/[^"]+?\.(?:wav|flac))("?)\s+(?:be (?:converted|transcoded) )?(?:to|into|as|and save (?:it )?as)\s+/iu.exec(text.slice(start));
  if(!source||(text[start-1]==='"')!==Boolean(source[2]))return {};
  const target=/^("[^"]+\.(?:wav|flac)"|[^"/]+\.(?:wav|flac))(?=$|[,.!?](?:\s|$)|\s)/iu.exec(text.slice(start+source[0].length));
  if(!target)return {};
  const output=target[1].startsWith('"')?target[1].slice(1,-1):target[1];
  if(output.includes('/')||/\.wav$/iu.test(source[1])===/\.wav$/iu.test(output))return {};
  return {audio:{file:source[1],output}};
}

// Recognize direct, single-target replies only. Never fill in a missing
// argument, look back into the transcript or infer a region or a folder.
// Ordinary multi-step work remains with QCodex. Comparing a complete
// operand matters here ("Team Brief.docx" is not "Brief.docx").
export function replyTarget(text) {
  const operands=photoOperands(text)??audioOperands(text);
  if(operands)return operands;
  if(!text||text.length>2059||/[\r\n]/u.test(text))return;
  const quoted=value=>/^"[^"]+"$/u.test(value)?value.slice(1,-1):value;
  const clean=text.trim().replace(/[.!?]$/u,'').replace(/ please$/iu,'');
  const ask=clean.replace(/^(?:(?:can|could|would) you |please )/iu,'');
  if(/\b(?:not|instead of|never|except|don['’]t)\b/iu.test(ask)||/\sor\s/iu.test(ask))return {};
  const files=ask.match(/\.(?:docx|xlsx|pptx|pdf|sc|pcraft|dxf)(?=["\s]|$)/igu);
  if(files){
    if(files.length!==1)return {};
    const line=ask.replace(/^(?:open|find|show(?: me)?|view) /iu,'');
    const cut=line.indexOf(files[0])+files[0].length;
    let name=line.slice(0,cut),end=line.slice(cut);
    if(name.startsWith('"')&&end.startsWith('"')){
      name=name.slice(1);
      end=end.slice(1);
    }else if(name.startsWith('the ')&&end.startsWith(' file')){
      name=name.slice(4);
      end=end.slice(5);
    }
    if(end&&line===ask)return {};
    const clause=end.split(/, | and /iu)[0];
    if(/\.pcraft$/iu.test(name)&&/^ in PhotoCraft$/iu.test(clause))return {name};
    if(!clause||/^ in (?:WordCraft|GridCraft|DeckCraft|PDFCraft|SolidCraft|CADCraft)$/iu.test(clause))return {name};
    const directory=/^ (?:in|from) (.+)$/iu.exec(clause)?.[1];
    return directory?{name,directory:quoted(directory)}:{};
  }
  const base=ask.replace(/^(?:tell me |show (?:me )?)?(?:the )?/iu,'');
  const location=/^(?:(?:(?:what(?:'s| is| will)(?: the)? )?(?:forecast|weather|temperature)(?: forecast| be)?|will it (?:rain|snow)(?: tomorrow| today)?) (?:in|at|for)|how (?:hot|cold|warm) is(?: it in)?) (.+)$/iu.exec(base);
  if(location){
    const match=/^(.+) (?:in|on) (?:Weather )?window ([1-9][0-9]*)$/iu.exec(location[1]);
    const place=quoted((match?.[1]??location[1]).replace(/ (?:today|tomorrow|tonight)$/iu,''));
    return {place:place.normalize('NFC').toLowerCase(),window:match?.[2]};
  }
  // Exact short answers may be place labels or bare folder names. They
  // cannot be used to connect a file by its basename.
  if(text.length<=120&&!/[?!]/u.test(text))
    return {place:text.normalize('NFC').toLowerCase(),folder:text};
}

// Interpret only a complete standalone number or ordinal. Never look for
// an index inside the provider's message, CLI prompt or a longer request.
function numbered(text) {
  if(/^(?:[1-9]|1[0-5])$/u.test(text))return Number(text)-1;
  const word=/^(?:the )?([a-z]+)(?: one)?$/i.exec(text)?.[1]?.toLowerCase();
  if(!word)return;
  const i=['first','second','third','fourth','fifth','sixth','seventh','eighth',
    'ninth','tenth','eleventh','twelfth','thirteenth','fourteenth','fifteenth'].indexOf(word);
  if(i>=0)return i;
}

// Enter in this terminal is the only way to arm a reply. A title, a prior
// message echoed by the CLI or a new model turn cannot choose a duplicate.
// Recheck the fresh rollout append at dispatch, after the stream confirms
// this specific Files call. Never pass a selection to other tools or Bash.
export function fileAnswers(api,history,signal) {
  let mark,claim,timer,limit,question,choose,conversation,previous;

  // Keep only this terminal's last delivered, still visible MCP question.
  // The object identity rejects a refresh even with byte-identical labels.
  function offered(call,tool,result) {
    const kind=result._meta['ksu.codes/awaitUserInput'];
    const weather=tool==='mcp__weather__forecast'&&kind==='weather-place-v1';
    if(!weather&&!(tool==='mcp__files__open_document'&&kind==='document-location-v1'))return;
    const {choices,documents}=api.state();
    const display=weather?choices:documents;
    const rows=weather?display?.labels:display?.options;
    if(!conversation||!previous||!rows||choices?.labels?.length&&documents?.options)return;
    const text=result.content[0].text, body=JSON.parse(text);
    if(JSON.stringify(body.choices)!==JSON.stringify(rows))return;
    clearTimeout(timer);
    question={thread:conversation,turn:previous,call,kind,text,display,rows,tool,weather,
      window:body.window,until:performance.now()+120000};
    timer=setTimeout(()=>{question=undefined;},120000);
  }
  function selected(tool,args,cancel,link) {
    if(!choose)return;
    const select=choose;
    choose=undefined;
    return link==null&&select(tool,args,cancel);
  }
  function bindNumber(index,offer,fresh,thread,turn,text,id) {
    const {ticket,after}=fresh, previousTurn=previous;
    choose=(tool,args,signal)=>{
      const {choices,documents}=api.state();
      if(!api.beginFileInput()||tool!==offer.tool||offer.thread!==thread||offer.turn!==previousTurn||
         performance.now()>=offer.until||choices?.labels?.length&&documents?.options)return false;
      const {rows,display,weather}=offer;
      if((weather?choices:documents)!==display||rows!==(weather?display.labels:display.options))return false;
      const row=rows[index];
      if(!row||!args||!after(thread,turn,text,id,undefined,offer))return false;
      if(weather){
        if(!rows.includes(args.city)||Object.keys(args).some(k=>k!=='city'&&k!=='window')||
           args.window!==undefined&&(!Number.isSafeInteger(args.window)||String(args.window)!==offer.window)||
           !api.directory(false,true).some(w=>w.app==='weather'&&w.window===offer.window&&w.access==='forecast'))return false;
        if(args.city!==row){
          // The provider picked a different member of this same list. Nothing
          // ran. Consume the ticket and leave the current question visible.
          // No discard hook or new numbered authorization accompanies it.
          try{ticket.verify(signal,thread,turn);}catch{return false;}
          const reply=result({app:'weather',window:offer.window,choices:rows,
            next:'No selection was made. Ask for the full place label and stop.'});
          reply._meta={'ksu.codes/awaitUserInput':'weather-place-v1'};
          return {result:reply};
        }
        limit.check=cancel=>{
          if(cancel!==signal)return;
          ticket.verify(cancel,thread,turn);
          return {place:row.normalize('NFC').toLowerCase(),window:args.window===undefined?undefined:offer.window};
        };
      }else{
        if(!ticket.open||Object.keys(args).length!==1||!rows.some(option=>option.path===args.file))return false;
        if(args.file!==row.path){
          // A different listed path can only ask for clarification. Consume
          // the reply without opening a file or reissuing unchecked paths.
          try{ticket.verify(signal,thread,turn);}catch{return false;}
          const reply=result({status:'No document opened',next:'Ask for the full document path and stop.'});
          reply._meta={'ksu.codes/awaitUserInput':'document-location-v1'};
          return {result:reply};
        }
        claim=(file,cancel)=>{
          if(cancel!==signal||file!==row.path)throw Error('Selection changed');
          return ticket.open(file,cancel,thread,turn,index);
        };
      }
      return true;
    };
  }

  function reset() {
    clearTimeout(timer);
    if(limit)delete limit.check;
    limit=undefined;
    question=choose=mark=claim=undefined;
  }
  signal.addEventListener('abort',reset,{once:true});
  function submitted() {
    const offer=question;
    reset();
    if(signal.aborted)return;
    const ticket=api?.beginFileInput?.();
    const restored=history.restored?.()===true||ticket?.hasChoice===true||!!offer;
    if((!ticket||ticket.linked)&&!restored)return;
    mark={ticket,restored,offer,after:history.submittedInput()};
    timer=setTimeout(()=>{
      const expired=mark?.restored;
      reset();
      if(expired)mark={restored:true};
    },120000);
  }
  function begin(last,thread,turn,objective) {
    const pick=beginChoice(last,thread,turn,objective);
    conversation=thread;
    previous=turn;
    const part=last?.role==='user'&&last.type==='message'&&last.content?.length===1?last.content[0]:null;
    const text=objective?.output??(part?.type==='input_text'?part.text:null);
    const photo=photoOperands(text);
    if(photo?.vector)return {...pick,vector:photo.vector};
    if(photo)return {...pick,photo:photo.photo??{}};
    const bound=audioOperands(text);
    return bound?{...pick,recording:bound.audio??{}}:pick;
  }
  function beginChoice(last,thread,turn,objective) {
    const fresh=mark;
    mark=claim=choose=undefined;
    const {documents:waiting,choices}=api?.state?.()??{};
    const part=last?.type==='message'&&last.role==='user'&&Array.isArray(last.content)&&
      last.content.length===1?last.content[0]:null;
    const text=part?.type==='input_text'&&typeof part.text==='string'?part.text:'';
    const pick=documentReply(waiting,last);
    const explicit=!!pick||text.startsWith('/workspace/');
    const index=numbered(text);
    if(index!==undefined&&(fresh?.offer||waiting||choices?.labels?.length||fresh?.restored)){
      limit={};
      if(!objective&&fresh?.ticket&&fresh.offer&&thread&&turn&&
         (!pick||index===pick.index)&&fresh.ticket.offer===waiting)
        bindNumber(index,fresh.offer,fresh,thread,turn,text,last.id);
      return {waiting,limit,selectionOnly:true};
    }
    // Even an unverified literal can prevent a wrong open. Only verified
    // input below may consume a selection or start a new search.
    if(!fresh){
      if(choices?.labels?.length||question)return {waiting,selectionOnly:explicit,limit:{}};
      return waiting||explicit?{waiting,selectionOnly:explicit}:undefined;
    }
    const {ticket,after,restored}=fresh;
    if(restored||(!explicit&&(audioOperands(text)||photoOperands(objective?.output??text)))){
      // Require the same fresh keyboard witness for a direct recording pair
      // in a new chat. Earlier restrictions still require a fresh user turn.
      // No text is read from saved answers or from the display hint.
      limit={};
      if(!ticket||!thread||!turn||signal.aborted||ticket.offer!==waiting)
        return {limit,selectionOnly:explicit||!!documentReply(ticket?.offer,last)};
      if(!explicit){
        const id=last?.id;
        limit.check=cancel=>{
          ticket.verify(cancel,thread,turn);
          const kind=after.intent(thread,turn,text,id,objective);
          if(kind==='goal')return {ordinary:true};
          if(kind==='text')return replyTarget(text)??(fresh.offer||waiting||choices?.labels?.length?{}:{ordinary:true});
        };
        return {limit,waiting};
      }
      if(!ticket.open||text.length>2059)return {limit,selectionOnly:true};
      // An attempted forecast or different open must retire this path
      // ticket even if a second call in the batch would match.
      const messageId=last.id;
      limit.check=cancel=>{
        claim=undefined;
        ticket.verify(cancel,thread,turn);
        if(after(thread,turn,text,messageId))return {listOnly:pick?waiting.options[pick.index].path:text};
      };
    }
    if(!thread||!turn||signal.aborted||ticket.offer!==waiting||!text||text.length>2059){
      if(explicit||documentReply(ticket.offer,last))return {selectionOnly:true};
      return;
    }
    if(!explicit&&!ticket.search)return;
    const id=last.id;
    claim=(file,cancel,editor)=>{
      // A declined reply must never fall back to a different unique file.
      if(!after(thread,turn,text,id))
        throw Error('The document or folder changed. Check the file in Files before continuing.');
      if(!explicit)return ticket.search(file,cancel,thread,turn,editor);
      if(!pick&&text!==file)
        throw Error('The requested file does not match your selection. Reply with its full path.');
      return ticket.open(file,cancel,thread,turn,pick?.index,editor);
    };
    return {waiting,selectionOnly:explicit,...(restored?{limit}:{})};
  }
  function take(file,cancel,editor) {
    const current=claim;
    if(!current||signal.aborted)return;
    reset();
    cancel.throwIfAborted();
    return current(file,cancel,editor);
  }
  return {submitted,begin,take,reset,selected,offered};
}
