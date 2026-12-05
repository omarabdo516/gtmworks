'use client';
import { Suspense, createContext, memo, use, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type Ref } from 'react';
import { useI18n } from '@/lib/i18n-client';
import { AgentFace } from '@/components/agent-face';
import { useAgentState, useSidebarChats } from '@/app/sidebar-live';
import { Greeting } from '@/components/face-moments';
import { AgentDetails, HeadPill, useDetailsPanel, type DetailsAgent, type DetailsPanel } from '@/app/agent-details';
import type { AgentDetailsView } from '@/app/agent-details-server';
import type { DetailsTab } from '@/lib/agent-details.mjs';
import { LeadWelcome } from '@/app/lead-welcome';
import { PrivateLine } from '@/app/private-line';
import { conversationTitle } from '@/lib/conversation-title.mjs';
import type { ConversationRecord } from '@/lib/conversation-frame';
import { sentHere, takeSent, type Send } from '@/lib/sending';
import { useReplyWait } from '@/lib/waits';
import { useSentIntoNewChat } from '@/lib/arrivals';
import type { LiveRun } from '@/app/run-activity';
import type { LiveMade } from '@/lib/made-agents.mjs';
import type { LiveDelta, LiveHeld, LiveLine, LiveThought } from '@/lib/live-steps.mjs';
import type { LiveAsking, LiveAskingLine, LiveSettled } from '@/lib/conversation-live.mjs';
import type { RunEnd } from '@/lib/run-outcome.mjs';
import { ReplyCard } from '@/app/reply-card';
import { isAsked, unanswered, type ReplyCard as Card, type Thought } from '@/lib/conversations';
import { postMessage, postMessageAnswer, postMessageWithFilesAnswer, type MessageBoxHandle } from '@/app/conversation-composer';
import { ChatPlaceholder, ConversationComposer, ConversationTurns, useConversationRecord, useConversationText, type Steer, type ThreadConversation } from '@/app/conversation-thread';
import { ReadAloudBar, ReadAloudNotSetUp, ReadAloudPlace } from '@/app/read-aloud';
import { FirstRunToast } from '@/app/first-run-toast';
import { TranscriptMoves } from '@/app/conversation-moves';
import { ShellIcon } from '@/components/shell-icon';
import { MoreMenu } from '@/app/more-menu';
import { useConversationArchive } from '@/app/conversation-archive';
import { useConversationRename } from '@/app/conversation-rename';
import { useConversationDelete } from '@/app/conversation-delete';
import { toast } from '@/app/toast';
import { useRouter } from 'next/navigation';

// The record as the loaded transcript keeps it current, and how it asks for the reply after a send.
type Live={record:ConversationRecord,asked:()=>void,sending:Send,engine?:true,steer?:Steer};
// The record, and the sends made before it arrived, reach the title, the corner and the composer through this store,
// not through this frame's state or its context value: the transcript arrives while the page still streams in, and a
// render of this frame then would make React draw the transcript again in the browser, leaving the streamed copy hidden
// in the page (#172, #253, #297).
type LiveStore={get:()=>Live|undefined,set:(live:Live)=>void,early:()=>number,earlier:()=>void,subscribe:(listener:()=>void)=>()=>void};
function newLive():LiveStore {
 let live:Live|undefined; let early=0; const listeners=new Set<()=>void>();
 const changed=(next:()=>void)=>{ next(); listeners.forEach(listener=>listener()); };
 return {get:()=>live,set:value=>changed(()=>{live=value;}),early:()=>early,earlier:()=>changed(()=>{early+=1;}),
  subscribe:listener=>{ listeners.add(listener); return ()=>{listeners.delete(listener);}; }};
}

// Drawn as the reference's chat (design-reference: renderChat): a floating title pill, the Conversation's messages and
// composer (app/conversation-thread.tsx), its usage, and the Agent's details beside it while the Agent is still
// attached. In a team, a line at the top says the chat is between this person and the Agent only (#25).
// The record arrives after the page (#172): until then the transcript shows the reference's placeholder, under the title
// the sidebar gives the chat. The title and the composer stay outside the part that loads, so the same box takes a
// message from the start, keeping what was typed, its caret and its focus; a message sent before the record arrives
// has its reply asked for once it is there. `children` is the transcript (ConversationLoaded), drawn by the server once
// the record is read. `archived` (#674): the Conversation is archived; its head's menu restores it, and a line
// over the composer says so, and that writing in it brings it back. `unnamed`: the page's read of the Engine held
// nothing of the session yet, so `title` is its Agent's name (#1228).
export default function ConversationView({slug,agent,details,tab,company,conversation,title,titled=false,unnamed=false,writer,person='',first,invites,archived=false,children}:{slug:string,agent:DetailsAgent|null,details:Promise<AgentDetailsView>|null,tab?:DetailsTab,company:string,conversation:ThreadConversation,title:string,titled?:boolean,unnamed?:boolean,writer:boolean,person?:string,first?:'alone'|'team',invites?:number,archived?:boolean,children:ReactNode}) {
 const panel=useDetailsPanel();
 const [isArchived,setArchived]=useState(archived);
 // This chat's own archive and restore show at once; the server's answer, read again after one from elsewhere (the
 // sidebar's menu), wins whenever it changes.
 const [served,setServed]=useState(archived);
 if(served!==archived) { setServed(archived); setArchived(archived); }
 const composer=useRef<MessageBoxHandle>(null); const [live]=useState(newLive);
 // The same object for the page's life: a new context value reaching a transcript that still streams in would make React
 // draw it again in the browser and leave the streamed copy hidden in the page (#172, #253).
 const view=useMemo(()=>({slug,agent,company,conversation,writer,suggest:(text:string)=>composer.current?.insert(text),live}),[slug,agent,company,conversation,writer,live]);
 const fill=useCallback((text:string)=>composer.current?.fill(text),[]);
 // Read aloud (#1482) works in the person's own Conversation with an Agent, for a person who may write here; the same object for the
 // page's life, as `view` is.
 const agentId=conversation.agent_id; const agentName=conversation.agent_name;
 const reading=useMemo(()=>writer&&agentId&&person?{company,conversation:conversation.id,person,slug,agent:{id:agentId,name:agentName}}:null,[writer,agentId,agentName,company,conversation.id,person,slug]);
 return <ReadAloudPlace where={reading}><ChatView value={view}>{first&&<FirstRunToast mode={first} agent={conversation.agent_name} invites={invites}/>}<div className="convo"><div className="chat">
  <ChatHead panel={panel} agent={agent} conversation={conversation} title={title} titled={titled} unnamed={unnamed}/>
  <ChatMore slug={slug} company={company} conversation={conversation} title={title} unnamed={unnamed} archived={isArchived} changed={setArchived}/>
  <Transcript>{children}</Transcript>
  <ChatComposer company={company} conversation={conversation} writer={writer} box={composer} archived={isArchived} restored={()=>setArchived(false)}/>
 </div>{agent&&details&&<AgentDetails panel={panel} agent={agent} details={details} tab={tab} slug={slug} suggest={writer?fill:undefined}/>}</div></ChatView></ReadAloudPlace>;
}

// The title a chat drawn by its Agent's name shows once the sidebar's poll reads its session (#1228): a Conversation just
// started is opened before the Engine's list holds it (lib/conversation-list.ts waits only so long for it), and the page
// is not drawn again, so its head and its menu take the sidebar's title of it, as its row shows. A title the page read
// is the session's own and stays.
function useShownTitle(conversation:string,title:string,unnamed:boolean) {
 const chats=useSidebarChats();
 return (unnamed&&chats?.find(chat=>chat.id===conversation)?.title)||title;
}

