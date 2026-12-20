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

for (const resume of [false,true]) test('WordCraft draft and append examples survive the '+(resume?'resume':'new')+' profile', () => {
  const rules = profile(['files','wordcraft'], resume);
  const draft = rules.match(/Call type_text with (\{.+?\}), then select_text with (\{.+?\}), then execute with (\{.+?\})\. Format the title last/);
  assert.ok(draft);
  const [text,selection,format] = draft.slice(1).map(s => JSON.parse(s));
  assert.equal(text.paragraphs,true);
  const paragraphs = text.text.split('\n');
  assert.equal(paragraphs.length,3);
  assert.ok(paragraphs.every(p => p.length > 0));
  assert.deepEqual(selection,{text:paragraphs[0]});
  assert.deepEqual(format,{command:'format.set',params:{props:{bold:true}}});
  const append = rules.match(/To append, first execute (\{.+?\}) then type_text with (\{.+?\})\. Keep human edits/);
  assert.ok(append);
  assert.deepEqual(JSON.parse(append[1]),{command:'caret.docEnd'});
  assert.deepEqual(JSON.parse(append[2]),{text:'\nNext paragraph.',paragraphs:true});
  assert.match(rules,/inspect_document before saving/);
  assert.match(rules,/Files, call list_documents, get_text and inspect_document/);
  assert.doesNotMatch(rules,/text\.newParagraph|file\.closeDocument/);
});

test('WordCraft examples are absent with only Files or a different editor', () => {
  for (const servers of [[],['files'],['files','gridcraft']])
    assert.doesNotMatch(profile(servers), /Packing list|mcp__wordcraft|title and body together/);
});
