import {appConfig,bindApps} from './app-mcp.mjs';
import {catalogMcp} from './catalog-mcp.mjs';

// One browser connector per signed-in desktop. Only the index and the
// launcher configuration are shared. Commands keep the host-provided
// workspace, editor, choice, cancellation and Responses state of their PTY.
const desktops=new WeakMap();

export function appConnector(account) {
  if(!account||typeof account!=='object')throw Error('A desktop session is required');
  if(!desktops.has(account))desktops.set(account,connector());
  return desktops.get(account);
}

function connector() {
  const menus=new Map(),ports=new Map();

  function connect({desktop,providers,alive,signal,answers,warnings}) {
    signal.throwIfAborted();
    if(!alive())throw Error('Desktop session ended');
    const apps=desktop?.catalog?.().map(({id,name})=>({id,name}));
    // Two workspaces may have different visible apps or different versions
    // of a schema. Never reuse a menu based only on an ID or a tool count.
    const key=JSON.stringify([apps??null,providers.map(({app,tools})=>[app,tools])]);
    let menu=menus.get(key);
    if(!menu) {
      const catalog=catalogMcp(apps?{catalog:()=>apps}:null,providers);
      const config=Object.freeze(appConfig([...providers,...catalog],'loopback'));
      menu={catalog,config,users:0};
    }
    const {commands:local,calls}=bindApps([...providers,...menu.catalog],alive,signal,answers,warnings);
    const port=Symbol();
    menus.set(key,menu);
    menu.users++;
    ports.set(port,local);
    signal.addEventListener('abort',()=>{
      ports.delete(port);
      if(--menu.users===0)menus.delete(key);
    },{once:true});
    // A port never enters a packet. Even two guests using identical call
    // IDs can reach only the routes bound when their own VM was created.
    const commands=Object.fromEntries(Object.keys(local).map(name=>[name,request=>
      ports.get(port)?.[name](request)??Promise.resolve(1)]));
    return {calls,commands,config:menu.config,apps};
  }

  return Object.freeze({connect});
}
