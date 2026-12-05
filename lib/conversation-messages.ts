import 'server-only';
import { createHash } from 'node:crypto';
import type { supabase } from './supabase';
import { readAloudable, type ConversationMessage, type MessageFile, type Thought } from './conversations';
import type { SessionMessage, SessionUsage } from './engine.mjs';
import { agentEngine, companyEngine, heldSession, seenAgents, stepsBetween, thoughtTime } from './engine/handle.mjs';
import { connectionsTool, noteToolSignIns } from './company-apps.mjs';
import { fileTagName, takeFileTags } from './media-tags.mjs';
import { ownReplyFile, readReplyFile } from './reply-files.mjs';
import { pictureType } from './file-preview.mjs';
import { openingFor } from './lead-opening.mjs';
import { namedMessages, type PageMessage } from './conversation-steps';
import { questionTool, questionsAt } from './conversation-questions';
import { agentWords, isCutRow, isStopRow, stoppedTurn } from './stopped-turn';
import { speechParts } from './reply-speech.mjs';

type Database=Awaited<ReturnType<typeof supabase>>;
type Found={id:string,agent_id:string|null,agent_name:string,hermes_session_id?:string|null,lead_opening?:boolean,person_id?:string,created_at?:string};
type ConversationMessagesPage={state:'found',messages:ConversationMessage[],nextOffset:number,hasMore:boolean}|{state:'none'|'notSeen'|'missing'|'agentMissing'|'refused'|'unreachable'};
const summary=/^\s*\[CONTEXT COMPACTION/i;
// The Engine's Kanban notifier wakes the session a Card was made from with a user turn of its own (#844: "[kanban] Task
// <id> completed. Title: … Assignee: @<profile> Result: …"). It is the Engine's, never the person's words, and it names a
// profile: no row of the transcript, while the Agent's answer to it stays the Agent's.
const kanbanNotice=/^\s*\[kanban\] Task \S+ /;
/** @param {unknown} content */
function textOf(content:unknown) {
 if(typeof content==='string') return content.toWellFormed();
 if(Array.isArray(content)) return content.flatMap(part=>part&&typeof part==='object'&&typeof (part as {text?:unknown}).text==='string'?[(part as {text:string}).text]:[]).join('');
 return '';
}
/** @param {SessionMessage} [message] */
function atOf(message?:SessionMessage) {
 const seconds=Number(message?.timestamp);
 return Number.isFinite(seconds)?new Date(seconds*1000).toISOString():new Date(0).toISOString();
}
/** A message's own key, short enough for the record's numeric id and stable across pages and refreshes: the Engine's own
 * uid or id, else the message itself (the wire fake keeps no id), so the same message is the same row on every read. */
function idOf(message:SessionMessage) {
 const key=message?.message_uid??message?.id??`${message?.role}:${Number(message?.timestamp)||0}:${textOf(message?.content)}:${JSON.stringify(message?.tool_calls??message?.tool_call_id??message?.display_kind??'')}`;
 return Number.parseInt(createHash('sha1').update(String(key)).digest('hex').slice(0,10),16);
}
/** The Engine's summary without its own marker, which names the Engine's rule rather than anything a person wrote. */
function summaryText(content:unknown) {
 return textOf(content).replace(/\[CONTEXT COMPACTION[^\]]*\]/gi,'').trim();
}
const startsTurn=(message?:SessionMessage)=>message?.role==='user'&&(message.display_kind!=='hidden'||summary.test(textOf(message.content)));
// An assistant message that made a call is no reply, even when it carries narrative words: the Engine marks it
// finish_reason tool_calls, and the turn's reply comes after its results.
const toolTurn=(message?:SessionMessage)=>message?.role==='assistant'&&(message.finish_reason==='tool_calls'||(Array.isArray(message.tool_calls)&&message.tool_calls.length>0&&message.finish_reason!=='stop'));
// The words of a stored message as a person reads them, and what it carries (#880). An Agent's: a tool block gtmworks
// wrote into an old reply is not words, so it is taken out here; this is the display's own removal, never a call read
// back (#1059). Then each MEDIA: tag (ADR 0028) is taken out and kept as the path of a file it names, each path once, and
// a bare path in the Agent's own work folder (#1319) is a file it names, as a tag is. A person's (#1316): the pinned
// release keeps a Run's input as text (agent/session_persistence.py _durable_content), the images after the words: a blank line, one `[Image attached at: <path>]` line per image naming the file it committed
// (gateway/session_api_media.py restore_api_images), then one `[screenshot]` line per image. Those lines are taken out
// and each path kept, in order, for its image to be read from (lib/engine/files.mjs readPersonImage); the person never
// reads one. A message whose lines are not that whole shape, a `[screenshot]` line for each image line, is words alone,
// so words typed in that shape with no image are never read as one (the Engine pairs the two the same way,
// agent/image_replay.py _split_rebuilt_row). The Engine puts its own question in place of words a
// message with images alone has none of; that question is not the person's.
// shortcut: a person who types exactly the Engine's question with an image reads no words; upgrade if the Engine ever
// marks the question as its own.
const imageHint=/^\[Image attached at: (.+)\]$/;
const imageMarker=/^\[screenshot(?: detail=(?:low|high|auto))?\]$/;
const engineQuestion='What do you see in this image?';
const oldToolBlock=/```gtmworks-tool[ \t]*\r?\n[\s\S]*?\r?\n[ \t]*```[ \t]*/g;
/** @param {SessionMessage} [message] */
function messageParts(message:SessionMessage|undefined,profile:string):{body:string,paths:string[],images:string[]} {
 const text=textOf(message?.content);
 if(message?.role==='assistant') { const {body,paths}=takeFileTags(text.replace(oldToolBlock,''),[profile]); return {body,paths,images:[]}; }
 const lines=text.split('\n'); let markers=0; const images:string[]=[];
 while(lines.length&&imageMarker.test(lines.at(-1)!)) { lines.pop(); markers++; }
 for(let hint=imageHint.exec(lines.at(-1)??'');hint;hint=imageHint.exec(lines.at(-1)??'')) { images.unshift(hint[1]); lines.pop(); }
 if(!images.length||markers!==images.length||lines.length<2||lines.at(-1)!=='') return {body:text,paths:[],images:[]};
 lines.pop();
 const body=lines.join('\n');
 return {body:body===engineQuestion?'':body,paths:[],images};
}
const replyText=(message:SessionMessage|undefined,profile:string)=>messageParts(message,profile).body;
// Every part of a turn's words in order (#1477): what the Agent wrote beside its steps, then its reply, for "Copy full
// response". Read from the session with the turn, never kept; carried only when they say more than the reply's own
// `body`: several parts, or words beside a step before a reply that is a file alone.
const replyParts=(turn:SessionMessage[],body:string,profile:string)=>{
 const parts=turn.filter(agentWords).map(message=>replyText(message,profile)).filter(text=>text.trim());
 return parts.length>1||(parts.length===1&&parts[0]!==body)?{parts}:{};
};
// The model's reasoning the Engine kept with an Agent's message (#1487), as Hermes Desktop's chat reads it from the same
// rows (chat-messages/hydration.ts): the Engine's display copy when it made one, else the reasoning, else its provider's
// form, else the readable parts of its structured details (their summaries, texts and thinking, never a signature or
// opaque data). Empty when the Engine kept none.
const readableKinds:Record<string,string>={'reasoning.summary':'summary','reasoning.text':'text'};
function detailsText(details:unknown):string {
 let blocks=details;
 if(typeof blocks==='string') {
  const trimmed=blocks.trim();
  if(!trimmed.startsWith('[')&&!trimmed.startsWith('{')) return trimmed;
  try { blocks=JSON.parse(trimmed); } catch { return ''; }
 }
 const said:string[]=[];
 const walk=(node:unknown)=>{
  if(Array.isArray(node)) { node.forEach(walk); return; }
  if(!node||typeof node!=='object') return;
  const record=node as Record<string,unknown>;
  const field=typeof record.type==='string'?readableKinds[record.type]:undefined;
  const text=field?record[field]:record.thinking;
  if(typeof text==='string'&&text.trim()&&!said.includes(text.trim())) said.push(text.trim());
  for(const [key,value] of Object.entries(record)) if(!['signature','projection','data','type'].includes(key)&&value&&typeof value==='object') walk(value);
 };
 walk(blocks);
 return said.join('\n\n');
}
const reasoningOf=(message:SessionMessage)=>{
 if(message.role!=='assistant'||message.display_kind==='hidden') return '';
 const shown=message.display_reasoning;
 if(typeof shown==='string') return shown.trim();
 const text=[message.reasoning,message.reasoning_content].find(each=>typeof each==='string'&&each.trim());
 return typeof text==='string'?text.trim():detailsText(message.reasoning_details);
};
// A Turn's thinking: what it reasoned before each of its model calls, in order, and how long it thought when the socket
// holder still knows (`thoughtMsOf`, by the Engine's row of the person's message the Turn answered). None when it kept none.
const thoughtOf=(turn:SessionMessage[],thoughtMsOf:(row:number)=>number|null):{thought?:Thought}=>{
 const text=turn.map(reasoningOf).filter(Boolean).join('\n\n');
 if(!text) return {};
 const row=rowOf(turn[0]); const ms=row===null?null:thoughtMsOf(row);
 return {thought:{text,...(ms!==null?{ms}:{})}};
};
// The Run that submitted a person's message (#980): the Engine stamps each API Run's input row with its own id
// (`display_metadata.submission_id`, docs/engine-probes/conversation-read.md), which the page uses to hide a retry's own
// copy of the message it already shows. Null for a row the Engine did not stamp.
/** @param {SessionMessage} [message] */
const runOf=(message?:SessionMessage)=>{
 const meta=message?.display_metadata;
 const id=meta&&typeof meta==='object'&&'submission_id' in meta?(meta as {submission_id?:unknown}).submission_id:undefined;
 return typeof id==='string'&&id? id:null;
};
// The Engine's own row number of a person's message no Run stamped: a Turn on the Engine's socket (#1473) names the row it
// wrote (prompt.submit's user_row_id), which the page uses as it uses a Run's stamp. Null when the row has none.
const rowOf=(message?:SessionMessage)=>{
 const id=(message as {id?:unknown}|undefined)?.id;
 return typeof id==='number'&&Number.isSafeInteger(id)&&id>0?id:null;
};
// Whether an Agent's message is a reply a person reads: words, or a file it names.
const hasReply=(message:SessionMessage|undefined,profile:string)=>{ const {body,paths}=messageParts(message,profile); return !!body.trim()||paths.length>0; };
// A Conversation's file (#880) is told by the message it is in and its place there: `i<message>-<n>` a person's n-th
// image, `f<message>-<n>` the n-th file the Agent's reply names. The address names no path; each read finds the message
// again in the Engine's session and reads the file from there.
const fileKey=/^([if])(\d{1,15})-(\d{1,2})$/;
// A file an Agent named is read from its own work folder in the Company's work sandbox, or its own generated videos or
// images folder on the Engine (lib/reply-files.mjs ownReplyFile): one a tag names anywhere else is told as not
// attached, by its name, and never read. `work` marks a file of the work folder, the only one that waits on the work
// sandbox (#1338): it is the page's own, and never leaves it.
type NamedFile=MessageFile&{work?:true};
/** @param {SessionMessage} message @param {number} id @param {string} profile */
function namedFiles(message:SessionMessage,id:number,profile:string):{files:NamedFile[],missed:string[]} {
 const {paths,images}=messageParts(message,profile);
 const files:NamedFile[]=images.map((_,n)=>({id:n,name:'',image:true,key:`i${id}-${n}`}));
 const missed:string[]=[];
 paths.forEach((path,n)=>{ const name=fileTagName(path); const at=ownReplyFile(path,profile);
  if(!at) { missed.push(name); return; }
  files.push({id:n,name,...(pictureType(name)?{image:true as const}:{}),key:`f${id}-${n}`,...(at.root==='work'?{work:true as const}:{})});
 });
 return {files,missed};
}
// The page's messages as the transcript draws them (#875): the person's words as theirs, one reply for each turn — its
// last assistant message with words, the interim narration dropped — with the tool calls that turn made beside it (never
// matched by time), and the Engine's compaction summary as the Engine's. Tool results are read for their step's end and
// drawn under the reply. `prefix` is the page before, when the page starts in the middle of a turn.
// A question the Agent asked (#1328) is a turn of the thread of its own, where it was asked: its card, answered with the
// answer given, closed when it never was, or open where the session ends on it (lib/conversation-questions.ts). Its call
// is then no step of the reply. `newest`: the page is the session's newest.
// A turn its person stopped (#1330) is the Agent's turn all the same, drawn where the Engine's row that closed it is
// (lib/stopped-turn.ts): `stopped`, with its steps, the words the Agent had written by then and the files they name, and
// each question it asked that nobody answered, closed. The Engine's own line in that row is never the Agent's words.
// A stopped turn's questions nobody answered are drawn closed in that turn, so not as turns of their own too.
// Each reply and each stopped or cut turn carries its Turn's thinking (#1487), its time by `thoughtMsOf`.
/** @param {SessionMessage[]} page @param {SessionMessage[]} prefix @param {SessionMessage[]} suffix @param {string} agentName @param {string} profile @param {boolean} newest */
function pageMessages(page:SessionMessage[],prefix:SessionMessage[],suffix:SessionMessage[],agentName:string,profile:string,newest:boolean,thoughtMsOf:(row:number)=>number|null=()=>null):PageMessage[] {
 const all=[...prefix,...page,...suffix];
 const shown:PageMessage[]=[];
 // The turn a message belongs to, by its first message's own key, so a page read later names the same turn.
 const turnKey=(at:number)=>String(all[at]?.message_uid??all[at]?.id??idOf(all[at]));
 // The last message of each turn that has words is its reply: Hermes keeps the interim narration ("Let me check…")
 // beside the call it made, and the old record showed the Run's final output alone.
 const lastText=new Map<number,number>();
 // The row that closed a stopped turn, unless the turn replied after it.
 const stopRow=new Map<number,number>();
 // The last message of each turn after its person's, where a turn cut off before it replied is drawn (#1408). A turn
 // that reaches past the page and its suffix is drawn on the newer page that holds its end.
 const lastOf=new Map<number,number>();
 let turn=0;
 for(let index=0;index<all.length;index++) {
  if(startsTurn(all[index])) turn=index;
  // A person's row the page does not draw (the Engine's hidden row) is no place to draw the turn at.
  else if(all[index]?.role!=='user') lastOf.set(turn,index);
  if(isStopRow(all[index])) stopRow.set(turn,index);
  else if(all[index]?.role==='assistant'&&!toolTurn(all[index])&&hasReply(all[index],profile)) lastText.set(turn,index);
 }
 turn=0;
 for(let index=0;index<prefix.length;index++) if(startsTurn(all[index])) turn=index;
 for(let index=prefix.length;index<prefix.length+page.length;index++) {
  const message=all[index];
  if(startsTurn(message)) turn=index;
  const body=replyText(message,profile);
  if(message?.role==='user') {
   if(summary.test(body)) { shown.push({id:idOf(message),author:'engine',author_name:'',body:summaryText(textOf(message.content)),created_at:atOf(message),kind:'summary',turn:turnKey(turn)}); continue; }
   if(message.display_kind==='hidden'||kanbanNotice.test(body)) continue;
   const {files}=namedFiles(message,idOf(message),profile);
   if(body.trim()||files.length) { const run=runOf(message); const row=run?null:rowOf(message); shown.push({id:idOf(message),author:'person',author_name:'',body,created_at:atOf(message),turn:turnKey(turn),...(files.length?{files}:{}),...(run?{run}:{}),...(row!==null?{row}:{})}); }
   continue;
  }
  const stoppedLater=(stopRow.get(turn)??-1)>index;
  for(const asked of questionsAt(all,index,newest)) {
   if(stoppedLater&&asked.state!=='answered') continue;
   const {key,question,choices,multiple,...state}=asked;
   const id=Number.parseInt(createHash('sha1').update(`question:${key}`).digest('hex').slice(0,10),16);
   shown.push({id,author:'agent',author_name:agentName,body:'',created_at:atOf(message),turn:turnKey(turn),kind:'asked',
    cards:[{kind:'reply',card:{id,kind:'question',title:question,question,choices,multiple,...state}}]});
  }
  // A turn cut off before it replied (#1408): it ended with neither a reply nor a stop row, as one an Engine restart cut
  // leaves it, and it made steps. It is drawn at its last message as a stopped turn is, with its steps and the lines for
  // what they made, and the Conversation says the Agent was cut off. The newest one may still be the Run working now,
  // which the page does not draw as cut while it follows it (app/c/[slug]/conversations/[id]/conversation.tsx).
  // Only a turn a person's message or the Engine's summary started is one: the Engine's Kanban notice wakes no turn of the
  // person's to cut. The page is read back to a turn's start (lib/engine/sessions.mjs); one whose start was not read is
  // not known as a person's, and is not drawn as cut.
  const started=startsTurn(all[turn])&&!kanbanNotice.test(replyText(all[turn],profile));
  // Its end is known only where the next turn starts or the session ends: a turn that reaches the end of what was read on
  // an older page (its newer page not read, a hidden row its last) may still reply there, and is drawn on the newer page.
  const ended=newest||all.slice(index+1).some(startsTurn);
  const cut=lastOf.get(turn)===index&&!lastText.has(turn)&&!stopRow.has(turn)&&started&&ended;
  // A turn the Engine closed with its own "did not complete" row (a lost turn discarded, #1407, or one that failed after
  // its calls) is cut short too, never stopped: nobody stopped it.
  const closedCut=stopRow.get(turn)===index&&isCutRow(message);
  if(stopRow.get(turn)===index&&!((lastText.get(turn)??-1)>index)||cut) {
   const short=cut||closedCut;
   const {words,questions}=stoppedTurn(all.slice(turn,index+1));
   const steps=stepsBetween(all,turn,index);
   const {files,missed}=words?namedFiles(words,idOf(words),profile):{files:[],missed:[]};
   const cards=questions.map(asked=>({kind:'reply' as const,card:{id:Number.parseInt(createHash('sha1').update(`stopped-question:${turnKey(turn)}:${asked.key}`).digest('hex').slice(0,10),16),
    kind:'question' as const,title:asked.question,question:asked.question,choices:asked.choices,multiple:asked.multiple,state:'closed' as const}}));
   const list=(steps?.list??[]).filter(step=>step.tool!==questionTool);
   // A cut turn with no step of its own is no turn to draw: the person's message keeps "No reply" (#980). Its questions
   // are drawn where they were asked, as any turn's are.
   if(cut&&!list.length) continue;
   shown.push({id:idOf(message),author:'agent',author_name:agentName,body:words?replyText(words,profile):'',created_at:atOf(message),turn:turnKey(turn),...(short?{cut:true as const}:{stopped:true as const}),...(words?replyParts(all.slice(turn,index+1),replyText(words,profile),profile):{}),...thoughtOf(all.slice(turn,index+1),thoughtMsOf),
    steps:{list,seconds:steps?.seconds??null},...(files.length?{files}:{}),...(missed.length?{missed}:{}),...(!short&&cards.length?{cards}:{})});
   continue;
  }
  if(message?.role==='assistant'&&lastText.get(turn)===index&&hasReply(message,profile)&&!stoppedLater) {
   const steps=stepsBetween(all,turn,index);
   const {files,missed}=namedFiles(message,idOf(message),profile);
   shown.push({id:idOf(message),author:'agent',author_name:agentName,body,created_at:atOf(message),turn:turnKey(turn),...replyParts(all.slice(turn,index+1),body,profile),...thoughtOf(all.slice(turn,index+1),thoughtMsOf),steps:{list:(steps?.list??[]).filter(step=>step.tool!==questionTool),seconds:steps?.seconds??null},
    ...(files.length?{files}:{}),...(missed.length?{missed}:{})});
  }
 }
 return shown;
}
// The main Agent's opening of a new Company's first Conversation (#882, lib/lead-opening.mjs): gtmworks's own words, in
// its person's language as they read it, with their first name and the Company's, drawn as the Agent's first message.
// No copy of it is kept: an Engine session holds no message without a Run, and a Run would put a person's before it.
async function openingOf(db:Database,company:string,found:Found):Promise<ConversationMessage|null> {
 if(!found.lead_opening||!found.person_id) return null;
 const [{data:person},{data:place}]=await Promise.all([
  db.from('people').select('name,language').eq('id',found.person_id).maybeSingle<{name:string,language:string|null}>(),
  db.from('companies').select('name').eq('id',company).maybeSingle<{name:string}>(),
 ]);
 if(!person||!place) return null;
 const body=openingFor({owner:person.name,language:person.language,lead:found.agent_name,company:place.name});
 // Its id is made as a session message's is (idOf), from a key no session message has, so every read names it alike;
 // it is as old as the row, which is older than any message of the session.
 return {id:Number.parseInt(createHash('sha1').update(`lead-opening:${found.id}`).digest('hex').slice(0,10),16),author:'agent',author_name:found.agent_name,body,
  created_at:found.created_at??new Date(0).toISOString()};
}

