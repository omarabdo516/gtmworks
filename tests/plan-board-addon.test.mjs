import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { planBoardTokens, tokensFile } from '../scripts/plan-board-tokens.mjs';
import { frameReader } from '../addons/plan-board/frames.mjs';
import { planBoardServer, boardName } from '../addons/plan-board/app.mjs';
import { Refused } from '../addons/plan-board/refused.mjs';
import { reactions, mentionsIn, longestComment } from '../addons/plan-board/comments.mjs';
import '../addons/plan-board/public/markdown.js';

// The Plan board Add-on (#1366, ADR 0045) as a running program: it answers only what came through gtmworks's gate, which
// carries the install's gate key and who the person is, and gives the missing page to anything else, on a page, an API
// route and a socket.
const key=randomBytes(32).toString('hex');
const port=18000+Math.floor(Math.random()*1000);
const person='20000000-0000-0000-0000-000000000004', company='10000000-0000-0000-0000-000000000001';
const otherCompany='10000000-0000-0000-0000-000000000003';
// The Add-on's boards, held here in place of its schema (addons/plan-board/db.mjs, which the browser spec and the install
// proof drive on the real database): a board of this Company and one of another.
const plan={id:'70000000-0000-4000-8000-000000000001',name:'Content plan',madeAt:'2026-12-05T00:00:00.000Z'};
const open={id:'70000000-0000-4000-8000-000000000003',name:'Open plan',madeAt:'2026-12-05T00:00:00.000Z',visibility:'public'};
const boards=[{company,...plan},{company:otherCompany,id:'70000000-0000-4000-8000-000000000002',name:'Aleem plan',madeAt:'2026-12-05T00:00:00.000Z'},{company,...open}];
const shown=({company:_,...board})=>board;
// Each is read by every Member of its Company, a Company Administrator its Admin; a visitor reads the public one alone
// (#1370: db.mjs works out who reads which).
// Who watches each board's changes (db.mjs `watch`), which the tests hand changes to as the store does after a commit.
const watching=new Map();
const store={
 watch:(board,watcher)=>{ watching.set(board,watcher); return ()=>watching.delete(board); },
 boards:async by=>boards.filter(board=>board.company===by.company).map(shown),
 board:async(by,id)=>{
  const found=boards.find(board=>board.company===by.company&&board.id===id);
  const visibility=found?.visibility??'company';
  return found?{...shown(found),visibility,role:by.role==='owner'?'admin':null,member:false,reads:by.role!=='visitor'||visibility==='public'}:null;
 },
 contents:async(by,id)=>{ const read=await store.board(by,id); if(!read?.reads) throw new Refused(404,'notFound'); return {id,name:read.name,lists:[],archivedLists:[]}; },
 make:async(by,name)=>{ const made={company:by.company,id:randomUUID(),name,madeAt:new Date().toISOString()}; boards.push(made); return shown(made); },
};
let addon;
before(async()=>{
 addon=planBoardServer({key,store});
 await new Promise(resolve=>addon.listen(port,'127.0.0.1',resolve));
});
after(()=>{ addon?.closeAllConnections(); addon?.close(); });

const gate=(over={})=>({'x-gtmworks-gate':key,'x-gtmworks-person':person,'x-gtmworks-company':company,'x-gtmworks-role':'viewer',
 'x-gtmworks-language':'en','x-gtmworks-theme':'device','x-forwarded-prefix':'/c/rs-learning/plan/addon',...over});
