import { createHash, randomUUID } from 'node:crypto';
import { bodyLimit, engineSocket, managementAddress } from './transport.mjs';
import { cleanPreview, sessionIdLike, stepTool } from './sessions.mjs';
import { reachable } from './wire.mjs';

// The socket holder (ADR 0046 items 1 and 2, #1473): a private Conversation's Turns run on the Engine's own chat channel,
// the management listener's JSON-RPC socket (/api/ws, tui_gateway/ in the pinned v0.23.0), as Hermes Desktop's chat
// drives it (docs/engine-probes/conversation-socket.md). This one process of gtmworks, the web server, holds one socket
// for each Engine, opened by the first act on it and kept open; nothing a person's page holds is on it. It says it
// answers the Engine's own requests (client.capabilities), so a Turn's Steps and its approvals are followed with no page
// open, and after a drop it resumes each session with a Turn open and plays back, by sequence number, what it missed.
//
// Its interface is a Conversation's acts and a Conversation's events: open its session, send a message, stop its Turn;
// and "the events of this Conversation since N", in gtmworks's own words (a Turn began, its thinking's next words, a Step
// started or ended, the reply's next words, the Turn ended). This is the only module that names a socket method, a live session id or a frame:
// a Conversation is known here by gtmworks's own id and by its stored session id, which the Engine's session routes read.
// It keeps the events of a Conversation's last two Turns in memory, for the last keptChats Conversations, and nothing
// else; gtmworks stores none of it (ADR 0033), and a Turn's record is the Engine's session, read through the routes it
// is read with today.
//
// Read in the pinned Engine's code, not run by the probe: prompt.submit's `queued: true` (contracts/prompt_voice.py,
// session_auto_continue.py _handle_busy_submit) is the Desktop's own queue drain. Without it a message sent while a Turn
// runs is taken by the Engine's busy mode, whose default redirects the running Turn; with it the message waits in the
// Engine's own queue and runs after (ADR 0046 item 4: the queue is the Engine's). session.create's `idempotency_key`
// (contracts/sessions.py) answers a create asked again with the session it made the first time.
//
// shortcut: a Turn open when this process stops is not resumed by the next one, and the Engine's approval and clarify
// requests are kept, unanswered, until their own time limit; #1486 and #1484 build those on this module.
// shortcut: a socket that drops with no Turn open is opened again by the next act, not at once, and an Engine nobody
// acted on since this process started has no socket; ADR 0046 item 2 asks for one at all times, which #1486's resume
// at start builds.
// shortcut: a Turn is named by the send that started it in the order the Engine begins them (`waiting`); a Turn the
// Engine begins that no send of this process asked for takes the next send's name.

const callTime=15000;
const reconnectMost=15000;
// Events of a Conversation kept for a reader who comes back: its last two Turns, and at most this many.
const keptEvents=2000;
// Conversations kept in memory: past this many, those with no Turn open and no reader are let go, the oldest first. One
// let go is opened again on its next act.
const keptChats=500;
// Tries to open a dropped socket again before the Turns it followed are told as ended: about a minute.
const triesMost=8;
// How long a message whose answer was lost waits for its Turn to begin before its name is let go: past the tries above.
const uncertainWait=90000;

// A Turn's thinking (#1487): `ms` is how long the Turn has thought so far, and the end's `thought` how long it thought in
// all, for a Turn that thought.
/** @typedef {{n:number,turn:string}&({kind:'turn'}|{kind:'thought',text:string,ms:number}|{kind:'step',step:{call:string,tool:string,preview:string|null,state:'started'|'done'|'failed'}}|{kind:'delta',text:string}|{kind:'end',outcome:'done'|'stopped'|'failed',row?:number,thought?:number})} TurnEvent */

/** @type {{links:Map<string,any>,chats:Map<string,any>,opening:Map<string,Promise<unknown>>}} */
const held=/** @type {any} */(globalThis)[Symbol.for('gtmworks.conversationTurns')]??=({links:new Map(),chats:new Map(),opening:new Map()});

const keyOf=connection=>`${managementAddress(connection)} ${createHash('sha256').update(String(connection.key)).digest('hex').slice(0,16)}`;

