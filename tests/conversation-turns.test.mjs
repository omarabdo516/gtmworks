import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fakeHermes } from './fake-hermes.mjs';
import { forgetListeners } from '../lib/engine/transport.mjs';
import { followTurns, forgetTurns, heldSession, openTurn, openTurns, sendTurn, stopTurn, thoughtTime, turnEvents, turnRows } from '../lib/engine/turns.mjs';

// The socket holder (#1473, ADR 0046 items 1 and 2): a private Conversation's Turns on the Engine's own chat socket,
// driven through the Hermes wire fake as the probe recorded the pinned Engine (tests/fake-hermes-socket.mjs). Each case
// acts as gtmworks does (open the Conversation's session, send, stop) and reads what a person's page reads: the
// Conversation's events since a number. None names a socket method or a frame.

const PROFILE='chat';
const KEY='test-only-key';
let fake; let connection;
before(async()=>{
 fake=await fakeHermes();
 fake.settings.profiles.set(PROFILE,{soul:'',provider:'custom',model:'fake-model',key:KEY,config:{},credentials:{}});
 connection={address:fake.address,managementAddress:fake.managementAddress,key:KEY,profile:PROFILE};
});
after(()=>{ forgetTurns(); return fake.close(); });
beforeEach(()=>{ forgetTurns(); forgetListeners(); });

// Polled, never a fixed wait.
async function until(check,what) {
 const ends=Date.now()+5000;
 for(;;) { const got=check(); if(got) return got; if(Date.now()>ends) assert.fail(`waited for ${what}`); await new Promise(resolve=>setTimeout(resolve,5)); }
}
// What a reader sees of a Conversation: each event in its own words, without its number.
const read=(conversation,since=0)=>turnEvents(conversation,since).map(event=>event.kind==='turn'?'turn':event.kind==='delta'?event.text:event.kind==='thought'?`thought ${event.text}`:event.kind==='end'?`end ${event.outcome}`:`${event.step.tool} ${event.step.state}`);
const ended=(conversation,count=1)=>until(()=>turnEvents(conversation,0).filter(event=>event.kind==='end').length>=count,'the Turn to end');
// The live session the fake holds for a stored one, to hold or release its Turn as the probe's slow model did.
const liveOf=stored=>[...fake.settings.chat.live.values()].find(chat=>chat.stored===stored);

test('a message is a Turn on the socket: its Steps and its reply are the Conversation\'s events, and the session holds it',async()=>{
 const conversation=randomUUID();
 const opened=await openTurns(connection,{conversation,session:`gtmworks-${randomUUID()}`});
 assert.equal(opened.state,'open');
 // The Engine holds no session by gtmworks's own id, so one was made, whose stored id gtmworks keeps from here.
 assert.equal(opened.made,true);
 const sent=await sendTurn({conversation,text:'CALL skills_list {}\nREPLY Hi from the socket.'});
 assert.equal(sent.state,'started');
 await ended(conversation);
 assert.deepEqual(read(conversation),['turn','skills_list started','skills_list done','Hi ','from ','the ','socket.','end done']);
 assert.equal(turnEvents(conversation,0)[0].turn,sent.turn);
 assert.equal(openTurn(conversation),null);
 // The Engine keeps the record: no Run was started, and the session the Engine's routes read holds the turn.
 assert.deepEqual(fake.settings.sessions.get(opened.session).messages.filter(row=>row.role!=='tool').map(row=>`${row.role} ${row.content}`),
  ['user CALL skills_list {}\nREPLY Hi from the socket.','assistant ','assistant Hi from the socket.']);
 assert.equal(fake.settings.runs.filter(run=>run.session===opened.session).length,0);
});

