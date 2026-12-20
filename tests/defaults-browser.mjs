// Real CLI and xterm with no account or model traffic. A separate process
// or an unused prepared PTY must not undo a saved model and effort.
import {path} from './history-fixture.mjs';

function choose(type,screen,label){
  const rows=screen.split('\n');
  const active=rows.find(row=>/^› \d+\./.test(row));
  const wanted=rows.find(row=>/^([› ] )?\d+\./.test(row)&&row.includes(label));
  if(!active||!wanted)throw Error('Missing picker row '+label);
  const index=row=>Number(row.match(/(\d+)\./)[1]);
  const steps=index(wanted)-index(active);
  type((steps<0?'\x1b[A':'\x1b[B').repeat(Math.abs(steps))+'\r');
}

export async function checkDefaults({scenario,api,type,until,prompt,picker,model}){
  const resume=scenario==='resume';
  const target=resume?'qwen4-r730-gpu':'nemochonk-llm-60-gpu';
  const first=resume?'/workspace/Documents/project1':scenario==='folder'?'/workspace/Documents':'/workspace';
  const next=first==='/workspace'?'/workspace/Documents':'/workspace';
  async function cd(folder){
    type('cd '+folder+'\r');
    await until(s=>s.trimEnd().endsWith(folder+' $'),'cd '+folder);
  }
  async function menu(current,restore){
    type(restore?'qcodex resume --last\r':'qcodex\r');
    const text=await until(s=>prompt(s)&&s.includes('YOLO mode')&&s.includes(current)&&
      (!restore||s.includes('Count the orange trees in row 1')),'launch '+current,150000);
    type('/model\r');
    const popup=await until(picker,'model picker');
    if(!popup.includes(current+' (current)'))throw Error('Unexpected active model');
    return {text,popup};
  }
  async function exit(folder){
    type('/exit\r');
    await until(s=>s.trimEnd().endsWith(folder+' $'),'exit',60000);
  }
  if(first!=='/workspace')await cd(first);
  const {popup}=await menu(model,resume);
  if(resume){
    const reads=api.calls.filter(c=>c.op==='history-read');
    if(reads.length!==1||reads[0].path!==path(1))throw Error('Unexpected chat body');
  }
  choose(type,popup,target);
  const levels=await until(s=>s.includes('Select Reasoning Level for '+target),'effort picker');
  choose(type,levels,'High ');
  const changed=await until(s=>prompt(s)&&s.includes('Model changed to '+target+' high'),'change');
  if(/F2|warning|⚠/i.test(changed))throw Error('Model settings warning');
  await exit(first);
  await cd(next);
  const {text}=await menu(target,false);
  if(!text.includes(target+' high'))throw Error('Lost reasoning effort');
  type('\x1b');
  await until(prompt,'return from picker');
  await exit(next);
}
