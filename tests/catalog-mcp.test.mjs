import test from 'node:test';
import assert from 'node:assert/strict';
import {appMcp} from '../app-mcp.mjs';
import {catalogMcp,catalogTools} from '../catalog-mcp.mjs';
import {desktopShell} from '../desktop.mjs';

const registered=(app,size=1)=>({app,tools:Array.from({length:size},(_,i)=>({
  name:'run_'+i,description:i===0?'Measure a plate':'Inspect the file',
  inputSchema:{type:'object',properties:{},additionalProperties:false},
}))});
const setup=(providers,apps=[])=>{
  const ac=new AbortController();
  const api={catalog:()=>apps};
  const [def]=catalogMcp(api,providers);
  const call=async(name,args={})=>{
    const {result}=await def.server({method:'tools/call',params:{name,arguments:args}},ac.signal);
    if(result.isError)throw Error(result.content[0].text);
    assert.ok(Buffer.byteLength(result.content[0].text)<8192);
    return JSON.parse(result.content[0].text);
  };
  return {call,def,ac};
};

test('catalog is built from live providers, includes apps without tools and never opens one',async()=>{
  const provider=registered('mycraft',2);
  const {call,def,ac}=setup([provider],[{id:'mycraft',name:'My Craft'},{id:'reader',name:'Reader'}]);
  provider.tools[0].description='Changed after registration';
  const list=await def.server({method:'tools/list'},ac.signal);
  assert.deepEqual(list.result.tools,catalogTools);
  const page=await call('app_index');
  assert.equal(page.providers,2);
  assert.equal(page.launchable,2);
  assert.equal(page.functions,6);
  assert.deepEqual(page.items.map(x=>[x.id,x.tools]),[['catalog',4],['mycraft',2],['reader',0]]);
  assert.equal(page.next,null);
  assert.deepEqual((await call('find_tools',{app:'mycraft',query:'ｍＥＡＳＵＲＥ'})).items,['mcp__mycraft__run_0']);
  assert.equal((await call('find_tools',{app:'reader'})).total,0);
  assert.equal((await call('describe_tool',{tool:'mcp__mycraft__run_0'})).definition.description,'Measure a plate');
  for (const args of [{scope:'all'},{scope:'index'},{scope:'named',apps:['mycraft']}])
    assert.deepEqual(await call('load_apps',args),{catalog_selection:args});
  for(const args of [{scope:'named'},{scope:'named',apps:['reader']},{scope:'named',apps:['mycraft','mycraft']},
                     {scope:'index',apps:['mycraft']},{scope:'other'},{scope:'all',extra:true}])
    await assert.rejects(call('load_apps',args));
  for(const args of [{app:'other'},{offset:-1},{offset:200},{offset:1.5},{query:'X'.repeat(161)}])
    await assert.rejects(call('find_tools',args));
  await assert.rejects(call('describe_tool',{tool:'mcp__read__run'}));
  ac.abort();
  await assert.rejects(call('app_index'),{name:'AbortError'});
});

test('bounded pages enumerate 32768 app tools once and reconstruct exact long Unicode definitions',async()=>{
  const providers=Array.from({length:128},(_,n)=>registered('a'+n,256));
  providers[0].tools[10].description='𐍈📄\n'.repeat(1400);
  const {call}=setup(providers,Array.from({length:183},(_,i)=>({id:'a'+i,name:'Test app '+i})));
  for(const [name,total] of [['app_index',184],['find_tools',32772]]) {
    let offset=0;
    const seen=new Set();
    do {
      const page=await call(name,{offset});
      assert.equal(page.total,total);
      assert.equal(page.offset,seen.size);
      assert.equal(page.complete,page.next===null);
      for(const v of page.items)seen.add(v.id??v);
      assert.deepEqual(page.next,seen.size===total?null:seen.size);
      offset=page.next;
    } while(offset!==null);
    assert.equal(seen.size,total);
  }
  let offset=0,definition='';
  do {
    const part=await call('describe_tool',{offset,tool:'mcp__a0__run_10'});
    assert.equal(part.offset,offset);
    assert.equal(part.complete,part.next===null);
    definition+=part.text;
    offset=part.next;
  } while(offset!==null);
  assert.deepEqual(JSON.parse(definition),providers[0].tools[10]);
  assert.throws(()=>setup([...providers,registered('overflow')]),/Too many/);
});

test('only registered app MCP calls can participate and catalog is absent without a desktop',()=>{
  assert.deepEqual(catalogMcp(null,[]),[]);
  assert.throws(()=>setup([registered('a'),registered('a')]),/registry/);
  assert.throws(()=>setup([registered('bad id')]),/Invalid/);
  assert.throws(()=>setup([registered('a',257)]),/registry/);
  const {def,ac}=setup([]);
  const guest=appMcp([def],()=>true,ac.signal);
  assert.deepEqual(Object.keys(guest.commands),['catalog_mcp']);
  const rc=desktopShell('12345678-90ab-4321-bcde-1234567890ab','qwen4-r730-gpu',undefined,guest.config);
  assert.ok(rc[5].includes('mcp__catalog'));
  assert.ok(!desktopShell('12345678-90ab-4321-bcde-1234567890ab','qwen4-r730-gpu',undefined,[])[5].includes('mcp__catalog'));
  ac.abort();
});
