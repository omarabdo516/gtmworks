import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { thoughtLabel } from '../lib/thinking-label.mjs';

// The words a finished thinking block reads (#1487), as the approved design words them
// (design-reference-conversation/NOTES.md "Thinking"), in both message catalogues.
const en=JSON.parse(readFileSync(new URL('../lib/messages/conversation.en.json',import.meta.url),'utf8'));
const ar=JSON.parse(readFileSync(new URL('../lib/messages/conversation.ar.json',import.meta.url),'utf8'));
const say=(catalogue,[key,...values])=>catalogue[key].replace(/\{(\d)\}/g,(_,at)=>String(values[Number(at)]));

test('a finished thinking block reads how long it took in whole seconds, "briefly" under two seconds, and no time when none is known',()=>{
 assert.equal(say(en,thoughtLabel(12000)),'Thought for 12s');
 assert.equal(say(en,thoughtLabel(12400)),'Thought for 12s');
 assert.equal(say(en,thoughtLabel(2000)),'Thought for 2s');
 assert.equal(say(en,thoughtLabel(1999)),'Thought briefly','"1s" tells the reader nothing');
 assert.equal(say(en,thoughtLabel(0)),'Thought briefly');
 assert.equal(say(en,thoughtLabel(undefined)),'Thought','read back with no time known');
 assert.equal(say(ar,thoughtLabel(12000)),'فكّر 12 ثانية');
 assert.equal(say(ar,thoughtLabel(5000)),'فكّر 5 ثواني');
 assert.equal(say(ar,thoughtLabel(1000)),'فكّر بسرعة');
 assert.equal(say(ar,thoughtLabel(undefined)),'فكّر');
});