// One socket to one Engine, opened when an act first needs it and kept open: a drop opens it again after a short wait
// while a Conversation of it has a Turn open, and the next act opens it otherwise.
function linkOf(connection) {
 const key=keyOf(connection);
 let link=held.links.get(key);
 if(!link) {
  link={key,connection:{address:connection.address,key:connection.key,managementAddress:connection.managementAddress},socket:null,ready:null,calls:new Map(),next:1,byLive:new Map(),failures:0,timer:null};
  held.links.set(key,link);
 }
 return link;
}

/** The socket of a link, opened and answering requests. @returns {Promise<boolean>} */
function ready(link) {
 if(link.ready) return link.ready;
 link.ready=new Promise(resolve=>{
  let socket;
  try { socket=engineSocket(link.connection,{path:'/api/ws',search:{token:link.connection.key}}); } catch { link.ready=null; resolve(false); retry(link); return; }
  link.socket=socket;
  let opened=false;
  const late=setTimeout(()=>{ if(!opened) socket.close(); },callTime);
  socket.addEventListener('message',event=>{
   if(typeof event.data!=='string'||event.data.length>bodyLimit) return;
   let frame; try { frame=JSON.parse(event.data); } catch { return; }
   if(!opened) {
    if(frame?.method!=='event'||frame.params?.type!=='gateway.ready') return;
    opened=true; clearTimeout(late);
    // The Engine's requests (an approval, a clarify) come to this socket from here on.
    // A Turn that could not be resumed and played back closes the socket, so the next try (and the limit on tries)
    // follows it; the tries start again only once every Turn this process follows is back.
    void call(link,'client.capabilities',{server_requests:true}).then(()=>{ resolve(true); void attachAgain(link).then(back=>{ if(back) link.failures=0; else socket.close(); }); },()=>{ socket.close(); });
    return;
   }
   take(link,frame);
  });
  const closed=()=>{
   clearTimeout(late);
   if(link.socket!==socket) return;
   link.socket=null; link.ready=null;
   for(const waiting of link.calls.values()) waiting.reject(new Error('socket closed'));
   link.calls.clear();
   for(const chat of link.byLive.values()) chat.attached=false;
   resolve(false);
   retry(link);
  };
  socket.addEventListener('close',closed);
  socket.addEventListener('error',()=>{ try { socket.close(); } catch { /* closed */ } closed(); });
 });
 return link.ready;
}

// A Turn the Engine runs on goes on without this socket (section 8 of the probe): the socket opens again to follow it,
// sooner first. An Engine that does not answer for about a minute ends the Turns this process followed on it, as failed:
// their pages stop waiting and read the session, which holds what the Turn did.
function retry(link) {
 const open=[...link.byLive.values()].filter(chat=>chat.turn||chat.waiting.length);
 if(!open.length||link.timer) return;
 if(link.failures>=triesMost) {
  link.failures=0;
  for(const chat of open) {
   // A message sent whose Turn had not begun is told as ended too, before the Turn open: a page may follow it by its name.
   letGo(chat,'failed');
   if(chat.turn) ended(chat,'failed');
  }
  return;
 }
 const wait=Math.min(500*2**link.failures++,reconnectMost);
 link.timer=setTimeout(()=>{ link.timer=null; void ready(link); },wait);
 link.timer.unref?.();
}

/** One call on the link's socket and its answer. @returns {Promise<any>} */
function call(link,method,params) {
 const socket=link.socket;
 if(!socket||socket.readyState!==1) return Promise.reject(new NotSent('socket closed'));
 const id=link.next++;
 return new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>{ link.calls.delete(id); reject(new Error('timed out')); },callTime);
  link.calls.set(id,{resolve:value=>{ clearTimeout(timer); resolve(value); },reject:error=>{ clearTimeout(timer); reject(error); }});
  socket.send(JSON.stringify({jsonrpc:'2.0',id,method,params}));
 });
}
class Refused extends Error { constructor(code,message) { super(message); this.code=code; } }
// A call never sent: the Engine did not see it.
class NotSent extends Error {}

