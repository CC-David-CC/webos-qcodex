import assert from 'node:assert/strict';
import test from 'node:test';
import {desktopShell} from '../desktop.mjs';

function profile(servers, resume=false) {
  const args = desktopShell('019b019f-ae81-7c62-b098-000000000001','qwen4-r730-gpu',
    resume ? '019b019f-ae81-7c62-b098-000000000002' : undefined,
    servers.map(name => '[mcp_servers.' + name + ']'));
  const prefix = 'developer_instructions = ';
  const row = args[5].split('\n').find(line => line.startsWith(prefix));
  return JSON.parse(row.slice(prefix.length));
}

for (const resume of [false,true]) {
  test('SolidCraft in the '+(resume?'resumed':'new')+' guest describes the eight browser tools with a complete plate workflow',()=>{
    const guide=profile(['wordcraft','solidcraft'],resume);
    assert.match(guide,/new_design\(\{\}\) then inspect_design\(\{\}\)/);
    assert.match(guide,/1\. inspect_design\(\{\}\)\n2\. undo\(\{\}\)\n3\. measure\(\{"summary":true\}\)\n4\. inspect_design\(\{\}\)\n5\. redo\(\{\}\)\n6\. measure\(\{"summary":true\}\)/);
    assert.match(guide,/new_design\(\{"name":"TITLE"\}\) then inspect_design\(\{\}\)/);
    assert.match(guide,/A title is separate from the filename/);
    assert.match(guide,/a new solid called Jetty.*new_design\(\{"name":"Jetty"\}\)/);
    assert.match(guide,/pass it to BOTH new_design calls/);
    assert.match(guide,/Every confirmed save ends the link/);
    assert.match(guide,/document\.list.*document\.activate.*document_id/);
    assert.match(guide,/Finish building A before starting B/);
    assert.match(guide,/After the first save, use execute .*document\.list.*before reopening/);
    assert.match(guide,/return to an unchanged file opened or saved in this conversation/);
    assert.match(guide,/measured volume in mm³ next to EACH filename/);
    assert.match(guide,/Never resave to switch files/);
    assert.doesNotMatch(guide,/Do not open the original again|only when disconnected/);
    assert.match(guide,/Verify the original on its first reopen before editing/);
    assert.match(guide,/Leave the copy linked/);
    const args={WIDTH:72,HEIGHT:35,THICKNESS:6,NEW_THICKNESS:4,ID:9};
    const calls=Array.from(guide.matchAll(/execute\((\{"command":".+?\})\)/g),m=>
      JSON.parse(m[1].replace(/\b(WIDTH|HEIGHT|THICKNESS|NEW_THICKNESS|ID)\b/g,key=>args[key])));
    assert.deepEqual(calls.filter(x=>/^(sketch|solid|timeline)\./.test(x.command)),[
      {command:'sketch.create',params:{plane:'XY'}},
      {command:'sketch.rectangle.two_point',params:{p0:[0,0],p1:[72,35]}},
      {command:'sketch.finish',params:{}},
      {command:'solid.extrude',params:{distance:6}},
      {command:'timeline.edit',params:{feature:9,set:{'extent.distance':4}}},
    ]);
  });
  test('No SolidCraft workflow without the provider in the '+(resume?'resumed':'new')+' guest',()=>{
    assert.doesNotMatch(profile(['wordcraft','gridcraft'],resume),/mcp__solidcraft|solid\.extrude|extent\.distance|new_design\(/);
  });
}

test('the Prism workflow is present only with the SolidCraft provider and uses the permitted motor shape',async()=>{
  const {prismGuide}=await import('../solidcraft-prism.mjs');
  for(const resumed of [false,true]){
    const guide=profile(['solidcraft'],resumed);
    assert.ok(guide.endsWith(prismGuide));
    assert.match(guide,/each tool result count warnings/);
    assert.doesNotMatch(profile(['pdfcraft'],resumed),/Prism\.sc|motion\.motor_check|joint\.drive/);
    const examples=prismGuide.split('\n').filter(s=>s.startsWith('{"command"')).map(s=>JSON.parse(s));
    assert.deepEqual(examples.map(x=>x.command),['tolerance.study.evaluate','inspect.section.curves','inspect.value_at',
      'annotation.datum_system.list','motion.motor_check']);
    const p=examples.at(-1).params;
    assert.equal(p.supply.accepts_regeneration,true);
    assert.deepEqual(p.simulation.drives,[{joint:'Select',profile:{type:'ramp',duration:0.5,from:0,to:45}}]);
    assert.match(guide,/Explain every warning/);
    assert.match(guide,/supply.rejected_j/);
  }
});

test('Prism power comparisons have a self-contained simulation and leave the live joint alone', async()=>{
  const {prismGuide}=await import('../solidcraft-prism.mjs');
  const sections=new Map([...prismGuide.matchAll(/^([A-Z]+)\. ([\s\S]+?)(?=^[A-Z]+\. |(?![\s\S]))/gm)]
    .map(([,name,body])=>[name,body]));
  const motor=sections.get('MOTOR');
  assert.ok(motor,'The simulation needs its own recipe outside the edit steps');
  assert.doesNotMatch(motor+' '+sections.get('POWER'),/joint\.(?:drive|edit)|reverse true/);
  const examples=motor.split('\n').filter(line=>line.startsWith('{"command"')).map(JSON.parse);
  assert.deepEqual(examples.map(x=>x.command),['motion.motor_check']);
  assert.match(sections.get('POWER'),/leave it untouched/);
  assert.match(sections.get('TURN'),/until that copy is reopened/);
  for(const resumed of [false,true]){
    const text=profile(['wordcraft','solidcraft'],resumed);
    assert.equal(text.split(prismGuide).length,2);
    assert.match(text,/Comparing supplies or checking heat leaves the open design unchanged/);
    assert.match(text,/joint.edit and joint.drive both change the live design/);
    assert.doesNotMatch(profile(['wordcraft'],resumed),/Comparing supplies|Prism\.sc/);
  }
});

test('Prism fit uses the execute tool with a literal expression and finishes on the new file',()=>{
  for(const resume of [false,true]){
    const text=profile(['solidcraft'],resume);
    const match=text.match(/execute\((\{"command":"parameters\.change".*?\}\})\)/);
    assert.ok(match);
    assert.deepEqual(JSON.parse(match[1]),{command:'parameters.change',params:{name:'dial',expression:'93.50 mm'}});
    assert.match(text,/keep the requested copy open/);
    assert.match(text,/energy_summary/);
    assert.doesNotMatch(profile(['wordcraft'],resume),/93\.50 mm|energy_summary/);
  }
});