test('while the Engine makes a Conversation\'s session it is held as opening, then by the Engine\'s own id',async()=>{
 const conversation=randomUUID();
 assert.equal(heldSession(conversation),null,'none before it is opened');
 let made=()=>{}; fake.settings.chat.beforeCreate=new Promise(resolve=>{ made=()=>resolve(undefined); });
 const opening=openTurns(connection,{conversation,session:`gtmworks-${randomUUID()}`});
 await until(()=>heldSession(conversation),'the open to begin');
 assert.deepEqual(heldSession(conversation),{opening:true});
 made();
 const opened=await opening;
 assert.equal(opened.state,'open');
 assert.deepEqual(heldSession(conversation),{session:opened.session});
});

test('a session a Run made is resumed, not made again, and takes its next Turn on the socket',async()=>{
 const conversation=randomUUID(); const session=`gtmworks-${randomUUID()}`;
 fake.settings.sessions.set(session,{profile:PROFILE,messages:[{role:'user',content:'by a Run',timestamp:1},{role:'assistant',content:'the Run answered',timestamp:2}]});
 const opened=await openTurns(connection,{conversation,session});
 assert.deepEqual(opened,{state:'open',session,made:false});
 await sendTurn({conversation,text:'REPLY by the socket'});
 await ended(conversation);
 assert.deepEqual(fake.settings.sessions.get(session).messages.filter(row=>['user','assistant'].includes(row.role)).map(row=>row.content),['by a Run','the Run answered','REPLY by the socket','by the socket']);
});

test('a reader who comes in mid-Turn reads the Steps so far, then the rest as it happens; a second reader reads the same',async()=>{
 const conversation=randomUUID();
 const {session}=await openTurns(connection,{conversation,session:null});
 const sent=await sendTurn({conversation,text:'DELAY 1\nCALL skills_list {}\nREPLY the rest'});
 await until(()=>openTurn(conversation)===sent.turn,'the Turn to open');
 assert.deepEqual(read(conversation),['turn']);
 const stop=new AbortController(); const first=[]; const second=[];
 const reading=async(into)=>{ for await(const event of followTurns(conversation,0,stop.signal)) { into.push(event.kind); if(event.kind==='end') return; } };
 const reads=[reading(first),reading(second)];
 fake.settings.chat.release(liveOf(session).live);
 await Promise.all(reads);
 stop.abort();
 assert.deepEqual(first,['turn','step','step','delta','delta','end']);
 assert.deepEqual(second,first);
});

test('the Turn goes on when the socket drops: the holder opens it again and plays back what it missed, once',async()=>{
 const conversation=randomUUID();
 const {session}=await openTurns(connection,{conversation,session:null});
 await sendTurn({conversation,text:'DELAY 1\nREPLY after the drop'});
 await until(()=>openTurn(conversation),'the Turn to open');
 for(const ws of fake.settings.chat.sockets) ws.terminate();
 await until(()=>fake.settings.chat.sockets.size===0,'the socket to close');
 // The Turn runs on with no socket bound; the holder's socket comes back on its own and resumes the session.
 fake.settings.chat.release(liveOf(session).live);
 await ended(conversation);
 assert.deepEqual(read(conversation),['turn','after ','the ','drop','end done']);
});

test('a Turn that ended while the socket was away is ended, and one the Engine began meanwhile runs on to its reply',async()=>{
 const conversation=randomUUID();
 const {session}=await openTurns(connection,{conversation,session:null});
 const first=await sendTurn({conversation,text:'DELAY 1\nREPLY gone'});
 await until(()=>openTurn(conversation)===first.turn,'the first Turn to open');
 for(const ws of fake.settings.chat.sockets) ws.terminate();
 await until(()=>fake.settings.chat.sockets.size===0,'the socket to close');
 // The first Turn ends with no socket bound, so the session is resumed not running; the next one begins while the
 // holder asks what it missed.
 fake.settings.chat.release(liveOf(session).live);
 await until(()=>!liveOf(session).running,'the first Turn to end');
 fake.settings.chat.beforeReplay=chat=>fake.settings.chat.begin(chat,'DELAY 1\nREPLY still here');
 await until(()=>turnEvents(conversation,0).filter(event=>event.kind==='turn').length===2,'the second Turn to begin');
 fake.settings.chat.release(liveOf(session).live);
 await ended(conversation,2);
 assert.deepEqual(read(conversation),['turn','gone','end done','turn','still ','here','end done']);
 assert.equal(openTurn(conversation),null);
});