// A frame from the Engine: the answer to a call, one of its own requests, or an event of a session.
function take(link,frame) {
 if(typeof frame?.id==='number'&&frame.method===undefined) {
  const waiting=link.calls.get(frame.id); link.calls.delete(frame.id);
  if(!waiting) return;
  if(frame.error&&typeof frame.error==='object') waiting.reject(new Refused(Number(frame.error.code),String(frame.error.message??'')));
  else waiting.resolve(frame.result??null);
  return;
 }
 if(typeof frame?.id==='string'&&typeof frame.method==='string') {
  // An approval or a clarify the Turn waits on: kept with its session until it settles (#1484 answers it).
  const chat=link.byLive.get(String(frame.params?.session_id??''));
  if(chat) chat.requests.set(frame.id,{kind:frame.method});
  return;
 }
 if(frame?.method!=='event') return;
 const event=frame.params;
 const chat=link.byLive.get(String(event?.session_id??''));
 if(!chat?.attached) return;
 if(chat.buffer) chat.buffer.push(event);
 else heard(chat,event);
}

const add=(chat,event)=>{
 chat.events.push({n:++chat.n,...event});
 if(chat.events.length>keptEvents) compact(chat);
 for(const listener of chat.listeners) listener();
};
// Past keptEvents, each run of a reply's words in a row, and of its thinking's, becomes one event under the run's last
// number (the thinking's with its last time): a reader coming back reads the whole reply and every Step of the Turn. A run is never joined across the place a reader following now
// has taken its events to (`readers`), so a reader behind is told only words it has not read. Only a Turn of more Steps than that
// loses its oldest.
function compact(chat) {
 const kept=[]; const cursors=[...chat.readers].map(reader=>reader.seen);
 for(const event of chat.events) {
  const last=kept.at(-1);
  const joined=(event.kind==='delta'||event.kind==='thought')&&last?.kind===event.kind&&last.turn===event.turn&&!cursors.some(seen=>seen>=last.n&&seen<event.n);
  if(joined) kept[kept.length-1]={...event,text:last.text+event.text};
  else kept.push(event);
 }
 if(kept.length>keptEvents) kept.splice(0,Math.min(kept.length-keptEvents,readTo(chat,kept)));
 chat.events=kept;
}

// How many of `events` from the first every reader following now has taken (`readers`): the most that may be let go, so
// a reader away is still told what it has not read, its Turn's end among it.
function readTo(chat,events) {
 const oldest=Math.min(...[...chat.readers].map(reader=>reader.seen));
 const unread=events.findIndex(event=>event.n>oldest);
 return unread<0?events.length:unread;
}