// The chat's floating title, as the loaded transcript keeps it (#297): it subscribes to the frame's store, so the record
// arriving redraws it and never the page around the transcript. The reference's corner pill named the chat's Card on the
// old board, which is switched off (#846); a Card an Agent makes from a chat is its own row in the transcript (#844).
// `titled`: the title is the session's own (#881, renamed or titled by the Engine), which the record's first words never replace.
function ChatHead({panel,agent,conversation,title:drawn,titled,unnamed}:{panel:DetailsPanel,agent:DetailsAgent|null,conversation:ThreadConversation,title:string,titled:boolean,unnamed:boolean}) {
 const {live:store}=useView(); const title=useShownTitle(conversation.id,drawn,unnamed);
 const live=useSyncExternalStore(store.subscribe,store.get,()=>undefined);
 const record=live?.record;
 // The head's face shows the Agent's state as the sidebar's tile does (app/sidebar-live), with what this chat knows.
 const state=useAgentState(conversation.agent_id??'');
 // The Engine's messages are a page of the end, not the Conversation's first words: its title stays the database's.
 const named=record&&!live?.engine&&!titled;
 return <><Greeting agent={conversation.agent_id}/><HeadPill panel={panel} agent={agent?.name} face={<span aria-hidden="true" data-greet><AgentFace agent={conversation.face} name={conversation.agent_name} size={32} state={state} live/></span>} title={named?conversationTitle({body:record.messages[0]?.body,file:record.messages[0]?.files?.[0]?.name,agent:conversation.agent_name}):title} titleDir="auto"/></>;
}

// The chat head's own menu (#674; design-reference-card: #chat-more, popHTML 'chat'): rename the Conversation (#881),
// archive it, or restore it while it is archived, export it and delete it (#1261). Its person tidies their own, whatever
// their Role. A deleted Conversation leaves for All conversations.
function ChatMore({slug,company,conversation,title,unnamed,archived,changed}:{slug:string,company:string,conversation:ThreadConversation,title:string,unnamed:boolean,archived:boolean,changed:(archived:boolean)=>void}) {
 const {t}=useI18n(); const router=useRouter();
 const chat={id:conversation.id,title:useShownTitle(conversation.id,title,unnamed)};
 const {archive,restore,confirm}=useConversationArchive(company,(_ids,nowArchived)=>changed(nowArchived));
 const {rename,dialog}=useConversationRename(company);
 const chatActs=useConversationDelete(company,slug,()=>router.replace(`/c/${slug}/conversations`));
 return <div className="chat__start"><MoreMenu label={t('conversationMore')} items={[{key:'rename',icon:'pencil',label:t('conversationRename'),run:()=>rename(chat)},archived
  ?{key:'restore',icon:'restore',label:t('conversationRestore'),run:()=>void restore([chat])}
  :{key:'archive',icon:'archive',label:t('conversationArchive'),run:()=>void archive([chat])},
  {key:'export',icon:'download',label:t('conversationExport'),run:()=>void chatActs.exportChat(chat)},
  {key:'delete',icon:'trash',label:t('conversationDelete'),run:()=>chatActs.ask(chat)}]}/>{confirm}{dialog}{chatActs.confirm}</div>;
}

// The composer, told the record when it is there and given the send made before it as the transcript asks for its reply
// once loaded (#297). Over it, while the Conversation is archived, the line that says so (design-reference-card:
// renderChat's arc-line); a message sent then has brought it back (restore_written_conversation), which a toast says.
function ChatComposer({company,conversation,writer,box,archived,restored}:{company:string,conversation:ThreadConversation,writer:boolean,box:Ref<MessageBoxHandle>,archived:boolean,restored:()=>void}) {
 const {live:store}=useView(); const {t}=useI18n(); const router=useRouter();
 const live=useSyncExternalStore(store.subscribe,store.get,()=>undefined);
 const sent=()=>{ if(!archived) return; restored(); router.refresh(); toast(t('conversationBack'),{icon:'restore'}); };
 // While a reply is read aloud, the bar above the box keeps it in reach; with no voice engine, the quiet line under the
 // box says who sets one up (#1482).
 return <div className="composer-area">{archived&&<p className="arc-line"><ShellIcon name="archive"/><span>{t(writer?'conversationArchivedLine':'conversationArchivedLineRead')}</span></p>}
  <ReadAloudBar/>
  <ConversationComposer company={company} conversation={conversation} record={live?.record??null} writer={writer} asked={live?.asked??store.earlier} sending={live?.sending} box={box} usage sent={sent} steer={live?.steer}/>
  <ReadAloudNotSetUp/></div>;
}

// The transcript's boundary renders only when the transcript itself changes. This frame renders again while it
// hydrates on a phone, where the details panel's media query answers differently; reaching the boundary while its
// content still streams in, that render would make React draw the transcript in the browser beside its hidden streamed
// copy (#172), as a new context value would.
const loadingTranscript=<ChatPlaceholder/>;
const Transcript=memo(function Transcript({children}:{children:ReactNode}) {
 return <Suspense fallback={loadingTranscript}>{children}</Suspense>;
});

type View={slug:string,agent:DetailsAgent|null,company:string,conversation:ThreadConversation,writer:boolean,suggest:(text:string)=>void,live:LiveStore};
// The chat around the transcript: what the transcript tells the title and the composer.
const ChatView=createContext<View|null>(null);
const useView=()=>use(ChatView)!;

// The transcript once its record is read, in place of the placeholder.
// A first read of the messages that failed (#768), with no earlier read kept in this browser: one line with "Try again",
// which reads the session again, in place of an empty Conversation.
function ConversationNotRead({again}:{again:()=>void}) {
 const {t}=useI18n(); const {c}=useConversationText();
 return <p className="note convo-status" role="alert" data-outcome="unread">{t('conversationUnread')} <button type="button" className="link-btn" onClick={again}>{c('conversationTryAgain')}</button></p>;
}

// A Conversation whose messages are the Engine's (#875): the page draws its frame, Agent and composer from the database
// and this reads the last 50 messages from the Agent's session on a request of its own (ADR 0030). Scroll to the top
// reads the 50 before. The last good read stays in this browser while a new read runs, and a read that fails after one
// says it could not refresh. A Conversation with no Engine session yet holds no message; a first read that fails says it
// could not be read, with Try again.
type EnginePage={messages:ConversationRecord['messages'],nextOffset:number,hasMore:boolean};
type Refreshed='read'|'again'|'stop';
type EngineRead=(EnginePage&{state:'found'})|{state:'none'|'notSeen'|'missing'|'agentMissing'|'refused'|'unreachable'|'unread'};
const engineReads=new Map<string,EnginePage>();
const noChange=()=>()=>{};
const engineKey=(company:string,conversation:string)=>`gw-conversation:${company}:${conversation}`;
function rememberedPage(storage:string):EnginePage|null {
 const held=engineReads.get(storage);
 if(held) return held;
 try {
  const raw=sessionStorage.getItem(storage); if(!raw) return null;
  const page=JSON.parse(raw) as EnginePage;
  return Array.isArray(page?.messages)&&Number.isSafeInteger(page.nextOffset)?page:null;
 } catch { return null; }
}
// The same question asked by the server's placeholder as the browser parses it (#1072): is there a read this page draws
// at once? Then the placeholder is marked held and stays out of sight until it does.
const heldAsk=(storage:string)=>`(function(s){try{var p=JSON.parse(sessionStorage.getItem(${JSON.stringify(storage).replaceAll('<','\\u003c')})||'null');`
 +`if(p&&Array.isArray(p.messages)&&Number.isSafeInteger(p.nextOffset))s.parentElement.setAttribute('data-held','')}catch(e){}})(document.currentScript)`;
