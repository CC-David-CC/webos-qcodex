import {desktopRequest} from './desktop.mjs';
import {appServer,refused,result} from './app-mcp.mjs';

// Express each instant using the selected place's offset at that instant.
// The observation and the forecast issue can cross a date or a DST boundary.
function placeClock(value) {
  if (!value.current?.time||!value.timezone) return value;
  try {
    const clock=new Intl.DateTimeFormat('en-US',{
      timeZone:value.timezone,timeZoneName:'longOffset',hourCycle:'h23',
      year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',
    });
    const zoned=raw=>{
      const instant=new Date(raw);
      const fields=Object.fromEntries(clock.formatToParts(instant).map(({type,value})=>[type,value]));
      const {year,month,day,hour,minute,second,timeZoneName}=fields;
      const offset=timeZoneName==='GMT'?'+00:00':timeZoneName.slice(3);
      const fraction=instant.getUTCMilliseconds()?instant.toISOString().slice(19,23):'';
      const local=year+'-'+month+'-'+day+'T'+hour+':'+minute+':'+second+fraction+offset;
      if (Date.parse(local)!==instant.getTime()) throw Error('Unknown local time');
      return local;
    };
    const time=zoned(value.current.time);
    const localTime=time.slice(0,16).replace('T',' ')+' '+value.timezone;
    return {...value,current:{...value.current,time,localTime},
      ...(value.issuedAt?{issuedAt:zoned(value.issuedAt)}:{})};
  } catch {
    // Keep the provider offset intact if time zone data is unavailable.
    return value;
  }
}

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
      const offer=value?.choices&&api.state?.()?.choices;
      const discard=offer&&offer.labels===value.choices?()=>{
        if(api.state()?.choices===offer)offer.dismiss();
      }:undefined;
      if(!discard)signal.throwIfAborted();
      if (value?.app!=='weather'||window!==undefined&&value.window!==String(window))
        throw Error('Wrong target');
      const reply=result(placeClock(value));
      // Signal only a pending choice in this terminal. Identical labels
      // from a later lookup, a dismissed offer or a forecast do not count.
      const labels=value.choices;
      if(!value.current&&Array.isArray(labels)&&labels.length>=2&&labels.length<=15&&
         Object.isFrozen(labels)&&labels===offer?.labels&&
         labels.every(label=>typeof label==='string'&&label.trim())&&new Set(labels).size===labels.length)
        reply._meta={'ksu.codes/awaitUserInput':'weather-place-v1'};
      return discard?{result:reply,discard}:{result:reply};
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