// One event of a Conversation's live session, once: one the socket already took (a replay after a drop sends it again)
// is left. Only what a person reads is kept: the Turn's start, its tool calls, the reply's words and how it ended.
function heard(chat,event) {
 const seq=Number(event?.seq);
 if(Number.isSafeInteger(seq)) { if(seq<=chat.seq) return; chat.seq=seq; }
 const payload=event?.payload&&typeof event.payload==='object'?event.payload:{};
 switch(event?.type) {
 case 'message.start': {
  const turn=chat.waiting.shift()??`t-${randomUUID()}`;
  chat.sent.delete(turn);
  // A queued message's send was answered with no row: the Engine writes it as the Turn begins, and its history names it.
  const text=chat.queuedText.get(turn); chat.queuedText.delete(turn);
  if(text!==undefined) void rowOf(chat,turn,text);
  // The events before the last Turn's start are let go, but none a reader following now has not read: a reader coming
  // back comes for the Turn open and the one before.
  const before=chat.events.findLastIndex(each=>each.kind==='turn');
  if(before>0) chat.events.splice(0,Math.min(before,readTo(chat,chat.events)));
  chat.turn=turn; chat.calls=new Map(); chat.thinking=thinkingFrom(Date.now());
  add(chat,{turn,kind:'turn'});
  return;
 }
 // The model's reasoning (#1487), as Hermes Desktop's chat reads it: streamed (`reasoning.delta`), or a whole block from
 // a provider that does not stream it (`reasoning.available`, tool_progress.py), which the Engine sends only when the
 // same reasoning was not streamed. `thinking.delta` is the Engine's status line, never the model's reasoning.
 case 'reasoning.delta': case 'reasoning.available': {
  if(!chat.turn||typeof payload.text!=='string'||!payload.text) return;
  const thinking=chat.thinking??=thinkingFrom(Date.now());
  const now=Date.now();
  // A new stretch, or a whole block, after earlier thinking is a paragraph of its own, as the session's read joins them.
  const fresh=thinking.from===null||event.type==='reasoning.available';
  thinking.from??=thinking.since; thinking.last=now;
  const block=fresh&&thinking.reasoned?`\n\n${payload.text}`:payload.text;
  thinking.reasoned=true;
  add(chat,{turn:chat.turn,kind:'thought',text:block,ms:thinking.spent+now-thinking.from});
  return;
 }
 case 'tool.start': case 'tool.complete': {
  if(!chat.turn) return;
  const name=typeof payload.name==='string'?payload.name:'';
  const id=typeof payload.tool_id==='string'&&sessionIdLike.test(payload.tool_id)?payload.tool_id:null;
  // A tool whose name is no tool's, or one that names the Engine, is no Step (as a Run's events, lib/engine/runs.mjs).
  if(!stepTool(name)||!id) return;
  if(event.type==='tool.start') {
   if(chat.calls.has(id)) return;
   chat.calls.set(id,name);
   endThinkingStretch(chat);
   add(chat,{turn:chat.turn,kind:'step',step:{call:id,tool:name,preview:cleanPreview(payload.context),state:'started'}});
  } else {
   if(!chat.calls.has(id)) return;
   chat.calls.delete(id);
   endThinkingStretch(chat);
   // shortcut: the socket's tool.complete carries no failure flag; a tool whose answer is an error is read as failed.
   const result=payload.result;
   const failed=!!result&&typeof result==='object'&&(typeof result.error==='string'&&!!result.error||result.success===false);
   add(chat,{turn:chat.turn,kind:'step',step:{call:id,tool:name,preview:null,state:failed?'failed':'done'}});
  }
  return;
 }
 case 'message.delta':
  if(chat.turn&&typeof payload.text==='string'&&payload.text) { endThinkingStretch(chat); add(chat,{turn:chat.turn,kind:'delta',text:payload.text}); }
  return;
 case 'message.complete': {
  if(!chat.turn) return;
  // An interrupted turn takes the messages queued behind it with it (`_interrupt_session_turn` clears the Engine's
  // queue): they are told ended before it, so its end can name them.
  // A stop this process sent clears only the messages sent before it; one from elsewhere, all of them.
  if(payload.status==='interrupted') letGo(chat,'stopped',chat.stopping?.turn===chat.turn?chat.stopping.at:Infinity);
  ended(chat,payload.status==='interrupted'?'stopped':payload.status==='error'?'failed':'done');
  return;
 }
 default:
 }
}
// How long a Turn thinks (#1487), measured here as the Engine sends it, since the Engine says it nowhere: each stretch of
// thinking runs from the Turn's last other event (its start, a Step's start or end, the reply's words) to its last words
// of thought, and a Turn's time is the sum of its stretches. Writing the reply and running a Step are not thinking.
const thinkingFrom=since=>({since,from:/** @type {number|null} */(null),last:0,spent:0,reasoned:false});
// A stretch of thinking ends at the Turn's next other event, which starts the next stretch's clock.
function endThinkingStretch(chat) {
 const thinking=chat.thinking; if(!thinking) return;
 if(thinking.from!==null) { thinking.spent+=thinking.last-thinking.from; thinking.from=null; }
 thinking.since=Date.now();
}
// The end names the Engine's row of the message the Turn answered, when its send was told it (`rows`), and how long the
// Turn thought, when it did.
function ended(chat,outcome) {
 endThinkingStretch(chat);
 const turn=chat.turn; const thinking=chat.thinking;
 chat.turn=null; chat.calls=new Map(); chat.requests.clear(); chat.stopping=null; chat.thinking=null;
 endOf(chat,turn,outcome,thinking?.reasoned?thinking.spent:undefined);
}
const endOf=(chat,turn,outcome,thoughtMs=/** @type {number|undefined} */(undefined))=>{
 const row=chat.rows.get(turn); chat.rows.delete(turn); chat.sent.delete(turn); chat.queuedText.delete(turn);
 add(chat,{turn,kind:'end',outcome,...(row!==undefined?{row}:{}),...(thoughtMs!==undefined?{thought:thoughtMs}:{})});
};
// The Turns named by sends the Engine has not begun, ended: it will never begin them, so a page following one stops
// waiting and reads the session.
// The Engine's row of a queued message, read from the session's history as its Turn begins: the newest of the person's
// messages with its words. Asked on the socket before any stop of that Turn is sent, so it is answered before the
// stopped Turn's end comes; one that ends on its own first goes without it.
async function rowOf(chat,turn,text) {
 try {
  const history=await call(chat.link,'session.history',{session_id:chat.live});
  const messages=Array.isArray(history?.messages)?history.messages:[];
  const row=Number(messages.findLast(message=>message?.role==='user'&&message.text===text)?.row_id);
  if(Number.isSafeInteger(row)&&row>0&&chat.turn===turn) chat.rows.set(turn,row);
 } catch {}
}
// With `before`, only the sends written to the socket before that point (`written`) are let go: one written after the
// Engine's stop reaches it after the stop, which did not clear it, and it runs.
const letGo=(chat,outcome,before=Infinity)=>{
 const gone=chat.waiting.filter(turn=>(chat.sent.get(turn)??0)<before);
 chat.waiting=chat.waiting.filter(turn=>!gone.includes(turn));
 for(const turn of gone) endOf(chat,turn,outcome);
};
// The order sends and stops are written to the socket in, which is the order the Engine takes them in.
let written=0;