function rememberPage(storage:string,page:EnginePage) {
 // The last reads of the conversations this tab opened, ten of them: enough to go back to one, never a growing copy.
 if(engineReads.size>=10) { const oldest=engineReads.keys().next().value; if(oldest) { engineReads.delete(oldest); try { sessionStorage.removeItem(oldest); } catch { /* Nothing kept. */ } } }
 engineReads.set(storage,page);
 try { sessionStorage.setItem(storage,JSON.stringify(page)); } catch { /* The last read stays in memory. */ }
}
// The messages' own read, kept beside the frame: `page` is what is drawn, `mode` whether it was read (`unread`: a first
// read failed), `failed` a read that failed after a good one, and `more` the 50 before the oldest drawn.
function useEnginePage(company:string,conversation:string) {
 const storage=engineKey(company,conversation);
 // A chat this page just started with its first message (#1072) holds nothing but that message, which the page draws as
 // it sends: its transcript starts as read and empty, never as the placeholder, and its first read lands in it. A
 // message with images is handed too, its words and their names drawn until the Engine's own row is read (#1101).
 const sentInto=useSentIntoNewChat(conversation);
 // A chat reached inside the page (not the server's HTML being hydrated) draws the read this browser kept in its first
 // frame, rather than after it: the placeholder never stands while the answer is already here.
 const inPage=useSyncExternalStore(noChange,()=>true,()=>false);
 const [first]=useState<EnginePage|null>(()=>sentInto&&sentHere(conversation)?{messages:[],nextOffset:0,hasMore:false}:inPage?rememberedPage(storage):null);
 const [page,setPage]=useState<EnginePage|null>(first);
 const [mode,setMode]=useState<'reading'|'engine'|'unread'|'missing'>(first?'engine':'reading');
 const [failed,setFailed]=useState(false);
 const [older,setOlder]=useState(false);
 const [moreFailed,setMoreFailed]=useState(false);
 const [usage,setUsage]=useState<ConversationRecord['usage']>(null);
 const pageRef=useRef<EnginePage|null>(page); const modeRef=useRef(mode); const olderRef=useRef(false); const lastAsk=useRef(0);
 useEffect(()=>{ pageRef.current=page; },[page]);
 useEffect(()=>{ modeRef.current=mode; },[mode]);
 const read=async(offset:number):Promise<EngineRead>=>{
  try {
   const response=await fetch(`/api/conversations?company=${encodeURIComponent(company)}&conversation=${encodeURIComponent(conversation)}&intent=read&offset=${offset}&limit=50`,{cache:'no-store'});
   if(!response.ok) { await response.arrayBuffer().catch(()=>{}); return {state:response.status===404?'notSeen':response.status===401||response.status===403?'refused':'unread'}; }
   return await response.json() as EngineRead;
  } catch { return {state:'unread'}; }
 };
 // The token use is the session detail's, on a request of its own, so a slow detail never holds the messages (ADR 0030).
 const readUsage=async()=>{
  try {
   const response=await fetch(`/api/conversations?company=${encodeURIComponent(company)}&conversation=${encodeURIComponent(conversation)}&intent=usage`,{cache:'no-store'});
   if(!response.ok) { await response.arrayBuffer().catch(()=>{}); return; }
   const body=await response.json() as {usage?:ConversationRecord['usage']};
   if(body.usage) setUsage(body.usage);
  } catch { /* The last usage read stays. */ }
 };
 // Answers how the Engine's read went: `read`, so a Run's end lets go of its live words only once the session holds them;
 // `again` for a read that may answer later (the Engine slow or not reached); `stop` for one that never will (signed out,
 // no longer allowed, the Conversation or its session gone).
 const refresh=async():Promise<Refreshed>=>{
  const held=rememberedPage(storage);
  if(held&&!pageRef.current) { pageRef.current=held; setPage(held); setMode('engine'); }
  void readUsage();
  const readNow=await read(0);
  // The Engine no longer holds the Agent's profile (#1058): it is not made again, and the page says it is missing. No
  // later read can answer, so the read ends.
  if(readNow.state==='agentMissing') { setMode('missing'); return 'stop'; }
  // A Conversation whose session the Engine has not made yet (no Run started on it) holds no message.
  if(readNow.state==='none') {
   if(!pageRef.current) { const empty={messages:[],nextOffset:0,hasMore:false}; pageRef.current=empty; setPage(empty); }
   setMode('engine'); setFailed(false); return 'read';
  }
  if(readNow.state==='found') {
   // A page of only tool calls draws nothing, and a page with messages after it is not the end: an empty page is the
   // first page all the same, so the read goes on to the page before it (#875).
   if(readNow.messages.length||readNow.hasMore) {
    // A refresh keeps the pages the person scrolled back through: the newest page is merged into what is drawn, its
    // duplicates by id dropped, and the older cursor and its history kept (#875).
    const current=pageRef.current;
    const fresh=new Set(readNow.messages.map(message=>message.id));
    // A reply that is in the fresh page supersedes the interim reply the same turn drew before (its words are not a
    // second answer); the turn's own person message stays.
    const freshTurns=new Set(readNow.messages.flatMap(message=>message.turn?[message.turn]:[]));
    // More than a page can arrive while the tab is away: with nothing in common the newest page replaces what was drawn,
    // so the history stays contiguous instead of leaving a gap behind. A page that draws nothing keeps what is there.
    const overlaps=!!current&&(!readNow.messages.length||current.messages.some(message=>fresh.has(message.id)));
    // A question the Agent asked in that turn (#1328) is no reply: it is kept by its own id.
    const kept=overlaps?current!.messages.filter(message=>!fresh.has(message.id)&&(isAsked(message)||!(message.author==='agent'&&message.turn&&freshTurns.has(message.turn)))):[];
    const older=overlaps&&current!.nextOffset>readNow.nextOffset;
    const next=overlaps?{messages:[...kept,...readNow.messages],nextOffset:Math.max(readNow.nextOffset,current!.nextOffset),hasMore:older?current!.hasMore:readNow.hasMore}:{messages:readNow.messages,nextOffset:readNow.nextOffset,hasMore:readNow.hasMore};
    pageRef.current=next; setPage(next); setMode('engine'); setFailed(false); setMoreFailed(false);
    if(readNow.messages.length) rememberPage(storage,{messages:readNow.messages,nextOffset:readNow.nextOffset,hasMore:readNow.hasMore});
   } else if(modeRef.current==='engine'&&pageRef.current) setFailed(false);
   else { const empty={messages:[],nextOffset:0,hasMore:false}; pageRef.current=empty; setPage(empty); setMode('engine'); }
   return 'read';
  }
  if(pageRef.current||modeRef.current==='engine') setFailed(true);
  else setMode('unread');
  return readNow.state==='unread'||readNow.state==='unreachable'?'again':'stop';
 };
 const refreshRef=useRef<()=>Promise<Refreshed>>(async()=>'again');
 useEffect(()=>{ refreshRef.current=refresh; });
 // The last good read this browser kept shows at once, then a read asks the Engine again (and a tab that comes back
 // asks once more).
 useEffect(()=>{
  lastAsk.current=Date.now();
  void refreshRef.current();
  // A tab that comes back asks once, whichever of the two events arrives first (they fire together).
  const shown=()=>{
   if(document.visibilityState!=='visible') return;
   const now=Date.now(); if(now-lastAsk.current<1000) return;
   lastAsk.current=now; void refreshRef.current();
  };
  window.addEventListener('focus',shown);
  document.addEventListener('visibilitychange',shown);
  return ()=>{ window.removeEventListener('focus',shown); document.removeEventListener('visibilitychange',shown); };
 },[company,conversation]);
 const more=async()=>{
  let current=pageRef.current;
  if(!current?.hasMore||olderRef.current) return false;
  olderRef.current=true; setOlder(true);
  try {
   // A page can hold only tool calls, tool results or hidden messages: read on until a page has something to draw, or
   // the history ends, so the messages before it are never lost. Twenty pages at a time; a later scroll goes on.
   for(let step=0;step<20;step++) {
    const readNow=await read(current.nextOffset);
    if(readNow.state!=='found'||!pageRef.current) { setMoreFailed(true); return false; }
    setMoreFailed(false);
    const seen=new Set(pageRef.current.messages.map(message=>message.id));
    // New messages can shift the newest-relative offset while the tab is open: only messages older than the oldest
    // drawn, and of a turn not already drawn, are prepended; a newer one waits for the refresh that shows it.
    const oldest=pageRef.current.messages[0]?.created_at;
    const turns=new Set(pageRef.current.messages.flatMap(message=>message.turn?[message.turn]:[]));
    // A question the Agent asked (#1328) is no reply of a turn already drawn: it is carried by its own id.
    const carried=readNow.messages.filter(message=>!seen.has(message.id)&&(!oldest||message.created_at<=oldest)&&(isAsked(message)||!(message.author==='agent'&&message.turn&&turns.has(message.turn))));
    if(carried.length) {
     current={messages:[...carried,...pageRef.current.messages],nextOffset:readNow.nextOffset,hasMore:readNow.hasMore};
     pageRef.current=current; setPage(current); return true;
    }
    current={...pageRef.current,nextOffset:readNow.nextOffset,hasMore:readNow.hasMore};
    pageRef.current=current; setPage(current);
    if(!readNow.hasMore) return false;
   }
   return false;
  } finally { olderRef.current=false; setOlder(false); }
 };
 return {page,mode,failed,older,moreFailed,more,usage,refresh:()=>refreshRef.current(),hasMore:page?.hasMore??false};
}