test('a catch-up the Engine fails takes none of the events held meanwhile, and the next one plays the missed ones in order',async()=>{
 const conversation=randomUUID();
 const {session}=await openTurns(connection,{conversation,session:null});
 const first=await sendTurn({conversation,text:'DELAY 1\nREPLY gone'});
 await until(()=>openTurn(conversation)===first.turn,'the first Turn to open');
 for(const ws of fake.settings.chat.sockets) ws.terminate();
 await until(()=>fake.settings.chat.sockets.size===0,'the socket to close');
 fake.settings.chat.release(liveOf(session).live);
 await until(()=>!liveOf(session).running,'the first Turn to end');
 // The next Turn begins while the holder asks what it missed, and that ask fails: its start is held, not taken.
 fake.settings.chat.failReplay=1;
 fake.settings.chat.beforeReplay=chat=>fake.settings.chat.begin(chat,'DELAY 1\nREPLY still here');
 await until(()=>turnEvents(conversation,0).filter(event=>event.kind==='turn').length===2,'the second Turn to begin');
 fake.settings.chat.release(liveOf(session).live);
 await ended(conversation,2);
 assert.deepEqual(read(conversation),['turn','gone','end done','turn','still ','here','end done']);
 assert.equal(openTurn(conversation),null);
});

test('a message sent while the socket comes back shares the session\'s one attach, and runs after the Turn still open',async()=>{
 const conversation=randomUUID();
 const {session}=await openTurns(connection,{conversation,session:null});
 const first=await sendTurn({conversation,text:'DELAY 1\nREPLY one'});
 await until(()=>openTurn(conversation)===first.turn,'the first Turn to open');
 for(const ws of fake.settings.chat.sockets) ws.terminate();
 await until(()=>fake.settings.chat.sockets.size===0,'the socket to close');
 const again=await openTurns(connection,{conversation,session});
 assert.equal(again.state,'open');
 const second=await sendTurn({conversation,text:'REPLY two'});
 assert.equal(second.state,'queued');
 fake.settings.chat.release(liveOf(session).live);
 await ended(conversation,2);
 assert.deepEqual(read(conversation),['turn','one','end done','turn','two','end done']);
});

test('a Turn whose session the Engine no longer holds when the socket comes back ends failed, and the other Conversations go on',async()=>{
 const lost=randomUUID();
 const {session}=await openTurns(connection,{conversation:lost,session:null});
 const gone=await sendTurn({conversation:lost,text:'DELAY 1\nREPLY never'});
 await until(()=>openTurn(lost)===gone.turn,'the Turn to open');
 // The Engine forgets the session (deleted, or its profile removed) while the socket is away.
 const live=liveOf(session).live;
 fake.settings.chat.live.delete(live); fake.settings.sessions.delete(session);
 for(const ws of fake.settings.chat.sockets) ws.terminate();
 await until(()=>fake.settings.chat.sockets.size===0,'the socket to close');
 await until(()=>turnEvents(lost,0).some(event=>event.kind==='end'),'the lost Turn to end');
 assert.deepEqual(turnEvents(lost,0).filter(event=>event.kind==='end').map(event=>[event.turn,event.outcome]),[[gone.turn,'failed']]);
 // Another Conversation on the same Engine opens and runs at once.
 const other=randomUUID();
 assert.equal((await openTurns(connection,{conversation:other,session:null})).state,'open');
 const sent=await sendTurn({conversation:other,text:'REPLY still here'});
 assert.equal(sent.state,'started');
 await ended(other);
 assert.deepEqual(read(other),['turn','still ','here','end done']);
});