// After the socket opened again: each Conversation of this Engine with a Turn open is resumed on it (the same live
// session, section 8 of the probe) and given the events it missed, by sequence number.
// A session the Engine refuses to resume (it no longer holds it: deleted, or its profile removed) ends its Turns as
// failed, that Conversation alone: the socket stays open for the others, whose sends would fail while it was tried again.
async function attachAgain(link) {
 for(const chat of [...link.byLive.values()]) {
  if(chat.attached||!chat.turn&&!chat.waiting.length) continue;
  if(chat.attaching) { await chat.attaching.catch(()=>{}); if(chat.attached||!chat.turn&&!chat.waiting.length) continue; }
  const back=await attaching(chat,attach(link,chat)).then(()=>true,error=>error instanceof Refused?'refused':false);
  if(back==='refused') {
   chat.attached=false;
   if(link.byLive.get(chat.live)===chat) link.byLive.delete(chat.live);
   letGo(chat,'failed');
   if(chat.turn) ended(chat,'failed');
   continue;
  }
  if(!back) { chat.attached=false; return false; }
 }
 return true;
}
// The attach a session has in flight, kept on it until it settles.
function attaching(chat,work) {
 chat.attaching=work;
 const done=()=>{ if(chat.attaching===work) chat.attaching=null; };
 work.then(done,done);
 return work;
}
async function attach(link,chat) {
 const resumed=await call(link,'session.resume',{session_id:chat.stored,profile:chat.profile});
 const live=String(resumed?.session_id??'');
 if(live!==chat.live) chat.seq=0;
 chat.buffer=[];
 bind(link,chat,live);
 const open=chat.turn;
 await catchUp(link,chat);
 // A Turn whose end the Engine no longer plays back (its ring moved past it) has ended all the same: the session holds
 // its record, which the page reads at the end. Only the Turn open before the playback: one the playback began started
 // after the session was resumed not running, and runs on.
 if(resumed?.info?.running===false&&open&&chat.turn===open) { letGo(chat,'done'); ended(chat,'done'); }
}
// The events a session's live socket sent while its missed ones were asked for are held (`buffer`) and taken with them,
// in the Engine's order: one taken first would make the missed ones before it look already seen.
// An ask that fails takes none of them, for they would move the count past the missed ones: the session is let go from
// the socket, and the next attach asks again from the same number.
async function catchUp(link,chat) {
 let missed;
 try { missed=await call(link,'session.events.since',{session_id:chat.live,last_seen:chat.seq}); }
 catch(error) { chat.buffer=null; chat.attached=false; throw new Error('catch-up failed',{cause:error}); }
 const all=[...(Array.isArray(missed?.events)?missed.events:[]),...(chat.buffer??[])].sort((a,b)=>(Number(a?.seq)||0)-(Number(b?.seq)||0));
 chat.buffer=null;
 for(const event of all) heard(chat,event);
}
function bind(link,chat,live) {
 if(chat.live&&link.byLive.get(chat.live)===chat) link.byLive.delete(chat.live);
 chat.live=live; chat.attached=true;
 link.byLive.set(live,chat);
}

