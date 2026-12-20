import test from 'node:test';
import assert from 'node:assert/strict';
import {resumeInput} from '../resume.mjs';

test('a rejected key during startup cannot arm a restored chat',()=>{
  for(const touch of [false,true]){
    const events={},button={textContent:'Enter',addEventListener(type,fn){events[type]=fn;}};
    const area={ownerDocument:{},addEventListener(type,fn){events[type]=fn;}};
    area.ownerDocument.activeElement=area;
    const terminal={querySelectorAll:()=>[button]};
    let ready=false;
    const submitted=resumeInput(area,new AbortController().signal,terminal,()=>ready);
    const event={type:touch?'click':'keydown',isTrusted:true,key:'Enter'};
    events[event.type](event);
    assert.equal(submitted(),false);
    ready=true;
    events[event.type](event);
    assert.equal(submitted(),true);
  }
});