// One page of a Conversation's messages from its Agent's Engine session (#875), read through the Engine handle on the
// profile the reader sees the Agent on. None when the Conversation has no session yet or its Company no Engine; notSeen
// when the Agent is hidden from the reader; agentMissing when the Engine no longer holds the Agent's profile (#1058),
// which is not made again. gtmworks keeps none of it. The Conversation the main Agent opened draws its
// opening above the session's first message, and alone before its Owner answers, when it has no session yet (#882).
/** @param {Database} db @param {string} company @param {Found} found @param {{offset:number,limit:number}} page */
export async function conversationMessagesPage(db:Database,company:string,found:Found,{offset,limit}:{offset:number,limit:number}):Promise<ConversationMessagesPage> {
 if(found.agent_id) {
  const target=await agentEngine(db,{company,agent:found.agent_id,presence:true});
  if(target.state==='profileMissing') return {state:'agentMissing'};
  // A new Conversation's first opening is drawn before its first Run: the main Agent's greeting is no session message.
  // A Conversation with no session draws no message rather than refusing, as it did before the Agent's profile was read.
  if(!found.hermes_session_id) {
   const opening=found.lead_opening?await openingOf(db,company,found):null;
   return opening?{state:'found',messages:[opening],nextOffset:0,hasMore:false}:{state:'none'};
  }
  if(target.state==='missing') return {state:'notSeen'};
  if(target.state==='noEngine'||target.state==='invalid') return {state:'none'};
  if(target.state!=='found') return {state:'unreachable'};
  // A Turn's session on the Engine's socket (#1473): a first send writes the id gtmworks chose on the row, then the Engine
  // makes a session of its own, which the row takes once it is open. In between the session this process holds is read,
  // and while the Engine still makes it the Conversation holds no message yet.
  const socket=heldSession(found.id);
  const session=socket&&'session' in socket?socket.session:found.hermes_session_id;
  const read=await target.engine.sessions.messages(session,{offset,limit});
  if(read.state==='missing'&&socket&&'opening' in socket) return {state:'none'};
  // The opened Conversation's first send gave it a session id before its Run started: a start the Engine refused leaves
  // a session it does not hold, and the opening is still all there is.
  if(read.state==='missing'&&found.lead_opening) {
   const opening=await openingOf(db,company,found);
   if(opening) return {state:'found',messages:[opening],nextOffset:0,hasMore:false};
  }
  if(read.state!=='found') return {state:read.state};
  // A Run this person never watched finish (the worker let it go) still holds the sign-in its Agent started: it is kept on
  // the page's own read, as the person comes back to the link, so the vendor's way back finds it (#1133). A sign-in already
  // kept is never opened again, and nothing here fails the page.
  // A turn longer than a page starts inside one (`startsTurn` false on its first message), which may hold the answer too.
  if(offset===0&&(read.messages.some(message=>message.tool_name===connectionsTool)||(read.messages.length>0&&!startsTurn(read.messages[0]))))
   await noteToolSignIns(db,{company,conversation:found.id,profile:target.engine.profile,session,person:found.person_id,on:target.engine}).catch(()=>[]);
  let messages=pageMessages(read.messages,read.prefix,read.suffix,found.agent_name,target.engine.profile,offset===0,row=>thoughtTime(found.id,row));
  // A file an Agent named is listed whether or not its work sandbox runs; while it is stopped a file of its work folder
  // says it cannot be read now. One the Engine generated (its images and videos roots) is read from the Engine itself,
  // sandbox or not (#1338). The sandbox is asked once, and only for a page that names a work folder's file.
  const waits=messages.some(message=>message.author==='agent'&&message.files?.some(file=>(file as NamedFile).work));
  const stopped=waits&&(await target.engine.files.sandbox().catch(()=>null))?.state!=='running';
  messages=messages.map(message=>message.files?{...message,files:message.files.map(({work,...file}:NamedFile)=>stopped&&work&&message.author==='agent'?{...file,state:'notNow' as const}:file)}:message);
  const made=messages.some(message=>message.steps?.list.some(step=>step.card||step.signIns));
  let named=messages as ConversationMessage[];
  if(made) {
   const [seen,engine]=await Promise.all([seenAgents(db,company),companyEngine(company,{reader:db})]);
   named=namedMessages(messages,seen??[],engine?.profiles??[]);
  }
  const hasMore=read.more&&read.messages.length>0;
  const opening=hasMore?null:await openingOf(db,company,found);
  return {state:'found',messages:opening?[opening,...named]:named,nextOffset:offset+read.messages.length,hasMore};
 }
 if(!found.hermes_session_id&&found.lead_opening) {
  const opening=await openingOf(db,company,found);
  return opening?{state:'found',messages:[opening],nextOffset:0,hasMore:false}:{state:'none'};
 }
 return {state:'none'};
}