function chatOf(conversation) { return held.chats.get(conversation)??null; }

// The Conversation kept as the newest, and the oldest let go past keptChats while they have no Turn open and no reader.
function keep(conversation,chat) {
 held.chats.delete(conversation); held.chats.set(conversation,chat);
 for(const [id,old] of held.chats) {
  if(held.chats.size<=keptChats) return;
  if(old.turn||old.waiting.length||old.listeners.size||old.readers.size) continue;
  held.chats.delete(id);
  if(old.link.byLive.get(old.live)===old) old.link.byLive.delete(old.live);
 }
}

/**
 * A Conversation's session on its Engine, made ready for a Turn: the stored session `session` resumed on the socket, a
 * session a Run made included, or, where the Engine holds no such session (a Conversation whose first Turn this is), a
 * new session made for it, whose stored id is answered (`made`). Kept open on the socket from here on.
 * @param {{address:string,key:string,managementAddress?:string,profile:string}} connection
 * @param {{conversation:string,session:string|null}} open
 * @returns {Promise<{state:'open',session:string,made:boolean}|{state:'missing'|'unreachable'}>}
 */
export async function openTurns(connection,{conversation,session}) {
 if(!reachable(connection)) return {state:'unreachable'};
 // One open at a time for a Conversation: two tabs sending at once share one session and one record of its events.
 const before=held.opening.get(conversation)??Promise.resolve();
 const now=before.then(()=>openOnce(connection,{conversation,session}));
 const settled=now.catch(()=>{});
 held.opening.set(conversation,settled);
 void settled.then(()=>{ if(held.opening.get(conversation)===settled) held.opening.delete(conversation); });
 return now;
}
/** @returns {Promise<{state:'open',session:string,made:boolean}|{state:'missing'|'unreachable'}>} */
async function openOnce(connection,{conversation,session}) {
 const link=linkOf(connection);
 const known=chatOf(conversation);
 if(known&&known.link===link&&known.attached&&link.socket&&(!session||known.stored===session)) { keep(conversation,known); return {state:'open',session:known.stored,made:false}; }
 if(!await ready(link)) return {state:'unreachable'};
 const chat=known&&known.link===link?known:{conversation,link,profile:connection.profile,stored:'',live:'',attached:false,seq:0,n:known?.n??0,events:known?.events??[],
  turn:null,waiting:[],sent:new Map(),queuedText:new Map(),stopping:null,calls:new Map(),requests:new Map(),rows:known?.rows??new Map(),buffer:null,attaching:null,listeners:known?.listeners??new Set(),readers:known?.readers??new Set()};
 chat.profile=connection.profile;
 // One attach at a time for a session: one the socket's return began (attachAgain) is waited for, and is this open when
 // it holds the session asked for; two at once would each ask what was missed, and share what the socket sent meanwhile.
 while(chat.attaching) {
  await chat.attaching.catch(()=>{});
  if(chat.attached&&link.socket&&(!session||chat.stored===session)) { keep(conversation,chat); return {state:'open',session:chat.stored,made:false}; }
 }
 return await attaching(chat,openOn(link,connection,{conversation,session,chat}));
}
/** @returns {Promise<{state:'open',session:string,made:boolean}|{state:'missing'|'unreachable'}>} */
async function openOn(link,connection,{conversation,session,chat}) {
 try {
  let made=false; let answer=null;
  if(session) {
   try { answer=await call(link,'session.resume',{session_id:session,profile:connection.profile}); }
   catch(error) { if(!(error instanceof Refused&&error.code===4007)) throw error; }
  }
  if(!answer) {
   answer=await call(link,'session.create',{profile:connection.profile,idempotency_key:`gtmworks:${conversation}`});
   made=true;
  }
  const live=String(answer?.session_id??''); const stored=String(answer?.stored_session_id??session??'');
  if(!sessionIdLike.test(live)||!sessionIdLike.test(stored)) return {state:'unreachable'};
  // A live session's events are numbered from its start: the same live session goes on from the last one taken.
  if(live!==chat.live) chat.seq=0;
  chat.stored=stored;
  // A Turn the Engine still runs on this session (one this process did not see begin) is followed from where it is.
  const running=answer?.info?.running===true;
  if(running) chat.buffer=[];
  bind(link,chat,live);
  if(running) await catchUp(link,chat);
  keep(conversation,chat);
  return {state:'open',session:stored,made};
 } catch(error) {
  return {state:error instanceof Refused&&error.code===4064?'missing':'unreachable'};
 }
}

