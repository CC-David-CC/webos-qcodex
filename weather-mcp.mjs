import {desktopRequest} from './desktop.mjs';
import {appServer,refused,result} from './app-mcp.mjs';

// Use the same registered forecast schema and signed Desktop dispatcher as
// Weather. Only the Desktop window selector is outside the app's arguments.
export function weatherMcp(api,descriptor) {
  if (!api?.weather||!api.catalog().some(entry=>entry.id==='weather')) return [];
  if (descriptor.id!=='forecast') throw Error('Unexpected Weather command');
  const {id,description,parameters}=descriptor;
  const tool={name:id,description:description+
    ' Use the exact place text from the user. Never guess a region. Return choices and wait for a selection. Opens or reuses Weather. Includes local dates, Celsius, Fahrenheit and daily rain chances when available.',
    inputSchema:{...parameters,properties:{...parameters.properties,
      window:{type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER,description:'Exact Weather window number, only if specified.'}}}};
  const tools=[tool];
  const server=appServer(tools,async (name,{city,window},link,signal)=>{
    if (link!=null||name!==id) return {result:refused('Use a named place and a Weather window only.')};
    try {
      const argv=['weather',city,...(window===undefined?[]:['--window',String(window)])];
      const value=await desktopRequest(api,argv,signal);
      signal.throwIfAborted();
      if (value?.app!=='weather'||window!==undefined&&value.window!==String(window))
        throw Error('Wrong target');
      return {result:result(value)};
    } catch (error) {
      // Surface only known Desktop messages. Never forward an internal error,
      // arbitrary text from a service, or a user's saved location list.
      const windows=/^Choose a Weather window with --window NUMBER\. Available windows: ([1-9]\d*(?:, [1-9]\d*)*)\.$/.exec(error?.message);
      if (windows) return {result:refused('Ask which Weather window to use. Available windows: '+windows[1]+'.')};
      if (['Place not found. Include the region or country.','Weather request cancelled.',
          'Choose an open Weather window on this workspace. Restore it first if hidden.',
          'Finish the current Weather action first.','A Weather request is already in progress.'].includes(error?.message))
        return {result:refused(error.message)};
      return {result:refused('No forecast confirmed. Check the named place and Weather window. Do not retry automatically.')};
    }
  });
  return [{app:'weather',tools,server}];
}