const ask=(path,headers={})=>fetch(`http://127.0.0.1:${port}${path}`,{headers});
/** The status an upgrade to the Add-on's socket is answered with, and its first frame's text when it opened. */
function upgrade(headers,path='/live') {
 return new Promise((resolve,reject)=>{
  const offered=randomBytes(16).toString('base64');
  const asked=request({host:'127.0.0.1',port,path,headers:{connection:'Upgrade',upgrade:'websocket','sec-websocket-version':'13','sec-websocket-key':offered,...headers}});
  asked.on('upgrade',(answer,socket,early)=>{
   // RFC 6455's accept for the key offered, as a browser checks it before it opens the socket.
   assert.equal(answer.headers['sec-websocket-accept'],createHash('sha1').update(`${offered}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64'));
   // The first frame (an unmasked text frame under 126 bytes) may come with the upgrade answer itself, in `early`, or
   // after it, whole or in parts.
   let got=early;
   const whole=()=>{
    if(got.length<2||got.length<2+(got[1]&0x7f)) return;
    socket.destroy();
    resolve({status:101,said:got.subarray(2,2+(got[1]&0x7f)).toString('utf8')});
   };
   socket.on('data',data=>{ got=Buffer.concat([got,data]); whole(); });
   whole();
  });
  asked.on('response',answer=>{ answer.resume(); resolve({status:answer.statusCode}); });
  asked.on('error',reject);
  asked.end();
 });
}

test('through the gate the Add-on serves its page in the person\'s language, its API answers who the gate said they are, and its socket opens',async()=>{
 const home=await ask('/',gate());
 assert.equal(home.status,200);
 const html=await home.text();
 assert.match(html,/<html lang="en" dir="ltr"/);
 assert.match(html,/<base href="\/c\/rs-learning\/plan\/addon\/">/);
 assert.match(html,/Plan boards/);
 const arabic=await (await ask(`/b/${plan.id}`,gate({'x-gtmworks-language':'ar','x-gtmworks-role':'owner'}))).text();
 assert.match(arabic,/<html lang="ar" dir="rtl"/);
 // A Company Administrator is Admin of every board (#1370).
 assert.match(arabic,/دورك في البورد ده: أدمن/);
 assert.match(arabic,/data-can-change="true"/);
 const me=await ask('/api/me',gate({'x-gtmworks-role':'contributor'}));
 assert.deepEqual({...await me.json(),version:undefined},{person,company,role:'contributor',language:'en',version:undefined});
 assert.deepEqual(await upgrade(gate()),{status:101,said:JSON.stringify({kind:'hello',role:'viewer'})});
});

test('a request that skips the gate gets the missing page, on a page, an API route and a socket',async()=>{
 const skips={
  'no key':{...gate(),'x-gtmworks-gate':undefined},
  'another key':gate({'x-gtmworks-gate':randomBytes(32).toString('hex')}),
  'no person':{...gate(),'x-gtmworks-person':undefined},
  'a Role that is none':gate({'x-gtmworks-role':'admin'}),
  'an address outside a Company':gate({'x-forwarded-prefix':'/elsewhere'}),
 };
 for(const [how,raw] of Object.entries(skips)) {
  const headers=Object.fromEntries(Object.entries(raw).filter(([,value])=>value!==undefined));
  for(const path of ['/',`/b/${plan.id}`,'/api/me','/api/boards',`/api/boards/${plan.id}`,'/app.js']) {
   const answer=await ask(path,headers);
   assert.equal(answer.status,404,`${how}: ${path}`);
   assert.equal(await answer.text(),'Not found');
  }
  assert.deepEqual(await upgrade(headers),{status:404},`${how}: the socket`);
 }
});

/** The text frames the Add-on sends (unmasked, each under 64 KiB), from the bytes read so far. @param {Buffer} bytes */
function textFrames(bytes) {
 const said=[];
 for(let at=0;at+2<=bytes.length;) {
  let length=bytes[at+1]&0x7f, head=2;
  if(length===126) { if(at+4>bytes.length) break; length=bytes.readUInt16BE(at+2); head=4; }
  if(at+head+length>bytes.length) break;
  if((bytes[at]&0x0f)===1) said.push(JSON.parse(bytes.subarray(at+head,at+head+length).toString('utf8')));
  at+=head+length;
 }
 return said;
}

test('a board\'s socket opens for a board of the person\'s Company alone, says hello with its beat, then sends each change its store hands it, in order, telling its own page\'s apart, and closes when told a change may have been missed (#1369)',{timeout:10000},async()=>{
 const other=boards[1].id;
 for(const path of [`/live?board=${other}`,'/live?board=not-a-board','/live?board=70000000-0000-4000-8000-00000000dead']) assert.deepEqual(await upgrade(gate(),path),{status:404},path);
 assert.equal(watching.size,0,'nothing is watched for a socket refused');
 const said=await new Promise((resolve,reject)=>{
  const asked=request({host:'127.0.0.1',port,path:`/live?board=${plan.id}&page=${'ab'.repeat(16)}`,headers:{connection:'Upgrade',upgrade:'websocket','sec-websocket-version':'13','sec-websocket-key':randomBytes(16).toString('base64'),...gate()}});
  asked.on('upgrade',(_answer,socket,early)=>{
   let got=early, handed=false, lostTold=false;
   const read=()=>{
    const frames=textFrames(got);
    // Once it said hello, the board is watched: three changes, handed once, the second with the neighbours the store
    // spread out.
    if(frames.length>=1&&!handed) {
     handed=true;
     const entry=(id,kind)=>({id,kind,at:'2026-12-05T00:00:00.000Z',list:'l',card:'c',before:null,after:{name:'One'},person:{id:person,name:'مشاهد'},board:plan.id});
     watching.get(plan.id).change({entry:entry(7,'card.created'),page:null});
     watching.get(plan.id).change({entry:entry(8,'card.moved'),page:'ab'.repeat(16),spreadOut:[{id:'c',position:1}]});
     watching.get(plan.id).change({entry:entry(9,'card.renamed'),page:'cd'.repeat(16)});
    }
    // A change the store may have missed (a commit whose answer was lost) closes the socket, so its page reads again.
    if(frames.length===4&&!lostTold) { lostTold=true; socket.once('close',()=>resolve(frames)); watching.get(plan.id).lost(); }
   };
   socket.on('data',data=>{ got=Buffer.concat([got,data]); read(); });
   read();
  });
  asked.on('response',answer=>reject(new Error(`HTTP ${answer.statusCode}`)));
  asked.on('error',reject);
  asked.end();
 });
 assert.deepEqual(said.map(({kind,id,own,spreadOut})=>({kind,id,own,spreadOut})),[
  {kind:'hello',id:undefined,own:undefined,spreadOut:undefined},
  {kind:'change',id:7,own:false,spreadOut:undefined},
  {kind:'change',id:8,own:true,spreadOut:[{id:'c',position:1}]},
  {kind:'change',id:9,own:false,spreadOut:undefined},
 ]);
 assert.deepEqual(said[0],{kind:'hello',role:'viewer',boardRole:null,beat:15000});
 assert.equal(said[1].entry.kind,'card.created');
 // No page is told another page's name.
 assert.ok(said.every(message=>!('page' in message)));
 // Closed, it watches the board no more.
 await new Promise(resolve=>setTimeout(resolve,100));
 assert.equal(watching.size,0);
});

/** The text frames a board's socket sends until it closes, the store handed `changes` once it said hello. */
function watched(headers,board,changes) {
 return new Promise((resolve,reject)=>{
  const asked=request({host:'127.0.0.1',port,path:`/live?board=${board}`,headers:{connection:'Upgrade',upgrade:'websocket','sec-websocket-version':'13','sec-websocket-key':randomBytes(16).toString('base64'),...headers}});
  asked.on('upgrade',(_answer,socket,early)=>{
   let got=early, handed=false;
   const read=()=>{ if(!handed&&textFrames(got).length>=1) { handed=true; for(const change of changes) watching.get(board)?.change(change); } };
   socket.on('data',data=>{ got=Buffer.concat([got,data]); read(); });
   socket.on('close',()=>resolve(textFrames(got)));
   setTimeout(()=>socket.end(),1000);
   read();
  });
  asked.on('response',answer=>reject(new Error(`HTTP ${answer.statusCode}`)));
  asked.on('error',reject);
  asked.end();
 });
}

test('a board\'s socket opens for a person who reads the board alone, sends a board\'s links and requests to its Admins alone, and closes once a change may narrow who reads it (#1370)',{timeout:10000},async()=>{
 const entry=(id,kind)=>({entry:{id,kind,at:'2026-12-05T00:00:00.000Z',list:null,card:null,before:null,after:null,person:{id:person,name:'مشاهد'},board:plan.id},page:null});
 // A visitor, who reads a public board's page, gets no socket, not even the public board's.
 assert.deepEqual(await upgrade(gate({'x-gtmworks-role':'visitor','x-gtmworks-person':''}),`/live?board=${open.id}`),{status:404});
 assert.equal(watching.size,0);
 const kinds=frames=>frames.map(frame=>frame.entry?.kind??frame.kind);
 // A Viewer (no board role) is not told of a link made or a request to join; a Company Administrator, Admin, is.
 const changes=[entry(1,'link.made'),entry(2,'join.asked'),entry(3,'card.created')];
 const viewer=await watched(gate(),plan.id,changes);
 assert.deepEqual(kinds(viewer),['hello','card.created']);
 const owner=await watched(gate({'x-gtmworks-role':'owner'}),plan.id,changes);
 assert.deepEqual(kinds(owner),['hello','link.made','join.asked','card.created']);
 assert.equal(owner[0].boardRole,'admin');
 // A change that may narrow who reads the board is sent, then the socket closes, so the page asks again what it may read.
 for(const kind of ['board.visibility','member.role','member.removed','member.left']) {
  assert.deepEqual(kinds(await watched(gate(),plan.id,[entry(4,kind),entry(5,'card.created')])),['hello',kind],kind);
 }
 await new Promise(resolve=>setTimeout(resolve,100));
 assert.equal(watching.size,0);
});

test('a Viewer\'s write to the board or a Plan card is refused before the board is asked, and a board\'s page carries the board its script draws (#1368, #1372, #1376)',async()=>{
 const write=(method,path)=>fetch(`http://127.0.0.1:${port}${path}`,{method,headers:{...gate(),'content-type':'application/json'},body:JSON.stringify({name:'Ideas'})});
 for(const [method,path] of [['POST','/api/boards'],['POST',`/api/boards/${plan.id}/lists`],['PATCH',`/api/lists/${plan.id}`],['POST',`/api/lists/${plan.id}/cards`],['PATCH',`/api/cards/${plan.id}`],
  // The open card's writes (#1372).
  ['POST',`/api/cards/${plan.id}/members`],['DELETE',`/api/cards/${plan.id}/members/${person}`],['POST',`/api/cards/${plan.id}/labels`],
  ['DELETE',`/api/cards/${plan.id}/labels/${plan.id}`],['POST',`/api/boards/${plan.id}/labels`],['PATCH',`/api/labels/${plan.id}`],['DELETE',`/api/labels/${plan.id}`],
  // The list menu's acts (#1380).
  ...['copy','move-cards','sort','archive-cards'].map(act=>['POST',`/api/lists/${plan.id}/${act}`]),
  // Comments (#1376): watching is the Viewer's own, and is not refused here.
  ['POST',`/api/cards/${plan.id}/comments`],['PATCH',`/api/comments/${plan.id}`],['DELETE',`/api/comments/${plan.id}`],['PUT',`/api/comments/${plan.id}/reactions`]]) {
  const refused=await write(method,path);
  assert.deepEqual([refused.status,await refused.json()],[403,{error:'readOnly'}],`${method} ${path} as a Viewer`);
 }
 const page=await (await ask(`/b/${plan.id}`,gate())).text();
 assert.match(page,new RegExp(`data-board="${plan.id}"`));
 assert.match(page,/<script type="application\/json" id="words">/);
});

test('a socket that sends a frame larger than the Add-on keeps is closed as too big, and the Add-on still answers',{timeout:10000},async()=>{
 const closed=await new Promise((resolve,reject)=>{
  const asked=request({host:'127.0.0.1',port,path:'/live',headers:{connection:'Upgrade',upgrade:'websocket','sec-websocket-version':'13','sec-websocket-key':randomBytes(16).toString('base64'),...gate()}});
  asked.on('upgrade',(_answer,socket,early)=>{
   let got=early;
   socket.on('data',data=>{ got=Buffer.concat([got,data]); });
   socket.on('close',()=>resolve(got));
   // A masked text frame that says its payload is 1 GiB, and its first bytes.
   const head=Buffer.alloc(14); head[0]=0x81; head[1]=0x80|127; head.writeBigUInt64BE(1n<<30n,2); randomBytes(4).copy(head,10);
   socket.write(Buffer.concat([head,randomBytes(1024)]));
  });
  asked.on('response',answer=>reject(new Error(`HTTP ${answer.statusCode}`)));
  asked.on('error',reject);
  asked.end();
 });
 // The hello frame, then a close frame whose code is 1009 (message too big).
 const hello=2+(closed[1]&0x7f);
 assert.deepEqual([...closed.subarray(hello,hello+4)],[0x88,2,0x03,0xf1]);
 assert.equal((await ask('/api/me',gate())).status,200);
});

test('a ping whose head comes split over several reads is answered with a pong, and a close is answered with a close',{timeout:10000},async()=>{
 const said=await new Promise((resolve,reject)=>{
  const asked=request({host:'127.0.0.1',port,path:'/live',headers:{connection:'Upgrade',upgrade:'websocket','sec-websocket-version':'13','sec-websocket-key':randomBytes(16).toString('base64'),...gate()}});
  asked.on('upgrade',(_answer,socket,early)=>{
   let got=early;
   socket.on('data',data=>{ got=Buffer.concat([got,data]); });
   socket.on('close',()=>resolve(got));
   const mask=randomBytes(4), payload=Buffer.from('are you there');
   const masked=Buffer.from(payload.map((byte,index)=>byte^mask[index%4]));
   const ping=Buffer.concat([Buffer.from([0x89,0x80|payload.length]),mask,masked]);
   // The ping in three writes, one byte of its head first; then a masked close with code 1000.
   socket.write(ping.subarray(0,1));
   setImmediate(()=>{ socket.write(ping.subarray(1,4)); setImmediate(()=>{
    socket.write(ping.subarray(4));
    const code=Buffer.from([0x03,0xe8]), closeMask=randomBytes(4);
    socket.write(Buffer.concat([Buffer.from([0x88,0x82]),closeMask,Buffer.from(code.map((byte,index)=>byte^closeMask[index%4]))]));
   }); });
  });
  asked.on('response',answer=>reject(new Error(`HTTP ${answer.statusCode}`)));
  asked.on('error',reject);
  asked.end();
 });
 const hello=2+(said[1]&0x7f);
 const pong=said.subarray(hello);
 assert.deepEqual([pong[0],pong[1]],[0x8a,13]);
 assert.equal(pong.subarray(2,15).toString('utf8'),'are you there');
 assert.deepEqual([...pong.subarray(15,19)],[0x88,2,0x03,0xe8]);
});

/** A masked frame as a browser sends it. @param {number} opcode @param {Buffer} payload */
function browserFrame(opcode,payload) {
 const length=payload.length, mask=randomBytes(4);
 const head=length<126?Buffer.from([0x80|opcode,0x80|length]):length<65536?Buffer.from([0x80|opcode,0x80|126,length>>8,length&255]):(()=>{ const big=Buffer.alloc(10); big[0]=0x80|opcode; big[1]=0x80|127; big.writeBigUInt64BE(BigInt(length),2); return big; })();
 return Buffer.concat([head,mask,Buffer.from(payload.map((byte,index)=>byte^mask[index%4]))]);
}

test('the Add-on reads a frame of the largest size it keeps whose last bytes come in one read with a ping, and keeps no more than one such frame between reads',()=>{
 const largest=64*1024;
 const big=browserFrame(2,randomBytes(largest)), ping=browserFrame(9,Buffer.from('ok'));
 const reader=frameReader(largest);
 // All but the frame's last 14 bytes, in reads of 1000 bytes; nothing is whole yet, and no more than the frame is kept.
 for(let at=0;at<big.length-14;at+=1000) {
  const {frames,tooBig}=reader.read(big.subarray(at,Math.min(at+1000,big.length-14)));
  assert.deepEqual([frames.length,tooBig],[0,false]);
  assert.ok(reader.kept()<=largest+14,`${reader.kept()} bytes kept`);
 }
 const last=reader.read(Buffer.concat([big.subarray(big.length-14),ping]));
 assert.equal(last.tooBig,false);
 assert.deepEqual(last.frames.map(({opcode,payload})=>[opcode,payload.length]),[[2,largest],[9,2]]);
 assert.equal(last.frames[1].payload.toString('utf8'),'ok');
 assert.equal(reader.kept(),0);
});

test('the Add-on reads a frame whose head comes one byte at a time, and refuses a frame larger than it keeps as soon as its length is read',()=>{
 const reader=frameReader(64*1024);
 const ping=browserFrame(9,Buffer.from('are you there'));
 const read=[...ping].flatMap(byte=>reader.read(Buffer.from([byte])).frames);
 assert.deepEqual(read.map(({opcode,payload})=>[opcode,payload.toString('utf8')]),[[9,'are you there']]);
 // A head that says 1 GiB: refused with its first ten bytes, before any of the payload is kept.
 const huge=Buffer.alloc(10); huge[0]=0x82; huge[1]=0x80|127; huge.writeBigUInt64BE(1n<<30n,2);
 assert.deepEqual(reader.read(huge.subarray(0,9)),{frames:[],tooBig:false});
 assert.deepEqual(reader.read(huge.subarray(9)),{frames:[],tooBig:true});
 assert.equal(reader.kept(),0);
 assert.deepEqual(reader.read(randomBytes(100)),{frames:[],tooBig:true},'nothing is read after');
 // One byte over the largest is refused too; the largest itself is not.
 assert.equal(frameReader(64*1024).read(browserFrame(2,Buffer.alloc(64*1024+1))).tooBig,true);
 assert.equal(frameReader(64*1024).read(browserFrame(2,Buffer.alloc(64*1024))).tooBig,false);
});

test('when gtmworks\'s side of a socket ends, the Add-on closes its own',{timeout:10000},async()=>{
 await new Promise((resolve,reject)=>{
  const asked=request({host:'127.0.0.1',port,path:'/live',headers:{connection:'Upgrade',upgrade:'websocket','sec-websocket-version':'13','sec-websocket-key':randomBytes(16).toString('base64'),...gate()}});
  asked.on('upgrade',(_answer,socket)=>{ socket.resume(); socket.on('end',resolve); socket.end(); });
  asked.on('response',answer=>reject(new Error(`HTTP ${answer.statusCode}`)));
  asked.on('error',reject);
  asked.end();
 });
});

test('the Add-on refuses to start without the install\'s gate key, or with one that is not one, and without its database',async()=>{
 const database='postgresql://plan_board:x@127.0.0.1:1/postgres';
 for(const [given,url] of [['',database],['short',database],['g'.repeat(64),database],[key,''],[key,'http://elsewhere']]) {
  const started=spawn(process.execPath,['addons/plan-board/server.mjs'],{env:{...process.env,PLAN_BOARD_KEY:given,PLAN_BOARD_DATABASE_URL:url,PORT:String(port+1),HOST:'127.0.0.1'},stdio:'ignore'});
  assert.notEqual(await new Promise(resolve=>started.once('exit',resolve)),0,JSON.stringify([given,url]));
 }
});

const form=(headers,name)=>fetch(`http://127.0.0.1:${port}/boards`,{method:'POST',redirect:'manual',headers:{...headers,'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({name}).toString()});

test('a Member sees their Company\'s boards and no other Company\'s, and a Member who may write makes one by its name (#1367)',async()=>{
 const home=await (await ask('/',gate())).text();
 assert.match(home,/Open Content plan/);
 assert.doesNotMatch(home,/Aleem plan/);
 assert.doesNotMatch(home,/<form class="make"/,'a Viewer makes no board');
 assert.equal((await form(gate(),'Mine')).status,404,'and is refused one');
 assert.equal((await ask('/b/70000000-0000-4000-8000-000000000002',gate())).status,404,'another Company\'s board is the missing page');
 assert.equal((await ask('/b/not-a-board',gate())).status,404);
 const writer=gate({'x-gtmworks-role':'contributor'});
 assert.match(await (await ask('/',writer)).text(),/<form class="make" method="post" action="boards">/);
 const made=await form(writer,'  Launch   week ');
 assert.equal(made.status,303);
 const at=made.headers.get('location');
 assert.match(at,/^\/c\/rs-learning\/plan\/addon\/b\/[0-9a-f-]{36}$/);
 const page=await (await ask(at.replace('/c/rs-learning/plan/addon',''),writer)).text();
 assert.match(page,/<h1 id="board-name"><bdi>Launch week<\/bdi><\/h1>/);
 assert.deepEqual((await (await ask('/api/boards',writer)).json()).map(board=>board.name),['Content plan','Open plan','Launch week']);
 const empty=await form(writer,'   ');
 assert.equal(empty.status,400);
 assert.match(await empty.text(),/Give the board a name\./);
 assert.equal(boardName('x'.repeat(201)),null);
 assert.equal(boardName('<b>'),'<b>');
});


test('each of the Add-on\'s strings is in both of its catalogues, and its look is gtmworks\'s values from DESIGN.md',()=>{
 const en=JSON.parse(readFileSync('addons/plan-board/messages/en.json','utf8')), ar=JSON.parse(readFileSync('addons/plan-board/messages/ar.json','utf8'));
 assert.deepEqual(Object.keys(ar).sort(),Object.keys(en).sort());
 // Every string its server and its page script name is in them (#1368).
 const named=[readFileSync('addons/plan-board/app.mjs','utf8'),readFileSync('addons/plan-board/public/app.js','utf8')]
  .flatMap(code=>[...code.matchAll(/\bt\('([A-Za-z]+)'/g)].map(match=>match[1]));
 assert.ok(named.length>30,`${named.length} strings named`);
 for(const name of named) assert.ok(name in en,`${name} is in the catalogues`);
 for(const [name,said] of Object.entries(ar)) assert.notEqual(said.trim(),'',name);
 assert.equal(readFileSync(tokensFile,'utf8'),planBoardTokens(),'node scripts/plan-board-tokens.mjs write');
});

test('a Plan board label\'s thirty colours each carry their name at AA contrast, 4.5:1 or more (#1372)',async()=>{
 const { colours } = await import('../addons/plan-board/labels.mjs');
 assert.equal(colours.length,30);
 const light=/** @param {string} hex */hex=>{ const [r,g,b]=[1,3,5].map(at=>parseInt(hex.slice(at,at+2),16)/255).map(v=>v<=0.03928?v/12.92:((v+0.055)/1.055)**2.4); return 0.2126*r+0.7152*g+0.0722*b; };
 for(const colour of colours) {
  const [a,b]=[light(colour.value),light(colour.ink)];
  assert.ok((Math.max(a,b)+0.05)/(Math.min(a,b)+0.05)>=4.5,`${colour.name}: ${colour.ink} on ${colour.value}`);
 }
});

test('a repeating Plan card\'s next due date is the same time of day in the zone it was set in, a day, a week, a month or a year on (#1372)',async()=>{
 const { nextDue, repeats, reminders } = await import('../addons/plan-board/dates.mjs');
 assert.deepEqual([...repeats],['daily','weekly','monthly','yearly']);
 assert.deepEqual([...reminders],[0,5,10,15,60,120,1440,2880]);
 const cairo='Africa/Cairo';
 // 9:00 in Cairo on Thursday 3 December 2026 (winter: UTC+2).
 const due=new Date('2026-12-03T07:00:00Z');
 assert.equal(nextDue(due,'daily',cairo).toISOString(),'2026-12-04T07:00:00.000Z');
 assert.equal(nextDue(due,'weekly',cairo).toISOString(),'2026-12-10T07:00:00.000Z');
 assert.equal(nextDue(due,'monthly',cairo).toISOString(),'2027-01-03T07:00:00.000Z');
 assert.equal(nextDue(due,'yearly',cairo).toISOString(),'2027-12-03T07:00:00.000Z');
 // Across Cairo's move to summer time (the last Friday of April 2027), 9:00 stays 9:00: UTC+3 from then.
 assert.equal(nextDue(new Date('2027-04-29T07:00:00Z'),'daily',cairo).toISOString(),'2027-04-30T06:00:00.000Z');
 // A month without the day ends on its last day; a year without 29 February on the 28th.
 assert.equal(nextDue(new Date('2027-01-31T07:00:00Z'),'monthly',cairo).toISOString(),'2027-02-28T07:00:00.000Z');
 assert.equal(nextDue(new Date('2028-02-29T07:00:00Z'),'yearly',cairo).toISOString(),'2029-02-28T07:00:00.000Z');
 // A time the clocks skip that day (02:30 when New York moves to summer time) is the first time after the gap, 03:30;
 // a time they read twice (01:30 when they go back) is the first of the two.
 assert.equal(nextDue(new Date('2027-03-13T07:30:00Z'),'daily','America/New_York').toISOString(),'2027-03-14T07:30:00.000Z');
 assert.equal(nextDue(new Date('2027-11-06T05:30:00Z'),'daily','America/New_York').toISOString(),'2027-11-07T05:30:00.000Z');
 // East of UTC too: 02:30 in Auckland the morning its clocks go back from 03:00 is the first 02:30, at +13.
 assert.equal(nextDue(new Date('2027-04-02T13:30:00Z'),'daily','Pacific/Auckland').toISOString(),'2027-04-03T13:30:00.000Z');
 // Without a zone, the clock is UTC's.
 assert.equal(nextDue(new Date('2026-12-03T23:30:00Z'),'daily').toISOString(),'2026-12-04T23:30:00.000Z');
});

test('a visitor, passed by the gate with no person, reads a public board\'s page and nothing else (#1370)',async()=>{
 const visitor=gate({'x-gtmworks-person':'','x-gtmworks-role':'visitor'});
 const page=await ask(`/b/${open.id}`,visitor);
 assert.equal(page.status,200);
 const html=await page.text();
 assert.match(html,/<h1 id="board-name"><bdi>Open plan<\/bdi><\/h1>/);
 assert.match(html,/data-can-change="false"/);
 assert.match(html,/data-visitor="true"/);
 assert.match(html,/This is a public board\. You can see it but not change it\./);
 assert.doesNotMatch(html,/<a class="back"/,'a visitor is offered no way to the Company\'s boards');
 // Any board that is not public is the missing page to a visitor, as is anything that does not exist.
 for(const path of [`/b/${plan.id}`,`/api/boards/${plan.id}`,'/b/70000000-0000-4000-8000-000000000009']) {
  const closed=await ask(path,visitor);
  assert.equal(closed.status,404,path);
  assert.equal(await closed.text(),'Not found',`${path}: the gate's own missing page, nothing of the board`);
 }
 assert.equal((await (await ask(`/api/boards/${open.id}`,visitor)).json()).name,'Open plan');
 // A HEAD is answered as its GET, with no body: the public board's read is there, the other board's is not.
 for(const [board,status] of [[open.id,200],[plan.id,404]]) {
  const head=await fetch(`http://127.0.0.1:${port}/api/boards/${board}`,{method:'HEAD',headers:visitor});
  assert.equal(head.status,status,`HEAD ${board}`);
  assert.equal(await head.text(),'');
 }
 for(const path of ['/','/api/me','/api/boards',`/api/boards/${plan.id}/members`,`/api/boards/${plan.id}/activity`,'/join/'+'a'.repeat(43)]) {
  assert.equal((await ask(path,visitor)).status,404,path);
 }
 for(const [method,path] of [['POST','/boards'],['POST',`/api/boards/${open.id}/requests`],['PATCH',`/api/boards/${open.id}`],['POST',`/b/${open.id}/ask`]]) {
  assert.equal((await fetch(`http://127.0.0.1:${port}${path}`,{method,headers:{...visitor,'content-type':'application/json'},body:'{}'})).status,404,`${method} ${path}`);
 }
 assert.deepEqual(await upgrade(visitor),{status:404},'a visitor has no socket');
 // A visitor's standing never carries a person, and a person's never lacks one.
 assert.equal((await ask(`/b/${open.id}`,gate({'x-gtmworks-role':'visitor'}))).status,404);
 assert.equal((await ask(`/b/${open.id}`,gate({'x-gtmworks-person':''}))).status,404);
});

test('a comment\'s Markdown is read into a tree of its own marks, and a link goes only to http, https or mailto (#1376)',()=>{
 const { parse }=globalThis.planBoardMarkdown;
 const someone='20000000-0000-0000-0000-00000000000A';
 assert.deepEqual(parse(`**Draft** is _ready_ <@${someone}>\nsee ~~old~~ \`code\``),[{t:'p',c:[
  {t:'strong',c:[{t:'text',text:'Draft'}]},{t:'text',text:' is '},{t:'em',c:[{t:'text',text:'ready'}]},{t:'text',text:' '},{t:'mention',id:someone.toLowerCase()},
  {t:'br'},{t:'text',text:'see '},{t:'del',c:[{t:'text',text:'old'}]},{t:'text',text:' '},{t:'code',text:'code'}]}]);
 assert.deepEqual(parse('# Plan\n> said\n- one\n- two\n3. three\n```\n<b>x</b>\n```'),[
  {t:'h',level:1,c:[{t:'text',text:'Plan'}]},{t:'quote',c:[{t:'p',c:[{t:'text',text:'said'}]}]},
  {t:'ul',items:[[{t:'text',text:'one'}],[{t:'text',text:'two'}]]},{t:'ol',start:3,items:[[{t:'text',text:'three'}]]},{t:'pre',text:'<b>x</b>'}]);
 assert.deepEqual(parse('[site](https://example.com/a) and https://example.com/b.'),[{t:'p',c:[
  {t:'a',href:'https://example.com/a',c:[{t:'text',text:'site'}]},{t:'text',text:' and '},{t:'a',href:'https://example.com/b',c:[{t:'text',text:'https://example.com/b'}]},{t:'text',text:'.'}]}]);
 // Anything else a link might go to stays as it was written; nothing is HTML.
 assert.deepEqual(parse('[x](javascript:alert(1)) <img src=x>'),[{t:'p',c:[{t:'text',text:'[x](javascript:alert(1)) <img src=x>'}]}]);
 assert.deepEqual(parse('snake_case_name'),[{t:'p',c:[{t:'text',text:'snake_case_name'}]}]);
});

test('a comment\'s mentions are read from its text each once, and its reactions are the fixed set the database checks (#1376)',()=>{
 const one='20000000-0000-0000-0000-000000000001', two='20000000-0000-0000-0000-000000000002';
 assert.deepEqual(mentionsIn(`<@${two}> and <@${one.toUpperCase()}> and <@${two}> <@nobody>`),[two,one]);
 assert.equal(longestComment,16384);
 const migration=readFileSync('addons/plan-board/migrations/0007_comments_watching.sql','utf8');
 for(const emoji of reactions) assert.ok(migration.includes(`'${emoji}'`),`${emoji} is checked by the database`);
 assert.ok(Object.isFrozen(reactions));
});

test('a comment box writes each mention as the person\'s name and keeps it as their id, two people of one name each their own (#1376)',()=>{
 const one='20000000-0000-0000-0000-000000000001', two='20000000-0000-0000-0000-000000000002', three='20000000-0000-0000-0000-000000000003';
 const names={[one]:'Sara',[two]:'Sara',[three]:'Sara Ali'};
 const box=globalThis.planBoardMarkdown.mentions(id=>names[id]);
 const body=`<@${one}> and <@${two}>, again <@${one}>`;
 const written=box.written(body);
 assert.equal(written,'@Sara and @Sara (2), again @Sara');
 // Saved unchanged, each mention is the person it was; a third person whose name starts with theirs is their own too.
 assert.equal(box.kept(written),body);
 assert.equal(box.kept(`${written} @${box.handle({id:three,name:'Sara Ali'})}`),`${body} <@${three}>`);
 // A name no longer after an @ is text.
 assert.equal(box.kept('Sara (2) was here'),'Sara (2) was here');
});