/**
 * A person's message as the Conversation's next Turn, on the session `openTurns` opened. While a Turn runs, the Engine
 * queues it and runs it after (`queued`). `turn` names the Turn it starts, as the events name it.
 * @param {{conversation:string,text:string}} sent
 * The Engine's row of the message is answered (`row`) when it wrote one at once.
 * @returns {Promise<{state:'started'|'queued',turn:string,row?:number}|{state:'notOpen'|'unreachable'}>}
 */
export async function sendTurn({conversation,text}) {
 const chat=chatOf(conversation);
 if(!chat?.attached||!chat.link.socket) return {state:'notOpen'};
 const turn=`t-${randomUUID()}`;
 // Named before it is sent: the Turn's first event may come before the answer.
 chat.waiting.push(turn); chat.sent.set(turn,++written);
 try {
  const answer=await call(chat.link,'prompt.submit',{session_id:chat.live,text,queued:true});
  const row=Number(answer?.user_row_id);
  if(!Number.isSafeInteger(row)||row<=0) {
   if(answer?.status==='queued'&&chat.waiting.includes(turn)) chat.queuedText.set(turn,text);
   return {state:answer?.status==='queued'?'queued':'started',turn};
  }
  // Kept until the Turn ends, unless the Turn ended before this answer came.
  if(chat.waiting.includes(turn)||chat.turn===turn) chat.rows.set(turn,row);
  return {state:answer?.status==='queued'?'queued':'started',turn,row};
 } catch(error) {
  // Never sent, or refused by the Engine: nothing was started, and the same message may be sent again.
  if(error instanceof NotSent||error instanceof Refused) { chat.waiting=chat.waiting.filter(each=>each!==turn); chat.sent.delete(turn); chat.queuedText.delete(turn); return {state:'unreachable'}; }
  // Sent, and its answer lost (the socket dropped, or no answer in time): the Engine may have taken it, and a message
  // sent again would run twice, as the socket's submit carries no key. It is answered as started; its name waits for the
  // Turn's start, which the socket plays back once it opens again, and is let go if no Turn begins by then.
  // While a Turn runs, the Engine's queue may still hold it: it is let go only once no Turn has run for that long.
  const forget=()=>{
   if(!chat.waiting.includes(turn)) return;
   if(chat.turn) { setTimeout(forget,uncertainWait).unref?.(); return; }
   chat.waiting=chat.waiting.filter(each=>each!==turn); chat.sent.delete(turn); chat.queuedText.delete(turn);
   add(chat,{turn,kind:'end',outcome:'failed'});
  };
  setTimeout(forget,uncertainWait).unref?.();
  return {state:'started',turn};
 }
}

/** The Conversation's running Turn stopped with the Engine's own stop. A stop that names its Turn (`turn`) stops only
 * that one: the Engine's stop takes whichever Turn runs now, so a Turn that ended while the stop was on its way leaves the
 * one begun since running. @param {{conversation:string,turn?:string}} stop
 * @returns {Promise<'stopped'|'notRunning'|'unreachable'>} */
export async function stopTurn({conversation,turn}) {
 const chat=chatOf(conversation);
 if(!chat?.turn||turn!==undefined&&chat.turn!==turn) return 'notRunning';
 if(!chat.attached||!chat.link.socket) return 'unreachable';
 const stopping={turn:chat.turn,at:++written};
 chat.stopping=stopping;
 // Kept until the stopped Turn ends (`ended`), whichever of the stop's answer and the Turn's end comes first.
 try { await call(chat.link,'session.interrupt',{session_id:chat.live}); }
 catch { if(chat.stopping===stopping) chat.stopping=null; return 'unreachable'; }
 // The Engine lets go of the messages queued behind the Turn with it (`_interrupt_session_turn` clears its queue), those
 // sent before the stop.
 letGo(chat,'stopped',stopping.at);
 return 'stopped';
}

/** The Turn the Conversation has open now, as this process follows it, or the one a send just started, which the Engine
 * has not begun yet; null when it has none. @param {string} conversation */