test('a message sent while a Turn runs is queued by the Engine and runs after it, as its own Turn',async()=>{
 const conversation=randomUUID();
 const {session}=await openTurns(connection,{conversation,session:null});
 const first=await sendTurn({conversation,text:'DELAY 1\nREPLY first'});
 await until(()=>openTurn(conversation)===first.turn,'the first Turn to open');
 const second=await sendTurn({conversation,text:'REPLY second'});
 assert.equal(second.state,'queued');
 fake.settings.chat.release(liveOf(session).live);
 await ended(conversation,2);
 assert.deepEqual(turnEvents(conversation,0).filter(event=>event.kind==='end').map(event=>event.turn),[first.turn,second.turn]);
 assert.deepEqual(fake.settings.sessions.get(session).messages.filter(row=>row.role==='assistant').map(row=>row.content),['first','second']);
});

test('Stop ends the running Turn with the Engine\'s own stop',async()=>{
 const conversation=randomUUID();
 await openTurns(connection,{conversation,session:null});
 await sendTurn({conversation,text:'DELAY 1\nREPLY never seen'});
 await until(()=>openTurn(conversation),'the Turn to open');
 assert.equal(await stopTurn({conversation}),'stopped');
 await ended(conversation);
 assert.deepEqual(read(conversation),['turn','end stopped']);
 assert.equal(await stopTurn({conversation}),'notRunning');
});

test('two Conversations run at once on the Engine\'s one socket',async()=>{
 const a=randomUUID(); const b=randomUUID();
 await openTurns(connection,{conversation:a,session:null});
 await openTurns(connection,{conversation:b,session:null});
 await Promise.all([sendTurn({conversation:a,text:'REPLY for a'}),sendTurn({conversation:b,text:'REPLY for b'})]);
 await ended(a); await ended(b);
 assert.deepEqual(read(a),['turn','for ','a','end done']);
 assert.deepEqual(read(b),['turn','for ','b','end done']);
 assert.equal(fake.settings.chat.sockets.size,1);
});

test('two tabs opening one Conversation at once share its one session and one record of its events',async()=>{
 const conversation=randomUUID();
 const [first,second]=await Promise.all([openTurns(connection,{conversation,session:null}),openTurns(connection,{conversation,session:null})]);
 assert.equal(first.state,'open'); assert.equal(second.session,first.session);
 const sent=await sendTurn({conversation,text:'REPLY once'});
 await ended(conversation);
 assert.deepEqual(read(conversation),['turn','once','end done']);
 assert.equal(turnEvents(conversation,0)[0].turn,sent.turn);
});

test('a reader away while the Turn ends reads its end at once, with no new event to wake it',async()=>{
 const conversation=randomUUID();
 const {session}=await openTurns(connection,{conversation,session:null});
 await sendTurn({conversation,text:'DELAY 1\nREPLY late'});
 await until(()=>openTurn(conversation),'the Turn to open');
 const stop=new AbortController(); const reader=followTurns(conversation,0,stop.signal);
 assert.equal((await reader.next()).value.kind,'turn');
 // The rest of the Turn comes while the reader is away, at its yield.
 fake.settings.chat.release(liveOf(session).live);
 await ended(conversation);
 const kinds=[];
 for(;;) {
  const next=await Promise.race([reader.next(),new Promise(resolve=>setTimeout(()=>resolve({late:true}),2000))]);
  assert.ok(!next.late,'the events were waiting and were not read');
  kinds.push(next.value.kind); if(next.value.kind==='end') break;
 }
 stop.abort();
 assert.deepEqual(kinds,['delta','end']);
});

test('a message whose answer is lost is taken as started, never sent again, and its Turn keeps its name',async()=>{
 const conversation=randomUUID();
 const {session}=await openTurns(connection,{conversation,session:null});
 fake.settings.chat.dropOnSubmit=true;
 const sent=await sendTurn({conversation,text:'REPLY taken once'});
 assert.equal(sent.state,'started');
 await ended(conversation);
 assert.deepEqual(read(conversation),['turn','taken ','once','end done']);
 assert.equal(turnEvents(conversation,0)[0].turn,sent.turn);
 assert.deepEqual(fake.settings.sessions.get(session).messages.filter(row=>row.role==='user').map(row=>row.content),['REPLY taken once']);
});

