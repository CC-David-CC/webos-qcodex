import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {appMcp} from '../app-mcp.mjs';

// Run the configured Python stdio server with a local fake command child.
// Its reply tells us exactly which deadline the server assigned to the call.
const fake = String.raw`
import json, subprocess
class Child:
    returncode = 0
    def __init__(self,*args,**kwargs):
        pass
    def communicate(self,packet,timeout=None):
        data = json.loads(packet)
        request = data.get('request')
        return json.dumps(dict(result=dict(deadline=timeout), request=request)), None
    def kill(self):
        pass
    def wait(self):
        pass
subprocess.Popen = Child
`;

async function probe(app,name,args={}) {
  const tools=[{name:name||'list_documents',description:'fixture',inputSchema:{type:'object'}}];
  const {config}=appMcp([{app,tools,server(){}}],()=>true,new AbortController().signal);
  const [, ,code,provider]=JSON.parse(config.find(x=>x.startsWith('args = ')).slice(7));
  assert.equal(provider,app);
  const input={jsonrpc:'2.0',id:1,method:name?'tools/call':'tools/list'};
  if(name)input.params={name,arguments:args,_meta:{callId:'unit_1'}};
  const data=await new Promise((resolve,reject)=>{
    const p=spawn('python3',['-I','-B','-c',fake+code,app],{timeout:5000});
    let out='',err='';
    p.on('error',reject);
    p.stderr.on('data',b=>{err+=b;});
    p.stdout.on('data',b=>{
      out+=b;
      if(out.includes('\n'))p.stdin.end();
    });
    p.on('close',status=>{
      if(status!==0||!out)reject(Error(err||'Missing guest result'));
      else try {resolve(JSON.parse(out));} catch(error){reject(error);}
    });
    p.stdin.write(JSON.stringify(input)+'\n');
  });
  assert.equal(data.id,1);
  return [data.result.deadline,config.find(x=>x.startsWith('tool_timeout_sec'))];
}

test('only the awaited WordCraft launches can exceed the ordinary command limit',async()=>{
  for(const row of [
    ['wordcraft','new_document'],['wordcraft','open_document',{path:'/workspace/Notes.docx'}],
    ['files','open_document',{file:'/workspace/A.DOCX'}],['desktop','launch_app',{app:'wordcraft'}]
  ])assert.deepEqual((await probe(...row)),[null,'tool_timeout_sec = 86400']);
});

test('list, edit, save and other launches retain the short command deadline',async()=>{
  for(const row of [
    ['wordcraft',null],['wordcraft','save_document'],['wordcraft','execute'],
    ['desktop','launch_app',{app:'gridcraft'}],['desktop','focus_window'],
    ['files','open_document',{file:'/workspace/A.docx.pdf'}],['files','convert_audio'],
    ['files','open_document',{file:null}]
  ])assert.equal((await probe(...row))[0],125);
  for(const row of [['gridcraft','open_document'],['weather','forecast']])
    assert.deepEqual((await probe(...row)),[125,'tool_timeout_sec = 130']);
});