// The open Run of a Conversation whose messages are the Engine's, as it happens (#876): read from gtmworks's own live
// route (app/api/conversation-live), never from the Engine. Its view is the Run's steps so far and the call it makes
// now, its reply the words written so far. `follow` starts reading it, at once on a page that opened while a Run works
// and after each send; once the Run's end is seen, `ended` reads the session again, which then holds the reply and its
// steps, and only once that read came back are the live view and the sent message let go, so nothing is drawn twice or
// goes missing. A read that is cut short, or a session read that fails, is asked again, more slowly each time.
// What the Run waits on its person for (#878) is on the same read: `asking` is the card while it is open and once it
// settled (answered here or in another tab, or no longer waited on), until the Run's end.
// `at`: when this page first saw it settle, the time a settled request shows.
type Asking={card:LiveAsking,settled:LiveSettled|null,at:string|null};
// How the last Run followed here ended when it did not finish (#879): failed or stopped, with the cause the Engine named.
// It stays until the next send, and is drawn under the person's message; a reload shows the session's "no reply" instead.
// A stopped one (#878) says whether it had begun its reply (`said`).
type Unfinished=Extract<RunEnd,{end:'ended'}>&{outcome:'failed'|'stopped',said?:boolean,run?:string,row?:number};
// `runEnded` (#1066): told the moment the live read says a Run this page saw working ended well, for the reply's wait
// (lib/waits). A Run this page started (its person's send, an answer, Try again, or the first message handed over from
// the Agent's empty chat, `mine`) was seen working from the press; one the page found open when it opened only once the
// live read carries a step or a word of it.
// `letGo` (#1101): told each Run's end with the Run's id, so the messages it carried stop drawing as sent and the Agent
// stops working on them even when the Engine never stored them (a Run that failed before its model call).
// `namedRun`: told each Run the live read names, so a message handed from the Agent's empty chat (#876) is kept under it.
function useEngineRun(company:string,conversation:string,open:boolean,ended:()=>Promise<Refreshed>,runEnded:(run:string|null)=>void,mine=false,letGo:(run:string|null)=>void=()=>{},namedRun:(run:string)=>void=()=>{}) {
 // The main Agent's tool made an Agent (#885): the server added it to the Company's list and says so (`{made}`), so the
 // page is drawn again and the sidebar and the Agents list show it with no reload.
 const router=useRouter(); const routerRef=useRef(router); useEffect(()=>{ routerRef.current=router; });
 const [view,setView]=useState<LiveRun|null>(null);
 const [reply,setReply]=useState('');
 // A socket Turn's thinking as it is written (#1487), and whether the model reasons now: it folds once a Step or the reply's
 // words come after it, and opens live again when it reasons again.
 const [thought,setThought]=useState<Thought|null>(null);
 const [thinking,setThinking]=useState(false);
 const [working,setWorking]=useState(open);
 const [asking,setAsking]=useState<Asking|null>(null);
 const heldRef=useRef<Asking|null>(null); useEffect(()=>{ heldRef.current=asking; });
 const [unfinished,setUnfinished]=useState<Unfinished|null>(null);
 // A turn the Engine lost in a restart (#1407): the Run of that turn, which holds this Conversation's later messages back
 // until its person discards it. Told by the live read, which then ends; cleared once a read follows a Run again.
 const [lostRun,setLostRun]=useState<string|null>(null);
 // The Runs whose live read has begun (#877): a message the Engine queued waits until its own Run is one of them.
 const [begun,setBegun]=useState<ReadonlySet<string>>(()=>new Set());
 // Whether a live read is on, the one looking for the next Run included: none on, the row holds no Run that works.
 const [following,setFollowing]=useState(open);
 const reading=useRef<AbortController|null>(null);
 const endedRef=useRef(ended); useEffect(()=>{ endedRef.current=ended; });
 const runEndedRef=useRef(runEnded); useEffect(()=>{ runEndedRef.current=runEnded; });
 const letGoRef=useRef(letGo); useEffect(()=>{ letGoRef.current=letGo; });
 const namedRunRef=useRef(namedRun); useEffect(()=>{ namedRunRef.current=namedRun; });
 const mineRef=useRef(mine);
 // A message sent while a Run is followed starts its own Run, which the row holds after it: once a Run ends the next one
 // the row holds is followed, in the order they were started, until the row holds none.
 const again=useRef(false);
 // A card settles once: the first word on it (this page's press, or the live read's) stays.
 const settle=useCallback((settled:LiveSettled)=>setAsking(now=>now?.card.id===settled.id&&!now.settled?{...now,settled,at:new Date().toISOString()}:now),[]);
 // `next`: the read that looks for the next Run once one ended, which shows the Agent working only once it finds one.
 // `opened`: the read the page starts when it opens on a Run it did not start.
 const follow=useCallback((next=false,opened=false)=>{
  if(reading.current) { again.current=true; return; }
  const stopped=new AbortController(); reading.current=stopped;
  setFollowing(true);
  if(!next||again.current) { setWorking(true); setUnfinished(null); }
  // Whether this page saw the Run working: it started it, or the read carried a step or a word of its reply (the empty
  // view every read opens with is neither), across the reads a cut-short one repeats.
  let seen=!next&&!opened;
  // The Run the read follows, as its view lines name it, and the Run a terminal line names when no view came first.
  let readRun:string|null=null; let endRun:string|null=null; let dropped:string[]=[];
  const read=async(failures:number):Promise<void>=>{
   let end:string|null=null; let said=''; let thoughtSaid=''; let told:Unfinished|null=null; let heldBy:string|null=null;
   try {
    // A read again names the open card this page still draws, so the server settles it if the Engine stopped waiting.
    const held=heldRef.current&&!heldRef.current.settled?`&held=${heldRef.current.card.kind}&heldId=${encodeURIComponent(heldRef.current.card.id)}`:'';
    const response=await fetch(`/api/conversation-live?company=${encodeURIComponent(company)}&conversation=${encodeURIComponent(conversation)}${held}`,{cache:'no-store',signal:stopped.signal});
    // Signed out, no longer allowed, or the Conversation or its Agent gone: no later read can answer, so the read ends.
    if(response.status===401||response.status===403||response.status===404) { await response.arrayBuffer().catch(()=>{}); end='none'; }
    else {
     if(!response.ok||!response.body) throw new Error('unread');
     const reader=response.body.pipeThrough(new TextDecoderStream()).getReader();
     let buffer='';
     for(;;) {
      const {done,value}=await reader.read();
      if(done) break;
      buffer+=value;
      for(let at=buffer.indexOf('\n');at>=0;at=buffer.indexOf('\n')) {
       const line=JSON.parse(buffer.slice(0,at)) as LiveLine|LiveDelta|LiveThought|LiveAskingLine|LiveMade|LiveHeld; buffer=buffer.slice(at+1);
       if('heldBy' in line) heldBy=line.heldBy.run;
       else if('end' in line) {
        end=line.end; const named=(line as {run?:unknown}).run; endRun=typeof named==='string'?named:null;
        // Messages queued behind this Turn that the Engine let go with it: their sends end with it.
        const gone=(line as {dropped?:unknown}).dropped; dropped=Array.isArray(gone)?gone.filter((each):each is string=>typeof each==='string'):[];
        told='outcome' in line&&line.outcome?line as Unfinished:null;
        // The reply's wait starts as the end line is read, not when the stream closes after it. A Run that failed or
        // was stopped has no reply to wait for: only one that ended well is timed.
        if(end==='ended'&&seen&&!told) runEndedRef.current(readRun);
       }
       else if('thought' in line) { thoughtSaid+=line.thought; seen=true; setThought({text:thoughtSaid,ms:line.ms}); setThinking(true); setWorking(true); }
       else if('delta' in line) { said+=line.delta; seen=true; setReply(said); setThinking(false); setWorking(true); }
       else if('asking' in line) {
        const card=line.asking;
        // A new question replaces the card the Run asked before (#1328): the session then holds that one with its answer,
        // and is read again, so it stays in the thread where it was asked.
        if(heldRef.current&&heldRef.current.card.id!==card.id) void endedRef.current();
        setAsking(now=>now?.card.id===card.id?(now.settled?now:{...now,card}):{card,settled:null,at:null});
       }
       else if('settled' in line) settle(line.settled);
       else if('made' in line) routerRef.current.refresh();
       else { readRun=line.run; namedRunRef.current(line.run); if(line.steps.length||line.now) { seen=true; setThinking(false); } setView(line); setWorking(true); setLostRun(null); setBegun(current=>current.has(line.run)?current:new Set([...current,line.run])); }
      }
     }
    }
   } catch { if(stopped.signal.aborted) return; end='unreachable'; }
   if(stopped.signal.aborted) return;
   // The Conversation waits behind a turn the Engine lost (#1407): nothing works until its person discards it, and the
   // messages sent after it stay drawn as sent, since the Engine keeps them and runs them once it is discarded.
   // A follow asked while this read ran (a Discard, or a send) is read next: the Engine may no longer hold it back.
   if(heldBy) {
    const asked=again.current;
    reading.current=null; again.current=false; setView(null); setReply(''); setThought(null); setThinking(false); setAsking(null);
    setWorking(false); setFollowing(false); setLostRun(heldBy);
    if(asked) follow(true);
    return;
   }
   if(end==='ended'||end==='gone'||end==='none') {
    setLostRun(null);
    // The end and its message are the person's at once, whatever the session read does: a read that cannot answer must
    // not keep the Agent thinking (#1101).
    const settleEnd=()=>{
     reading.current=null; setView(null); setReply(''); setThought(null); setThinking(false); setAsking(null);
     // The message this Run carried is the person's from here, kept or stored: the Agent is not working on it (#1101).
     const bare=told?.run??endRun??readRun;
     if(bare) namedRunRef.current(bare);
     letGoRef.current(bare);
     for(const each of dropped) letGoRef.current(each);
     // A Run that did not finish says so; one that ended well, or one the Engine no longer knows, says nothing more.
     if(end==='ended'||end==='gone') setUnfinished(told?.outcome==='stopped'?{...told,said:!!said.trim()}:told);
    };
    // The transcript read, asked again a few times in the background when it may answer later.
    const catchUp=async()=>{
     for(let tries=0;;tries++) {
      if(stopped.signal.aborted||await endedRef.current()!=='again'||tries>=3) return;
      await new Promise(resolve=>setTimeout(resolve,Math.min(1000*2**tries,15000)));
     }
    };
    if(told) {
     // A failed or stopped Run shows its line now; its transcript catches up without holding the next Run.
     settleEnd(); setWorking(false);
     void catchUp();
     if(end!=='none'||again.current) { const sent=again.current; again.current=false; if(!sent) setWorking(false); follow(!sent); }
     else { again.current=false; setFollowing(false); }
     return;
    }
    // The live words stay until a read of the session holds the reply: a read that may answer later is asked again, one
    // that never will lets them go.
    let outcome=await endedRef.current();
    for(let tries=0;outcome==='again';tries++) {
     await new Promise(resolve=>setTimeout(resolve,Math.min(1000*2**tries,15000)));
     if(stopped.signal.aborted) return;
     outcome=await endedRef.current();
    }
    if(stopped.signal.aborted) return;
    settleEnd();
    // The next Run the row holds, if any: after one that ended, or after a send made meanwhile.
    if(outcome==='read'&&(end!=='none'||again.current)) { const sent=again.current; again.current=false; if(!sent) setWorking(false); follow(!sent); } else { again.current=false; setWorking(false); setFollowing(false); }
    return;
   }
   // A read cut short replays the Run's events from its start, so the words are drawn again from the first, and the
   // card it waits on, if any, again from the Run's record.
   await new Promise(resolve=>setTimeout(resolve,Math.min(1000*2**failures,15000)));
   if(!stopped.signal.aborted) await read(end==='unreachable'?failures+1:0);
  };
  void read(0);
 },[company,conversation,settle]);
 // A read in progress stops only when the page goes or follows another Conversation (#1077). The page can be drawn again
 // with no open Run while the read after a Run's end still waits for the reply: an Agent was made, and the live route
 // had already let the row go. That read is what lets the live turn go, so it goes on.
 useEffect(()=>()=>{ reading.current?.abort(); reading.current=null; },[follow]);
 useEffect(()=>{ if(open) follow(false,!mineRef.current); },[open,follow]);
 return {view,reply,thought,thinking,working,unfinished,follow,begun,following,asking,settle,lostRun};
}