// The Conversation's token use (#347), its session detail's, on a request of its own after the messages (ADR 0030): null
// when the Conversation has no session, the Engine does not know it, or the reader may not see its Agent.
/** @param {Database} db @param {string} company @param {Found} found */
export async function conversationUsage(db:Database,company:string,found:Found):Promise<SessionUsage|null> {
 if(!found.agent_id||!found.hermes_session_id) return null;
 const target=await agentEngine(db,{company,agent:found.agent_id});
 return target.state==='found'?target.engine.sessions.tokenUse(found.hermes_session_id):null;
}

// One file of a Conversation (#880), by its key, read from the Engine each time and kept nowhere: a person's image from
// the message in the session that carried it to the Agent, or a file the Agent's reply names from that Agent's own work
// folder in the Company's work sandbox, through the Engine's file routes. Only the Conversation's own person reads it
// (the row is read with their session and named as theirs). `notNow` is an Engine or a work sandbox that cannot be read
// now, never a file that is gone.
export async function readConversationFile(db:Database,{company,person,conversation,file}:{company:string,person:string,conversation:string,file:string}):Promise<{state:'found',name:string,type:string,body:Uint8Array<ArrayBuffer>}|{state:'missing'|'notNow'|'tooLarge'}> {
 const key=fileKey.exec(file);
 if(!key) return {state:'missing'};
 const id=Number(key[2]); const n=Number(key[3]);
 const {data:found,error}=await db.from('conversations').select('agent_id,hermes_session_id').eq('id',conversation).eq('company_id',company).eq('person_id',person).maybeSingle<{agent_id:string|null,hermes_session_id:string|null}>();
 if(error) return {state:'notNow'};
 if(!found?.agent_id||!found.hermes_session_id) return {state:'missing'};
 const target=await agentEngine(db,{company,agent:found.agent_id});
 if(target.state==='missing'||target.state==='noEngine'||target.state==='invalid') return {state:'missing'};
 if(target.state!=='found') return {state:'notNow'};
 const {sessions}=target.engine; const session=found.hermes_session_id;
 if(key[1]==='i') {
  const sent=await sessions.find(session,(each:SessionMessage)=>each.role==='user'&&idOf(each)===id&&n<messageParts(each,target.engine.profile).images.length);
  if(sent.state!=='found') return {state:sent.state==='missing'?'missing':'notNow'};
  const read=await target.engine.files.personImage(messageParts(sent.message,target.engine.profile).images[n]);
  if(read.state==='found') return {state:'found',name:`image-${n+1}.${read.type.slice('image/'.length).replace('jpeg','jpg')}`,type:read.type,body:new Uint8Array(read.body)};
  return {state:read.state==='missing'||read.state==='tooLarge'?read.state:'notNow'};
 }
 const reply=await sessions.find(session,(each:SessionMessage)=>each.role==='assistant'&&idOf(each)===id);
 if(reply.state!=='found') return {state:reply.state==='missing'?'missing':'notNow'};
 const path=messageParts(reply.message,target.engine.profile).paths[n];
 return path?readReplyFile(target.engine,path):{state:'missing'};
}