test('a reply longer than the events kept is read back whole, from its Turn\'s start',async()=>{
 const conversation=randomUUID();
 await openTurns(connection,{conversation,session:null});
 const words=Array.from({length:2500},(_,at)=>`w${at}`);
 await sendTurn({conversation,text:`CALL skills_list {}\nREPLY ${words.join(' ')}`});
 await ended(conversation);
 const events=turnEvents(conversation,0);
 assert.ok(events.length<=2000);
 assert.deepEqual(events.slice(0,3).map(event=>event.kind==='step'?`${event.step.tool} ${event.step.state}`:event.kind),['turn','skills_list started','skills_list done']);
 assert.equal(events.filter(event=>event.kind==='delta').map(event=>event.text).join(''),words.join(' '));
 assert.equal(events.at(-1).kind,'end');
});

test('a reader behind while a long reply is kept shorter is told each word once',async()=>{
 const conversation=randomUUID();
 await openTurns(connection,{conversation,session:null});
 const words=Array.from({length:2500},(_,at)=>`w${at}`);
 await sendTurn({conversation,text:`REPLY ${words.join(' ')}`});
 await until(()=>openTurn(conversation),'the Turn to open');
 const stop=new AbortController(); const reader=followTurns(conversation,0,stop.signal);
 // The reader takes the start and the first 100 words, then falls behind while the rest arrive and are kept shorter.
 const told=[];
 for(let read=0;read<101;read++) { const {value}=await reader.next(); if(value.kind==='delta') told.push(value.text); }
 await ended(conversation);
 assert.ok(turnEvents(conversation,0).length<=2000);
 for(;;) { const {value}=await reader.next(); if(value.kind==='delta') told.push(value.text); if(value.kind==='end') break; }
 stop.abort();
 assert.equal(told.join(''),words.join(' '));
});

test('Stop ends the running Turn and the ones queued behind it, which the Engine lets go with it',async()=>{
 const conversation=randomUUID();
 const {session}=await openTurns(connection,{conversation,session:null});
 const first=await sendTurn({conversation,text:'DELAY 1\nREPLY never seen'});
 await until(()=>openTurn(conversation)===first.turn,'the first Turn to open');
 const second=await sendTurn({conversation,text:'REPLY never run'});
 assert.equal(second.state,'queued');
 assert.equal(await stopTurn({conversation}),'stopped');
 await ended(conversation,2);
 // The queued Turn is told ended first, so the running Turn's end can name it (lib/conversation-live.mjs).
 assert.deepEqual(turnEvents(conversation,0).filter(event=>event.kind==='end').map(event=>[event.turn,event.outcome]),
  [[second.turn,'stopped'],[first.turn,'stopped']]);
 assert.equal(openTurn(conversation),null);
 assert.ok(!fake.settings.sessions.get(session).messages.some(row=>row.content==='never run'));
});

test('a message sent while Stop is on its way is not let go with the queued ones: it runs as its own Turn',async()=>{
 const conversation=randomUUID();
 await openTurns(connection,{conversation,session:null});
 const first=await sendTurn({conversation,text:'DELAY 1\nREPLY never seen'});
 await until(()=>openTurn(conversation)===first.turn,'the first Turn to open');
 const second=await sendTurn({conversation,text:'REPLY never run'});
 // Stop goes out, and another tab sends before its answer comes back: the Engine takes that send after the stop.
 const stopping=stopTurn({conversation});
 const third=await sendTurn({conversation,text:'REPLY after the stop'});
 assert.equal(await stopping,'stopped');
 await until(()=>turnEvents(conversation,0).some(event=>event.kind==='end'&&event.turn===third.turn&&event.outcome==='done'),'the third Turn to end done');
 assert.deepEqual(turnEvents(conversation,0).filter(event=>event.kind==='end').map(event=>[event.turn,event.outcome]),
  [[second.turn,'stopped'],[first.turn,'stopped'],[third.turn,'done']]);
});

