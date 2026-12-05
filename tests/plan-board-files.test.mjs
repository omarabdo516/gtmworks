// The Plan board's files in the install's storage (#1375): stored, read and deleted only in the Company's folder of the
// private bucket, at most 10 MiB, and a deleted Company's files erased by the worker up to its request.
import test from 'node:test';
import assert from 'node:assert/strict';
import { dropFiles, erasePlanBoardFiles, fileType, readFile, storeFile } from '../lib/plan-board-files.mjs';

const company='10000000-0000-0000-0000-000000000001';
const storage={url:'http://storage.test',key:'service-key'};
const uuidPath=/^http:\/\/storage\.test\/storage\/v1\/object\/plan-board\/10000000-0000-0000-0000-000000000001\/[0-9a-f-]{36}$/;
/** A fake storage that records each call and answers with what `answer` gives. */
function fakeStorage(answer=()=>new Response('{}')) {
 /** @type {{url:string,init:RequestInit}[]} */
 const calls=[];
 return {calls,fetching:async(/** @type {string} */ url,/** @type {RequestInit} */ init={})=>{ calls.push({url,init}); return answer(url,init); }};
}
const streamOf=(/** @type {Uint8Array[]} */ ...parts)=>new ReadableStream({start(controller){ for(const part of parts) controller.enqueue(part); controller.close(); }});

test('a file is stored in its Company\'s folder under a new id, with the server\'s key, its size and a plain type', async () => {
 const {calls,fetching}=fakeStorage();
 const kept=await storeFile(company,streamOf(new Uint8Array([1,2,3]),new Uint8Array([4])),'Image/PNG; charset=x',{storage,fetching});
 assert.ok(kept&&'id' in kept);
 assert.equal(kept.size,4);
 assert.equal(kept.type,'image/png');
 assert.equal(calls.length,1);
 assert.match(calls[0].url,uuidPath);
 assert.ok(calls[0].url.endsWith(`/${kept.id}`));
 const headers=/** @type {Record<string,string>} */(calls[0].init.headers);
 assert.equal(headers.authorization,'Bearer service-key');
 assert.equal(headers['x-upsert'],'false');
 assert.deepEqual([...(/** @type {Buffer} */(calls[0].init.body))],[1,2,3,4]);
});

test('a file past 10 MiB is refused before anything is stored, and one the storage refuses is no file', async () => {
 const {calls,fetching}=fakeStorage();
 const big=new Uint8Array(4*1024*1024);
 assert.deepEqual(await storeFile(company,streamOf(big,big,big),'image/png',{storage,fetching}),{tooLarge:true});
 assert.equal(calls.length,0);
 const refusing=fakeStorage(()=>new Response('no',{status:400}));
 assert.equal(await storeFile(company,streamOf(new Uint8Array([1])),'image/png',{storage,fetching:refusing.fetching}),null);
 const down=fakeStorage(()=>{ throw new Error('down'); });
 assert.equal(await storeFile(company,streamOf(new Uint8Array([1])),'image/png',{storage,fetching:down.fetching}),null);
 assert.equal(await storeFile(company,null,'image/png',{storage:null,fetching}),null);
});

test('a type that is no plain media type is kept as bytes', () => {
 for(const type of [null,undefined,'','text','<script>/x','image/svg+xml\r\nx: y']) assert.equal(fileType(type),'application/octet-stream',String(type));
 assert.equal(fileType('application/pdf'),'application/pdf');
 assert.equal(fileType('image/svg+xml'),'image/svg+xml');
});

test('a file is read and deleted only in its Company\'s folder, by ids alone', async () => {
 const id='0b0a0000-0000-4000-8000-00000000beef';
 const {calls,fetching}=fakeStorage(()=>new Response('bytes'));
 const answer=await readFile(company,id,{storage,fetching});
 assert.equal(await answer?.text(),'bytes');
 assert.equal(calls[0].url,`http://storage.test/storage/v1/object/authenticated/plan-board/${company}/${id}`);
 assert.equal(await readFile(company,'../other/x',{storage,fetching}),null);
 assert.equal(calls.length,1);
 assert.equal(await readFile(company,id,{storage,fetching:fakeStorage(()=>new Response('',{status:404})).fetching}),null);
 // Only ids are deleted, each in the Company's folder; nothing is asked when no id is left.
 assert.equal(await dropFiles(company,[id,'../../x','*'],{storage,fetching}),true);
 assert.equal(calls[1].url,'http://storage.test/storage/v1/object/plan-board');
 assert.equal(calls[1].init.method,'DELETE');
 assert.deepEqual(JSON.parse(String(calls[1].init.body)),{prefixes:[`${company}/${id}`]});
 assert.equal(await dropFiles(company,['x'],{storage,fetching}),false);
 assert.equal(calls.length,2);
 // A Company that is no id names no folder.
 await assert.rejects(readFile('../other',id,{storage,fetching}),/Company/);
});

test('the worker deletes a deleted Company\'s files stored up to its request, page by page, then marks them erased', async () => {
 const requested='2026-12-01T10:00:00.000Z';
 const files=Array.from({length:1001},(_,index)=>({id:`f${index}`,name:`0b0a0000-0000-4000-8000-${String(index).padStart(12,'0')}`,created_at:index===1000?'2026-12-02T00:00:00Z':'2026-11-30T00:00:00Z'}));
 // A folder in the listing (no id) and a name that is no file id are left alone.
 files.push({id:/** @type {any} */(null),name:'folder',created_at:'2026-11-01T00:00:00Z'},{id:'x',name:'stray.txt',created_at:'2026-11-01T00:00:00Z'});
 /** @type {number[]} */
 const deleted=[];
 const {calls,fetching}=fakeStorage((url,init)=>{
  if(url.endsWith('/object/list/plan-board')) { const {offset,limit,prefix}=JSON.parse(String(init.body)); assert.equal(prefix,`${company}/`); return Response.json(files.slice(offset,offset+limit)); }
  deleted.push(JSON.parse(String(init.body)).prefixes.length);
  return new Response('[]');
 });
 /** @type {{name:string,args?:unknown}[]} */
 const rpcs=[];
 const db={rpc:async(/** @type {string} */ name,/** @type {unknown} */ args)=>{ rpcs.push({name,args}); return name==='plan_board_files_to_erase'?{data:[{id:7,company_id:company,requested_at:requested}],error:null}:{data:null,error:null}; }};
 assert.equal(await erasePlanBoardFiles(db,{storage,fetching}),1000);
 assert.equal(calls.filter(call=>call.url.endsWith('/list/plan-board')).length,2);
 assert.deepEqual(deleted,[...Array(10).fill(100)]);
 assert.deepEqual(rpcs,[{name:'plan_board_files_to_erase',args:undefined},{name:'plan_board_files_erased',args:{erasure:7}}]);
});

test('a Company whose files could not be deleted is not marked erased, so the next pass tries again', async () => {
 const {fetching}=fakeStorage(url=>url.endsWith('/list/plan-board')?Response.json([{id:'a',name:'0b0a0000-0000-4000-8000-000000000001',created_at:'2026-01-01T00:00:00Z'}]):new Response('no',{status:500}));
 /** @type {string[]} */
 const rpcs=[];
 const db={rpc:async(/** @type {string} */ name)=>{ rpcs.push(name); return {data:[{id:1,company_id:company,requested_at:'2026-12-01T00:00:00Z'}],error:null}; }};
 await assert.rejects(erasePlanBoardFiles(db,{storage,fetching}),/failed/);
 assert.deepEqual(rpcs,['plan_board_files_to_erase']);
});