// The card the open Run waits on (#878), drawn as every card of a reply is (app/reply-card.tsx): a question, or a
// request to act with the choices this person may send. Its id on the page is the Engine's own id's number, for the card's
// place; a press goes to the Run's own route through gtmworks, naming the Run and the Engine's id. Settled, it shows the
// answer or the choice, or a question as closed and a request the Engine stopped waiting on as not allowed.
const cardNumber=(id:string)=>{ let hash=0; for(const char of id) hash=(hash*31+char.charCodeAt(0))|0; return Math.abs(hash)%2147483646+1; };
function askingCard({card,settled,at}:Asking):Card {
 const id=cardNumber(card.id);
 if(card.kind==='question') {
  const asked={id,kind:'question' as const,title:card.text,question:card.text,choices:card.choices,multiple:card.multiple};
  return !settled?{...asked,state:'open'}:'answer' in settled?{...asked,state:'answered',answer:settled.answer}:{...asked,state:'closed'};
 }
 const asked={id,kind:'permission' as const,title:card.description.trim()||card.command,description:card.description,command:card.command,choices:card.choices};
 return settled&&'choice' in settled&&at?{...asked,state:'decided',choice:settled.choice,at}:{...asked,state:'open'};
}
function AskingCard({company,conversation,asking,writer,chips,settle}:{company:string,conversation:string,asking:Asking,writer:boolean,chips:boolean,settle:(settled:LiveSettled)=>void}) {
 const card=askingCard(asking);
 const {run,id}=asking.card;
 const post=async(body:object)=>{
  try {
   const response=await fetch('/api/conversations',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({company,conversation,run,...body})});
   return {ok:response.ok,body:await response.json() as Record<string,unknown>};
  } catch { return {ok:false,body:{}}; }
 };
 return <ReplyCard card={card} fresh chips={chips} may={asking.card.kind==='permission'?asking.card.choices:[]}
  answer={writer?async(_card,choice)=>{
   const {ok,body}=await post({intent:'answer',question:id,choice});
   if(!ok) return typeof body.error==='string'?body.error:'conversationFailed';
   if(body.answer!==undefined) settle({kind:'question',id,answer:body.answer as string|string[]});
   return null;
  }:undefined}
  decide={writer?async(_card,choice)=>{
   const {ok,body}=await post({intent:'permit',permission:id,choice});
   if(!ok||body.state!=='decided'||typeof body.choice!=='string'||typeof body.at!=='string') return {error:typeof body.error==='string'?body.error:'conversationFailed'};
   const decided=body.choice as typeof choice;
   settle({kind:'permission',id,choice:decided});
   return {state:'decided',choice:decided,at:body.at,first:body.first===true};
  }:undefined}/>;
}

// Where the reader is in the transcript, held while the messages before the oldest are read: the first turn still in
// view and how far its top sits from the transcript's top, so the page drawn above, or anything drawn at the end, leaves
// that turn where it is. `oldest`: the oldest message drawn when the read began; the page has landed once it is another.
type Held={turn:Element|null,gap:number,oldest?:number};
function placeIn(view:HTMLElement,oldest?:number):Held {
 const top=view.getBoundingClientRect().top;
 const turn=[...view.querySelectorAll('.turns > li')].find(each=>each.getBoundingClientRect().bottom>top)??null;
 return {turn,gap:turn?turn.getBoundingClientRect().top-top:0,oldest};
}