test('a queued message\'s Turn, once it begins and is stopped, names the Engine\'s row of its message',async()=>{
 const conversation=randomUUID();
 const {session}=await openTurns(connection,{conversation,session:null});
 const first=await sendTurn({conversation,text:'DELAY 1\nREPLY first'});
 await until(()=>openTurn(conversation)===first.turn,'the first Turn to open');
 const text='DELAY 1\nREPLY never';
 const second=await sendTurn({conversation,text});
 assert.equal(second.state,'queued');
 assert.equal(second.row,undefined);
 fake.settings.chat.release(liveOf(session).live);
 await until(()=>openTurn(conversation)===second.turn,'the queued Turn to begin');
 assert.equal(await stopTurn({conversation}),'stopped');
 await ended(conversation,2);
 const end=turnEvents(conversation,0).find(event=>event.kind==='end'&&event.turn===second.turn);
 assert.equal(end.outcome,'stopped');
 assert.equal(end.row,fake.settings.sessions.get(session).messages.find(row=>row.role==='user'&&row.content===text).id);
});

test('each Turn names the Engine\'s row of its message, a queued one\'s too, so what each Turn did is read from its own',async()=>{
 const conversation=randomUUID();
 const {session}=await openTurns(connection,{conversation,session:null});
 const first=await sendTurn({conversation,text:'DELAY 1\nREPLY first'});
 await until(()=>openTurn(conversation)===first.turn,'the first Turn to open');
 const rowOf=text=>fake.settings.sessions.get(session).messages.find(row=>row.role==='user'&&row.content===text).id;
 assert.deepEqual(turnRows(conversation),[rowOf('DELAY 1\nREPLY first')],'the open Turn\'s row');
 const second=await sendTurn({conversation,text:'DELAY 1\nREPLY second'});
 assert.equal(second.state,'queued');
 fake.settings.chat.release(liveOf(session).live);
 await until(()=>openTurn(conversation)===second.turn,'the queued Turn to begin');
 await until(()=>turnRows(conversation).length===2,'the queued Turn\'s row');
 assert.deepEqual(turnRows(conversation),[rowOf('DELAY 1\nREPLY first'),rowOf('DELAY 1\nREPLY second')],'the ended Turn\'s and the one running now');
 fake.settings.chat.release(liveOf(session).live);
 await ended(conversation,2);
 assert.deepEqual(turnRows(conversation),[rowOf('DELAY 1\nREPLY first'),rowOf('DELAY 1\nREPLY second')]);
});

test('a Stop that names a Turn which has ended stops nothing, and the queued Turn begun since runs on to its reply',async()=>{
 const conversation=randomUUID();
 const {session}=await openTurns(connection,{conversation,session:null});
 const first=await sendTurn({conversation,text:'DELAY 1\nREPLY first'});
 await until(()=>openTurn(conversation)===first.turn,'the first Turn to open');
 const second=await sendTurn({conversation,text:'DELAY 1\nREPLY second'});
 fake.settings.chat.release(liveOf(session).live);
 await until(()=>openTurn(conversation)===second.turn,'the queued Turn to begin');
 // The page's Stop named the first Turn, which ended while the Engine was looked up.
 assert.equal(await stopTurn({conversation,turn:first.turn}),'notRunning');
 fake.settings.chat.release(liveOf(session).live);
 await ended(conversation,2);
 assert.deepEqual(turnEvents(conversation,0).filter(event=>event.kind==='end').map(event=>[event.turn,event.outcome]),[[first.turn,'done'],[second.turn,'done']]);
 assert.deepEqual(fake.settings.sessions.get(session).messages.filter(row=>row.role==='assistant').map(row=>row.content),['first','second']);
});