// One part of an Agent's reply read aloud (#1482), spoken by the Engine's own speech route with the Agent's own voice
// (lib/engine/speech.mjs speakText; the profile's tts.* settings, as Listen plays them, #162). The page names the
// Conversation, the reply and the part; the words are read from the Engine's session each time, never taken from the
// browser, so a person can only hear what their own Agent said to them. Only the Conversation's own person asks: the
// row is read with their session and named as theirs. gtmworks supplies no key and keeps no sound: the answer is the
// Engine's data URL, passed on once. `parts` is how many parts the reply has (lib/reply-speech.mjs), so the page asks
// for the next while one plays. `unavailable` is a profile with no voice engine it can use; `notNow` an Engine that
// cannot be reached now; `missing` a Conversation, a reply or a part that is not there.
export type SpokenPart={state:'spoken',dataUrl:string,mimeType:string|null,part:number,parts:number}|{state:'missing'|'unavailable'|'notNow'|'failed'};
// The thread's own page of messages (the page asks for 50), read the same way here.
const replyPage=50;
export async function speakConversationReply(db:Database,{company,person,conversation,reply,part}:{company:string,person:string,conversation:string,reply:number,part:number}):Promise<SpokenPart> {
 if(!Number.isSafeInteger(reply)||reply<0||!Number.isSafeInteger(part)||part<0) return {state:'missing'};
 const {data:found,error}=await db.from('conversations').select('agent_id,agent_name,hermes_session_id').eq('id',conversation).eq('company_id',company).eq('person_id',person).maybeSingle<{agent_id:string|null,agent_name:string,hermes_session_id:string|null}>();
 if(error) return {state:'notNow'};
 if(!found?.agent_id||!found.hermes_session_id) return {state:'missing'};
 const target=await agentEngine(db,{company,agent:found.agent_id});
 if(target.state==='missing'||target.state==='invalid'||target.state==='profileMissing') return {state:'missing'};
 if(target.state==='noEngine') return {state:'unavailable'};
 if(target.state!=='found') return {state:'notNow'};
 // The reply is found as the thread draws it, page by page from the newest back, each page with its turns' context: so
 // only a reply the thread offers Read aloud under is spoken (never an Agent's interim words in a turn, nor a stopped or
 // cut one), as far back as the thread reaches, and a recent reply costs one page.
 let shown:PageMessage|undefined;
 for(let offset=0;!shown;offset+=replyPage) {
  const read=await target.engine.sessions.messages(found.hermes_session_id,{offset,limit:replyPage});
  if(read.state!=='found') return {state:read.state==='missing'?'missing':'notNow'};
  shown=pageMessages(read.messages,read.prefix,read.suffix,found.agent_name,target.engine.profile,offset===0).find(message=>message.id===reply);
  if(!shown&&!read.more) return {state:'missing'};
 }
 if(!readAloudable(shown)) return {state:'missing'};
 const parts=speechParts(shown.body);
 if(part>=parts.length) return {state:'missing'};
 const spoken=await target.engine.speech.speak({text:parts[part]});
 if(spoken.state==='spoken') return {state:'spoken',dataUrl:spoken.dataUrl,mimeType:spoken.mimeType,part,parts:parts.length};
 if(spoken.state==='unavailable') return {state:'unavailable'};
 return {state:spoken.state==='unreachable'?'notNow':'failed'};
}