export const openTurn=conversation=>{ const chat=chatOf(conversation); return chat?.turn??chat?.waiting[0]??null; };

/** The Conversation's session as this process holds it on the Engine's socket: `session`, the Engine's own stored id,
 * once open, which a first send's row takes only after; `opening` while the Engine makes or resumes it, when the row may
 * still name the id gtmworks chose, which the Engine does not hold; null when this process holds none.
 * @param {string} conversation @returns {{session:string}|{opening:true}|null} */
export const heldSession=conversation=>{
 const stored=chatOf(conversation)?.stored;
 if(stored) return {session:stored};
 return held.opening.has(conversation)?{opening:true}:null;
};

/** Whether a Turn of the Conversation ended in this process, among the events it keeps. @param {string} conversation */
export const turnEnded=conversation=>(chatOf(conversation)?.events??[]).some(event=>event.kind==='end');

/** The Engine's rows of the messages of the Conversation's Turns this process knows, in the order they began: those that
 * ended among the events it keeps, then the one open now, once its row is known. What each Turn did is read from the
 * answers after its own message (lib/company-apps.mjs noteToolSignIns), so a Turn that began after another hides none of
 * its answers. @param {string} conversation @returns {number[]} */
export const turnRows=conversation=>{
 const chat=chatOf(conversation); if(!chat) return [];
 const rows=chat.events.flatMap(event=>event.kind==='end'&&event.row!==undefined?[event.row]:[]);
 const open=chat.turn?chat.rows.get(chat.turn):undefined;
 return [...new Set(open!==undefined?[...rows,open]:rows)];
};

/** How long the Turn that answered the Engine's row `row` of a person's message thought, in milliseconds (#1487), while
 * this process keeps that Turn's end; null when it did not think, or is not kept. The time is measured as the Turn ran
 * and kept nowhere else: a read of the session after it is let go shows the thinking without its time.
 * @param {string} conversation @param {number} row @returns {number|null} */
export const thoughtTime=(conversation,row)=>{
 const end=chatOf(conversation)?.events.findLast(event=>event.kind==='end'&&event.row===row);
 return typeof end?.thought==='number'?end.thought:null;
};

/** The Conversation's events after the `since`-th, as this process kept them. @param {string} conversation @param {number} since @returns {TurnEvent[]} */
export const turnEvents=(conversation,since)=>(chatOf(conversation)?.events??[]).filter(event=>event.n>since);

/**
 * The Conversation's events after the `since`-th as they come, until `signal` ends the read.
 * @param {string} conversation @param {number} since @param {AbortSignal} signal @returns {AsyncGenerator<TurnEvent>}
 */
export async function* followTurns(conversation,since,signal) {
 let seen=since;
 // Where this reader has read to, which the events kept never join across (compact).
 const reader={seen}; let reading=null;
 try {
  for(;;) {
   const chat=chatOf(conversation);
   if(chat&&reading!==chat) { reading?.readers.delete(reader); chat.readers.add(reader); reading=chat; }
   // The events read now are told from this copy, whatever the events kept become meanwhile: this reader's place is the
   // last of them from here on.
   const fresh=turnEvents(conversation,seen);
   reader.seen=fresh.at(-1)?.n??seen;
   for(const event of fresh) { seen=event.n; yield event; }
   if(signal.aborted) return;
   await new Promise(resolve=>{
    const listeners=chat?.listeners??null;
    const done=()=>{ listeners?.delete(done); signal.removeEventListener('abort',done); clearTimeout(timer); resolve(undefined); };
    // A Conversation this process holds nothing of yet is looked at again in a moment.
    const timer=setTimeout(done,listeners?60000:1000);
    listeners?.add(done); signal.addEventListener('abort',done,{once:true});
    // An event added while the reader was away (between its last yield and now) told no listener: it is read at once.
    if(turnEvents(conversation,seen).length) done();
   });
   if(signal.aborted) return;
  }
 } finally { reading?.readers.delete(reader); }
}

/** Closes every socket and forgets every Conversation (tests). */
export function forgetTurns() {
 for(const link of held.links.values()) { clearTimeout(link.timer); const socket=link.socket; link.socket=null; link.ready=null; try { socket?.close(); } catch { /* closed */ } }
 held.links.clear(); held.chats.clear(); held.opening.clear();
}