// `owner`: the reader is the Company's Owner, who fixes a model the Agent could not reply with (#422, #457). Anyone else
// reading Lead's empty Conversation is told to ask an Administrator for an Agent, and offered no sentence asking Lead (#1317).
export function EngineLoaded({initial,team,open=false,owner=false}:{initial:ConversationRecord,team:boolean,open?:boolean,owner?:boolean}) {
 const {slug,agent,company,conversation,writer,suggest,live:store}=useView();
 const {record,sending,release,end,claim,handed}=useConversationRecord({company,initial});
 const {c}=useConversationText(); const {t}=useI18n();
 const engine=useEnginePage(company,conversation.id);
 // A Run's end reads the session again; the messages sent before it then leave the drawn list, as the session holds them.
 // A Run's end reads the session again; a sent message leaves the drawn list only once a read holds it (below).
 // The reply's wait (#1066): from the live read's end of a Run it saw working until the reply is drawn (lib/waits).
 const replyWait=useReplyWait({company,conversation:conversation.id});
 const [handedHere]=useState(()=>sentHere(conversation.id));
 const run=useEngineRun(company,conversation.id,open,engine.refresh,replyWait.runEnded,handedHere,end,claim);
 // A Turn on the Engine's socket (#1473) that another tab of this person started is named by the sidebar's poll: this page,
 // already open, follows it as it would one it found open when it opened.
 const turnElsewhere=useSidebarChats()?.find(chat=>chat.id===conversation.id)?.turn;
 useEffect(()=>{ if(turnElsewhere&&!run.following) run.follow(false,true); },[turnElsewhere]); // eslint-disable-line react-hooks/exhaustive-deps
 // The first message of a new Conversation, sent from the Agent's empty chat, is drawn here at once (#876).
 // The words typed after an early Enter there (#1417) open this box as the next message's start.
 useEffect(()=>{ const first=takeSent(conversation.id); if(!first) return; handed(first.key,first.body,first.run,first.files); if(first.draft) suggest(first.draft); },[conversation.id]); // eslint-disable-line react-hooks/exhaustive-deps
 // What the transcript draws: the Engine's messages once they were read, with the messages sent here that the session
 // does not hold yet, and the frame's own states.
 // The person's messages the page held when each sent message was first drawn: only a message the session holds beyond
 // those can be that send, so the same words said before (a second "Yes") never stand in for it. Kept as state, set while
 // drawing the first time a sent message is seen.
 const [before,setBefore]=useState<ReadonlyMap<number,ReadonlySet<number>>>(new Map());
 const [spent,setSpent]=useState<ReadonlyMap<number,number>>(new Map());
 const people=(engine.page?.messages??[]).filter(message=>message.author==='person');
 const drawnSent=record.messages.filter(message=>message.kind==='sending');
 if(drawnSent.some(message=>!before.has(message.id))) {
  const next=new Map(before);
  for(const message of drawnSent) if(!next.has(message.id)) next.set(message.id,new Set(people.map(drawn=>drawn.id)));
  setBefore(next);
 }
 const sent=useMemo(()=>{
  // A message sent is drawn after the Engine's messages until a read of the session holds it (#876): one of the person's
  // messages with the same words, not on the page when it was sent, stands for it, and each stands for one send.
  const used=new Set<number>(); const held:{id:number,by:number}[]=[];
  const waiting=drawnSent.filter(message=>{
   const seen=before.get(message.id)??new Set(people.map(drawn=>drawn.id));
   // The Run the Engine stamped on the session's row of the message is the exact one this send started (#1101); words
   // stand for a send only where the row has no Run of its own, so an older message of the same words never stands in
   // for a kept one (#1101).
   const words=people.find(drawn=>(!message.run||!drawn.run)&&drawn.body===message.body&&!seen.has(drawn.id)&&!used.has(drawn.id)&&(spent.get(drawn.id)??message.id)===message.id);
   const found=(message.run?people.find(drawn=>drawn.run===message.run):undefined)??words;
   // The message stays drawn even when its Run ended before the Engine stored it (#1101); an ended one only stops
   // counting as waiting where the Agent's working state is read.
   if(!found) return true;
   used.add(found.id); held.push({id:message.id,by:found.id}); return false;
  // One the Engine queued waits its turn (#877) until the live read begins its own Run.
  }).map(message=>message.behind&&message.run&&run.begun.has(message.run)?{...message,behind:undefined}:message);
  return {waiting,held};
 },[record.messages,engine.page,before,spent,run.begun]); // eslint-disable-line react-hooks/exhaustive-deps
 // A Run seen here that did not finish (#879) says so under the person's message, with the cause the Engine named, once
 // no Run works and no sent message waits; a model the Agent could not reply with is told by its cause,
 // with the Owner's way to fix it. A last message of the person's with no Run open is #877's no reply, below.
 const ending=run.working||sent.waiting.some(message=>!message.ended)||!run.unfinished?null:'unfinished' as const;
 const cause=ending?run.unfinished?.cause:undefined;
 // The Runs Try again started (#980): each repeats the words already drawn, stamped with its own Run id, and the page
 // hides that row. The Engine keeps the words twice; the Conversation holds them once, and this tab keeps the ids so a
 // reload draws it once too.
 // shortcut: another tab does not know them; upgrade when the Engine can adopt the unanswered message (#115325).
 const retryKey=`conversation-retries:${conversation.id}`;
 const [retryRuns,setRetryRuns]=useState<ReadonlySet<string>>(()=>{
  if(typeof window==='undefined') return new Set();
  try { const held=JSON.parse(sessionStorage.getItem(retryKey)??'[]'); return new Set(Array.isArray(held)?held.filter((id):id is string=>typeof id==='string'):[]); } catch { return new Set(); }
 });
 const rememberRetry=(id:string)=>setRetryRuns(current=>{
  if(current.has(id)) return current;
  const next=new Set([...current,id]);
  try { sessionStorage.setItem(retryKey,JSON.stringify([...next])); } catch { /* The ids stay in memory only. */ }
  return next;
 });
 // The cut turns (#1408) whose Try again was pressed here, which stay drawn while the Run that answers them works.
 const [retriedCuts,setRetriedCuts]=useState<ReadonlySet<number>>(()=>new Set());
 const shown=useMemo(()=>{
  // A Run waiting on its question is not working for the box (#138), which keeps its send arrow: the typed words answer it.
  const questioning=run.asking?.card.kind==='question'&&!run.asking.settled;
  const ended=cause==='noModel'?{noModel:{owner}}:cause?{modelRefused:{reason:cause,owner,...(run.unfinished?.resetsAt?{resetsAt:run.unfinished.resetsAt}:{}),...(run.unfinished?.ranOut?.length?{ranOut:run.unfinished.ranOut}:{})}}:{};
  // A retry's Run adds its own copy of the words it answers (#980); the Engine's row for it is hidden while the original
  // message is drawn, so the words stand alone. The original may be on an older page not read yet: then the retry's row
  // is the only copy and stays drawn until the person scrolls to it.
  // A retry's row is named by its Run's stamp, or by the Engine's row number for a Turn on its socket (#1473).
  const retryOf=(message:{run?:string,row?:number})=>!!message.run&&retryRuns.has(message.run)||message.row!==undefined&&retryRuns.has(`row:${message.row}`);
  const original=(message:{author:string,body:string,run?:string,row?:number})=>message.author==='person'&&!retryOf(message);
  const drawn=new Set((engine.page?.messages??[]).filter(original).map(message=>message.body));
  // One retry row per message stands in while the original is off-page: a chain of retries keeps its first copy drawn and
  // hides the rest, and all of them go once the original is drawn.
  const kept=new Set<string>();
  const page=engine.page?{...engine.page,messages:engine.page.messages.filter(message=>{
   if(message.author!=='person'||!retryOf(message)) return true;
   if(drawn.has(message.body)) return false;
   if(kept.has(message.body)) return false;
   kept.add(message.body); return true;
  })}:null;
  // The questions the Agent asked (#1328) are the session's: while a Run is followed, the card it waits on, or settled on,
  // is its live card, so the session's copy of it (its newest question, asked after the person's last message) is not
  // drawn twice; one the session still waits on at its end is that live card, or, with no Run followed, closed.
  const runFollowed=run.following||run.working;
  // The live card is that copy only while their states agree: a session copy already settled while the live card is still
  // open is an earlier question in the same words, and stays.
  const liveQuestion=run.asking?.card.kind==='question'?{text:run.asking.card.text,settled:!!run.asking.settled}:null;
  const pageMessages=page?.messages??[];
  const lastAsked=pageMessages.findLastIndex(isAsked);
  const liveCopy=lastAsked>pageMessages.findLastIndex(message=>message.author==='person')?lastAsked:-1;
  const asked=pageMessages.flatMap((message,at)=>{
   const card=isAsked(message)&&message.cards?.[0]?.kind==='reply'?message.cards[0].card:null;
   if(!card||card.kind!=='question') return [message];
   if(at===liveCopy&&liveQuestion?.text===card.question&&(liveQuestion.settled||card.state==='open')) return [];
   if(card.state!=='open') return [message];
   return runFollowed?[]:[{...message,cards:[{kind:'reply' as const,card:{...card,state:'closed' as const}}]}];
  });
  // Behind a turn the Engine lost (#1407) nothing works on the messages sent after it: they are drawn as sent, by their
  // time, with no working Agent, until the lost turn is discarded and they run.
  const held=(message:typeof sent.waiting[number])=>!!run.lostRun&&!message.ended&&!message.posting;
  const keptEnded=sent.waiting.flatMap(message=>message.ended?[message]:held(message)?[{...message,ended:true as const,behind:undefined}]:[]);
  const activeSends=sent.waiting.filter(message=>!message.ended&&!held(message));
  // A turn the session holds with steps and no reply yet is the Run working now while the page follows it (#1408): its
  // live turn draws it, never as cut off. It is that Run's only while no person's message came after it, and one Try
  // again was pressed on here stays drawn under the Run that answers it.
  // A message sent meanwhile leaves it that Run's while the live read names that Run as the one working, or the Engine
  // queued the message behind it (#877); otherwise the message starts a Run after it.
  const lastCut=asked.at(-1)?.cut?asked.at(-1):undefined;
  const read=engine.page?.messages??[];
  const cutRun=lastCut&&read.find(message=>message.author==='person'&&message.turn===lastCut.turn)?.run;
  const cutIsLive=!!lastCut&&runFollowed&&!retriedCuts.has(lastCut.id)&&(activeSends.every(message=>message.behind)||(!!cutRun&&run.view?.run===cutRun))
   &&!read.slice(read.indexOf(lastCut)+1).some(message=>message.author==='person');
  if(cutIsLive) asked.pop();
  // A kept message takes its place by its time among the session's own, which keep the Engine's order; active sends are
  // last (#1101).
  const merged=page?asked:[];
  for(const message of keptEnded) {
   const at=merged.findIndex(existing=>existing.created_at>message.created_at);
   merged.splice(at<0?merged.length:at,0,message);
  }
  const base=page?{...record,messages:[...merged,...activeSends],pending:false,asking:questioning?true as const:undefined,failed:!!ending,noModel:undefined,modelRefused:undefined,...ended,working:null,canStop:false,unread:undefined}:record;
  const usage=engine.usage??base.usage;
  return usage===base.usage?base:{...base,usage};
 },[record,engine.page,engine.usage,sent.waiting,ending,cause,owner,run.unfinished,run.asking,run.following,run.working,run.view?.run,run.lostRun,retryRuns,retriedCuts]);
 // Stop and a typed answer go to the Run the page follows (#878): only its person writes here (`writer`).
 const followed=run.view?.run??run.asking?.card.run??null;
 const waiting=run.asking&&!run.asking.settled?run.asking.card:null;
 const steer=useMemo(():Steer|undefined=>{
  if(!writer||!followed) return undefined;
  const post=async(body:object)=>postMessage({company,conversation:conversation.id,run:followed,...body});
  return {
   ...(run.working?{stop:()=>post({intent:'stop'})}:{}),
   // The card shows the answer the Run took, which is another tab's when that one was first.
   ...(waiting?.kind==='question'?{answer:async(text:string)=>{
    try {
     const response=await fetch('/api/conversations',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({company,conversation:conversation.id,run:followed,intent:'answer',question:waiting.id,text})});
     const body=await response.json() as {answer?:string|string[],error?:string};
     if(!response.ok) return body.error||'conversationFailed';
     if(body.answer!==undefined) run.settle({kind:'question',id:waiting.id,answer:body.answer});
     return null;
    } catch { return 'conversationFailed'; }
   }}:{}),
  };
 },[writer,followed,run.working,waiting,company,conversation.id]); // eslint-disable-line react-hooks/exhaustive-deps
 // The reply's wait reads the session's messages as read, a retry's own row included (its Run is on it), and those sent
 // here that the session does not hold yet.
 // A question the Agent asked (#1328) is not its reply.
 const waitMessages=useMemo(()=>[...(engine.page?.messages??[]).filter(message=>!isAsked(message)),...sent.waiting],[engine.page,sent.waiting]);
 useEffect(()=>{ replyWait.drawn(waitMessages); },[waitMessages]); // eslint-disable-line react-hooks/exhaustive-deps
 useLayoutEffect(()=>{ store.set({record:shown,asked:()=>run.follow(),sending,engine:true,steer}); },[shown,steer]); // eslint-disable-line react-hooks/exhaustive-deps
 // A message sent from the composer before this transcript was drawn has its Run followed once it is (#876), as the old
 // record's transcript asks for its reply.
 const early=useSyncExternalStore(store.subscribe,store.early,()=>0);
 const answeredEarly=useRef(0);
 useEffect(()=>{ if(early>answeredEarly.current) { answeredEarly.current=early; run.follow(); } },[early,run.follow]); // eslint-disable-line react-hooks/exhaustive-deps
 // The messages sent that a read of the session now holds are drawn from it alone: one still queued behind a working Run,
 // which the session does not hold yet, stays drawn as sent.
 // A message that stood for one send is spent on it, kept as state set while drawing: it never stands for another send
 // of the same words, also once the first is let go.
 if(sent.held.some(each=>!spent.has(each.by))) setSpent(new Map([...spent,...sent.held.map(each=>[each.by,each.id] as const)]));
 useEffect(()=>{ release(sent.held.map(each=>each.id)); },[sent.held.map(each=>each.id).join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
 const box=useRef<HTMLDivElement>(null); const stick=useRef(true); const preserve=useRef<Held|null>(null);
 // A card the Run waits on, and its settling, keep a reader at the bottom with it (#878).
 const askingKey=run.asking?`${run.asking.card.id}:${run.asking.settled?'settled':'open'}`:null;
 // The newest page opens on its last message; a page read above the oldest keeps the reader where they are. Until that
 // page is drawn (the oldest message drawn is another) the place stays held: a reply growing at the end, or a message
 // landing there, moves nothing above it.
 const oldest=shown.messages[0]?.id;
 useLayoutEffect(()=>{
  const view=box.current; if(!view) return;
  const held=preserve.current;
  if(held) {
   if(oldest===held.oldest) return;
   preserve.current=null;
   if(held.turn?.isConnected) view.scrollTop+=held.turn.getBoundingClientRect().top-view.getBoundingClientRect().top-held.gap;
  } else if(stick.current) view.scrollTop=view.scrollHeight;
 },[shown.messages.length,oldest,run.reply,run.thought?.text.length,run.view?.steps.length,askingKey]);
 // A newest page of only tool calls and results can be shorter than the viewport: read the older pages until the
 // transcript scrolls or the history ends, so there is no history a person cannot reach (#875).
 // A last turn stopped or cut off (#1408) whose person's message is not read yet reads on too, however long the turn
 // drew: Try again sends that message.
 const answeredRead=engine.page?.messages.filter(message=>!isAsked(message));
 const askedUnread=unanswered(answeredRead?.at(-1))&&answeredRead?.at(-2)?.author!=='person';
 const fill=useRef(()=>{});
 useLayoutEffect(()=>{
  fill.current=()=>{
   const view=box.current;
   // A failed older read is not retried here: the person can scroll again, and a good refresh clears it.
   if(!view||!engine.page||engine.older||engine.moreFailed||!engine.hasMore) return;
   if(!engine.page.messages.length||askedUnread||view.scrollHeight<=view.clientHeight+80) void engine.more();
  };
 });
 useLayoutEffect(()=>fill.current(),[engine.page?.nextOffset,engine.hasMore,engine.older,engine.moreFailed]);
 // The transcript can stop scrolling after a page is drawn: a long message folds as it is measured (#1474), or the window
 // grows. It is looked at again whenever its height or the view's changes.
 const placeholder=!engine.page&&engine.mode==='reading';
 useEffect(()=>{
  const view=box.current; if(!view) return;
  const watch=new ResizeObserver(()=>fill.current());
  watch.observe(view); if(view.firstElementChild) watch.observe(view.firstElementChild);
  return ()=>watch.disconnect();
 },[placeholder]);
 const welcome=!shown.messages.length&&agent?.main;
 // A read of the session that already holds the reply the live read is writing draws it once: the stored one (#876).
 const last=shown.messages.findLast(message=>!isAsked(message));
 const stored=!!run.reply&&last?.author==='agent'&&last.body.trim()===run.reply.trim();
 // A Turn that ended before its live read told anything (#1473: a Turn on the Engine's socket can end in a moment, before
 // a slow page's live read opens): the session's read already ends on the Agent's reply, after every message sent here,
 // so that reply is drawn alone. A live read opens with its Run's view whenever one works, and draws it from then.
 const answered=!run.view&&!run.reply&&!run.thought&&!run.asking&&last?.author==='agent';
 // The session's last message is the person's and no Run of the row works (#877): the Agent gave no reply (its Run was
 // lost, or failed with the Engine). Try again asks it again with those words, as a new Run of their own.
 // A question the Agent asked (#1328) is neither: the person's message before it is still the one left with no reply.
 const drawnSaid=engine.page?.messages.filter(message=>!isAsked(message));
 const said=drawnSaid?.at(-1);
 // The person's message the Run that did not finish carried: the last one, or the one before the turn the session holds
 // for it when it was stopped (#1330) or cut off before it replied (#1408).
 const retried=unanswered(said)?drawnSaid?.at(-2):said;
 // A kept message newer than the session's last one is the one a person means to retry; it was never stored, so the
 // no-reply action on the older message is not offered (#1101).
 const keptNewer=sent.waiting.some(message=>message.ended&&message.created_at>(said?.created_at??''));
 const idle=writer&&engine.mode==='engine'&&!run.following&&!run.working&&!run.lostRun&&!sent.waiting.some(message=>!message.ended)&&!keptNewer;
 const noReply=idle&&said?.author==='person';
 // A turn cut off before it replied (#1408) offers the same Try again under its steps, once nothing works on it.
 const cutAgain=idle&&said?.author==='agent'&&!!said.cut&&retried?.author==='person';
 // The message a Run or Turn that did not finish answered: by the Run's stamp on its row, or the Engine's row number a
 // Turn on its socket names (#1473).
 const answers=(message:{run?:string,row?:number}|undefined,end:{run?:string,row?:number})=>!!message&&(message.run===end.run||end.row!==undefined&&message.row===end.row);
 const [asking,setAsking]=useState(false);
 // One send key per message left with no reply: a second press after an answer that was lost replays that Run.
 const againKeys=useRef(new Map<number,string>());
 // Under a reply that did not finish (#879), and on a message left with no reply (#980), it answers the words already in
 // the Conversation: one Run on them, its own copy of the row hidden (`retryRuns`), never a second message of its own and
 // never back in the box.
 // A person's images on the Engine as files to send again, from their own address; null when one cannot be read now.
 const imagesOf=async(message:{files?:{id:number,key?:string}[]}):Promise<File[]|null>=>{
  try {
   return await Promise.all((message.files??[]).filter(file=>file.key?.startsWith('i')).map(async file=>{
    const answer=await fetch(`/c/${slug}/files/conversation/${conversation.id}/${file.key}`,{cache:'no-store'});
    if(!answer.ok) throw new Error('image unread');
    const body=await answer.blob();
    return new File([body],`image-${file.id+1}.${body.type.slice('image/'.length).replace('jpeg','jpg')}`,{type:body.type});
   }));
  } catch { return null; }
 };
 const askAgain=async()=>{
  if(retried?.author!=='person'||asking) return;
  setAsking(true);
  if(said?.author==='agent'&&said.cut) { const cutTurn=said.id; setRetriedCuts(current=>new Set([...current,cutTurn])); }
  const key=againKeys.current.get(retried.id)??crypto.randomUUID(); againKeys.current.set(retried.id,key);
  // The message's images go again with its words (#880), read back from the session that holds them: gtmworks has no copy.
  const images=await imagesOf(retried);
  if(!images) { setAsking(false); toast(t('conversationFailed'),{icon:'alert'}); return; }
  const fields={company,conversation:conversation.id,message:retried.body,messageId:retried.id,sendKey:key,rerun:true};
  const {failure,answer}=images.length?await postMessageWithFilesAnswer(fields,images):await postMessageAnswer(fields);
  setAsking(false);
  if(failure) toast(t(failure),{icon:'alert'});
  else {
   // The Run's own row for these words is the one the page hides; the Run id is the Engine's stamp on it, and a Turn on
   // the Engine's socket (#1473) names the row it wrote.
   const started=answer?.row!==undefined?`row:${answer.row}`:answer?.run;
   if(started) rememberRetry(started);
   run.follow();
  }
 };
 // Discard (#1407): the lost turn is let go with the Engine's own acknowledgement, and the Runs behind it are followed
 // as they run; the session then holds the turn closed. A turn already let go (another tab's Discard) reads the same.
 const [discarding,setDiscarding]=useState(false);
 const discardLost=async()=>{
  if(!run.lostRun||discarding) return;
  setDiscarding(true);
  const failure=await postMessage({company,conversation:conversation.id,run:run.lostRun,intent:'discard'});
  setDiscarding(false);
  if(failure) { toast(t(failure),{icon:'alert'}); return; }
  void engine.refresh();
  run.follow();
 };
 // Until the first read lands the placeholder is the transcript, as the frame's own loading state draws it (#172).
 if(placeholder) return <ChatPlaceholder ask={heldAsk(engineKey(company,conversation.id))}/>;
 // The messages before the oldest read, kept where the reader is once they are drawn above (#875): from a scroll to the
 // top, and from the rail when the oldest prompt read so far is pressed (#1480).
 const readOlder=async()=>{
  const view=box.current;
  if(!view||!engine.hasMore||engine.older) return false;
  preserve.current=placeIn(view,oldest);
  const added=await engine.more();
  if(!added) preserve.current=null;
  return added;
 };
 return <TranscriptMoves box={box} messages={shown.messages} hasOlder={engine.hasMore} older={readOlder}><div className="transcript" ref={box} onScroll={event=>{
  const view=event.currentTarget; stick.current=view.scrollHeight-view.scrollTop-view.clientHeight<80;
  // Where they are kept is where they are when the page lands, a scroll or a jump while it is read included.
  if(preserve.current) preserve.current=placeIn(view,preserve.current.oldest);
  if(view.scrollTop<80&&view.scrollHeight>view.clientHeight+80) void readOlder();
 }}><div className="transcript__col">
  {team&&<PrivateLine agent={conversation.agent_name}/>}
  {welcome&&agent&&<LeadWelcome agent={agent} askOf={owner?null:[]} suggest={writer?suggest:undefined}/>}
  {engine.mode==='missing'&&<p className="note convo-status" role="alert" data-outcome="agent-missing">{t('conversationAgentMissing')}</p>}
  {!engine.page&&engine.mode==='unread'?<ConversationNotRead again={()=>void engine.refresh()}/>:<ConversationTurns slug={slug} company={company} record={shown} writer={writer} asked={()=>run.follow()} details={!!agent} live={{...(stored||answered?{view:null,reply:'',working:false}:{view:run.view,reply:run.reply,thought:run.thought,thinking:run.thinking,working:run.working,
   card:run.asking?<AskingCard key={run.asking.card.id} company={company} conversation={conversation.id} asking={run.asking} writer={writer} chips={agent?.main===true} settle={run.settle}/>:undefined}),
   ending:ending??undefined,stopped:ending&&run.unfinished?.outcome==='stopped'?(run.unfinished.said?'reply':'before'):null,again:asking||!run.unfinished?.run||!answers(retried,run.unfinished)?undefined:()=>void askAgain(),
   retry:cutAgain&&!asking?()=>void askAgain():undefined}}/>}
  {run.lostRun&&<p className="note convo-status" role="alert" data-outcome="lost">{c('conversationTurnLost',conversation.agent_name)}{writer&&<> <button type="button" className="link-btn" disabled={discarding} onClick={()=>void discardLost()}>{c('conversationDiscard')}</button></>}</p>}
  {noReply&&!ending&&<p className="note convo-status" role="alert" data-outcome="no-reply">{c('conversationNoReply')} <button type="button" className="link-btn" disabled={asking} onClick={()=>void askAgain()}>{c('conversationTryAgain')}</button></p>}
  {engine.failed&&engine.page&&<p className="note convo-status" role="alert" data-outcome="refresh" data-refresh>{c('conversationNoRefresh')} <button type="button" className="link-btn" onClick={engine.refresh}>{c('conversationTryAgain')}</button></p>}
 </div></div></TranscriptMoves>;
}