// One file of a Conversation as its Files tab lists it (#1331): its key under its message (the thread's own, so it opens
// by the same route), its name, whose message carried it, whether it is a picture, its size where the Engine lists one,
// and the time of its message. `notNow` is a file that cannot be read now (the work sandbox stopped, as the thread says),
// `gone` one its Agent's folder no longer holds.
// shortcut: a person's image has no size: the session's page holds only the line naming it, and its bytes are read only
// when it is opened. Upgrade if the Engine ever lists an image's size beside the line.
export type ConversationFile={key:string,name:string,author:'person'|'agent',image:boolean,size:number|null,at:string,state:'found'|'notNow'|'gone'};

// Every file attached to a message of one Conversation (#1331), newest first: the thread's own files, the person's images
// and the files the Agent's replies named (pageMessages over the whole session), read from the Engine's session each time
// and kept nowhere (#880, ADR 0033). Only the Conversation's own person reads them, as only they open its files: the row
// is read with their session and named as theirs, so another Member's Conversation with the same Agent is missing. An
// Agent's file is looked for in the folder it lies in, one listing a folder, for its size, and is `gone` when the folder
// no longer holds it.
export async function conversationFiles(db:Database,{company,person,conversation}:{company:string,person:string,conversation:string}):Promise<{state:'found',files:ConversationFile[]}|{state:'missing'|'notNow'}> {
 const {data:found,error}=await db.from('conversations').select('agent_id,agent_name,hermes_session_id').eq('id',conversation).eq('company_id',company).eq('person_id',person).maybeSingle<{agent_id:string|null,agent_name:string,hermes_session_id:string|null}>();
 if(error) return {state:'notNow'};
 if(!found) return {state:'missing'};
 if(!found.agent_id||!found.hermes_session_id) return {state:'found',files:[]};
 const target=await agentEngine(db,{company,agent:found.agent_id});
 if(target.state==='missing') return {state:'missing'};
 // An Engine the Company cannot reach now is no Conversation without files; an Agent whose profile is gone holds none.
 if(target.state==='invalid'||target.state==='profileMissing') return {state:'found',files:[]};
 if(target.state!=='found') return {state:'notNow'};
 const {engine}=target;
 const read=await engine.sessions.all(found.hermes_session_id);
 if(read.state==='missing') return {state:'found',files:[]};
 if(read.state!=='found') return {state:'notNow'};
 // A message read twice (a page moved under a Run that wrote meanwhile) is taken once, so its files are listed once.
 const raw=new Map<number,SessionMessage>(read.messages.map((message:SessionMessage)=>[idOf(message),message]));
 const taken=new Set<number>();
 const once=read.messages.filter((message:SessionMessage)=>{ const id=idOf(message); if(taken.has(id)) return false; taken.add(id); return true; });
 const shown=pageMessages(once,[],[],found.agent_name,engine.profile,true).filter(message=>message.files?.length);
 // Each folder an Agent's file lies in is listed once; one that cannot be listed now leaves its files `notNow`.
 const places=new Map<string,{root:import('./engine/files.mjs').LibraryRoot,folder:string}>();
 const placeOf=new Map<string,{place:string,name:string}>();
 for(const message of shown) if(message.author==='agent') for(const file of message.files??[]) {
  const path=messageParts(raw.get(message.id),engine.profile).paths[file.id]; const at=path?ownReplyFile(path,engine.profile):null;
  if(!at||!file.key) continue;
  const place=`${at.root}:${at.folder}`; places.set(place,{root:at.root,folder:at.folder}); placeOf.set(file.key,{place,name:at.name});
 }
 const [listed,sandbox]=await Promise.all([
  Promise.all([...places].map(async([place,{root,folder}])=>[place,await engine.files.list(folder,root).catch(()=>({state:'unreachable',entries:null}))] as const)),
  // A file of the Agent's work folder is read from the work sandbox, and cannot be while it is stopped; one the Engine
  // generated (its images and videos roots) is read from the Engine itself, sandbox or not.
  [...places.values()].some(place=>place.root==='work')?engine.files.sandbox().catch(()=>null):Promise.resolve(null),
 ]);
 const folders=new Map(listed);
 const running=sandbox?.state==='running';
 // A person's images are numbered through the whole Conversation, oldest first, so no two rows share a name.
 let images=0;
 const files=shown.flatMap(message=>(message.files??[]).flatMap((file):ConversationFile[]=>{
  if(!file.key) return [];
  if(message.author==='person') return [{key:file.key,name:`image-${++images}`,author:'person',image:true,size:null,at:message.created_at,state:'found'}];
  const at=placeOf.get(file.key); const list=at?folders.get(at.place):undefined;
  const entry=list?.state==='found'?(list.entries as {name:string,isFolder:boolean,size:number|null}[]).find(each=>!each.isFolder&&each.name===at?.name):undefined;
  const gone=list?.state==='missing'||list?.state==='found'&&!entry;
  return [{key:file.key,name:file.name,author:'agent',image:!!file.image,size:entry?.size??null,at:message.created_at,state:gone?'gone':entry&&(running||!at?.place.startsWith('work:'))?'found':'notNow'}];
 }));
 // Newest first; a message's own files keep their order.
 return {state:'found',files:files.map((file,index)=>({file,index})).sort((a,b)=>Date.parse(b.file.at)-Date.parse(a.file.at)||a.index-b.index).map(({file})=>file)};
}
