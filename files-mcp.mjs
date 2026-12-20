import {appServer,refused,result} from './app-mcp.mjs';

// The Files app owns the descriptor and search. Desktop owns the user choice,
// exact account file and editor. No app token or raw inventory enters the VM.
export function filesMcp(api,descriptor) {
  if(!api?.openDocument||!api.catalog().some(entry=>entry.id==='files'))return [];
  if(descriptor.id!=='open_document')throw Error('Unexpected Files command');
  const tools=[{name:descriptor.id,description:descriptor.description,inputSchema:descriptor.parameters}];
  const server=appServer(tools,async(name,{file},link,signal)=>{
    if(link!=null||name!==descriptor.id)return {result:refused('Choose a saved document.')};
    try {
      const outcome=await api.openDocument(file,signal);
      signal.throwIfAborted();
      return {result:result(outcome)};
    } catch(error) {
      signal.throwIfAborted();
      const known=[
        'Specify the exact DOCX, XLSX, PDF or DXF filename or /workspace/ path.',
        'Choose the saved document in Files, then use Apps to connect its editor.',
        'No saved file matches that exact name or path.',
        'Another editor is linked. Keep that document connected.',
        'The document or folder changed. Check the file in Files before continuing.',
        'This file already has a different or unavailable window. Check the editor first.',
      ];
      return {result:refused(known.includes(error?.message)?error.message:
        'Opening the document was not confirmed. Check Files and the editor. Do not retry automatically.')};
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