test('a reader away while its Turn ends and two more begin still reads its Turn\'s end',async()=>{
 const conversation=randomUUID();
 const {session}=await openTurns(connection,{conversation,session:null});
 const first=await sendTurn({conversation,text:'DELAY 1\nREPLY one'});
 await until(()=>openTurn(conversation)===first.turn,'the first Turn to open');
 const stop=new AbortController(); const reader=followTurns(conversation,0,stop.signal);
 // The reader takes the first Turn's start, then is away while that Turn ends and two more begin and end.
 const {value:start}=await reader.next();
 assert.equal(start.turn,first.turn);
 await sendTurn({conversation,text:'REPLY two'});
 const third=await sendTurn({conversation,text:'REPLY three'});
 fake.settings.chat.release(liveOf(session).live);
 await until(()=>turnEvents(conversation,0).some(event=>event.kind==='end'&&event.turn===third.turn),'the third Turn to end');
 let end;
 for(;;) { const {value}=await reader.next(); if(value.kind==='end') { end=value; break; } }
 stop.abort();
 assert.equal(end.turn,first.turn);
});

test('an Engine that cannot be reached is answered unreachable, and nothing is sent',async()=>{
 const conversation=randomUUID();
 const gone={...connection,managementAddress:'http://127.0.0.1:9'};
 assert.deepEqual(await openTurns(gone,{conversation,session:null}),{state:'unreachable'});
 assert.deepEqual(await sendTurn({conversation,text:'hello'}),{state:'notOpen'});
});

test('the model\'s reasoning is the Turn\'s thinking, timed from the Turn\'s start to its last words of thought, and its time is kept with the Turn\'s end',async t=>{
 const conversation=randomUUID();
 const {session}=await openTurns(connection,{conversation,session:null});
 // The clock is the test's: the Turn begins and starts thinking at 1000, thinks on until 13000, then runs a Step and
 // writes its reply.
 t.mock.timers.enable({apis:['Date'],now:1000});
 await sendTurn({conversation,text:'THINK Totals by channel\nDELAY 1\nTHINK first.\nCALL skills_list {}\nREPLY Here it is.'});
 await until(()=>turnEvents(conversation,0).some(event=>event.kind==='thought'&&event.text.includes('channel')),'the thinking to stream');
 assert.equal(turnEvents(conversation,0).filter(event=>event.kind==='thought').at(-1).ms,0,'how long it has thought so far');
 t.mock.timers.setTime(13000);
 fake.settings.chat.release(liveOf(session).live);
 await until(()=>turnEvents(conversation,0).some(event=>event.kind==='step'),'the Step to start');
 t.mock.timers.setTime(20000);
 await ended(conversation);
 const thoughts=turnEvents(conversation,0).filter(event=>event.kind==='thought');
 assert.equal(thoughts.map(event=>event.text).join(''),'Totals by channel\nfirst.\n');
 assert.equal(thoughts.at(-1).ms,12000,'from the Turn\'s start to its last words of thought');
 assert.deepEqual(read(conversation).filter(line=>!line.startsWith('thought')),['turn','skills_list started','skills_list done','Here ','it ','is.','end done']);
 const end=turnEvents(conversation,0).find(event=>event.kind==='end');
 // Writing the reply after the thinking is no thinking: its time is the thinking's alone.
 assert.equal(end.thought,12000);
 assert.equal(thoughtTime(conversation,end.row),12000,'read back by the row of the message the Turn answered');
 assert.equal(thoughtTime(conversation,end.row+1000),null);
 // The Engine keeps the reasoning in its session; gtmworks keeps none of it.
 assert.equal(fake.settings.sessions.get(session).messages.find(row=>row.role==='assistant').reasoning,'Totals by channel\nfirst.');
});

test('a Turn with no reasoning has no thinking, and no time is kept for it',async()=>{
 const conversation=randomUUID();
 await openTurns(connection,{conversation,session:null});
 await sendTurn({conversation,text:'REPLY plain'});
 await ended(conversation);
 const end=turnEvents(conversation,0).find(event=>event.kind==='end');
 assert.equal(turnEvents(conversation,0).some(event=>event.kind==='thought'),false);
 assert.equal('thought' in end,false);
 assert.equal(thoughtTime(conversation,end.row),null);
});
