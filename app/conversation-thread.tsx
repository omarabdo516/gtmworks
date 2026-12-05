'use client';
// The strings only a Conversation shows live in conversation.en.json and conversation.ar.json, in the chunk of the
// routes that draw one (its own page, and a Card's sheet on the board), not in the catalogue every company route loads
// (page weight, #55).
import conversationEn from '@/lib/messages/conversation.en.json';
import conversationAr from '@/lib/messages/conversation.ar.json';
import { Fragment, Suspense, lazy, useEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactNode, type Ref } from 'react';
import Link from '@/lib/link';
import { useI18n } from '@/lib/i18n-client';
import { AgentFace } from '@/components/agent-face';
import { ShellIcon } from '@/components/shell-icon';
import { ReplyFiles } from '@/app/reply-files';
import { Bubble } from '@/app/reply-markdown';
import { AgentBubble } from '@/app/agent-reply';
import { artifactsBefore } from '@/lib/reply-embeds.mjs';
import { MessageBox, postMessage, postMessageAnswer, postMessageWithFilesAnswer, type MessageBoxHandle } from '@/app/conversation-composer';
import { isAsked, readAloudable, type ConversationMessage, type LeadCard, type RunStepCard, type RunStepSignIn, type Thought } from '@/lib/conversations';
import { signInToApp } from '@/app/app-sign-in';
import { appByKey } from '@/lib/app-catalogue.mjs';
import { appsChanged } from '@/app/company-apps-read';
import { useAppsReader, useAppsSheet } from '@/app/apps-sheet-open';
import { StepsList } from '@/app/run-steps';
import { ThinkingBlock } from '@/app/thinking-block';
import { LiveTurn, WorkingLine, useLanding, type LiveRun } from '@/app/run-activity';
import { showRoutines } from '@/app/details-routines';
import { formOf, scheduleLabel } from '@/lib/routine-schedule.mjs';
import { MadeCard } from '@/app/agent-card';
import { AgentMadeToast, ReaderTime, clockOf, useZone } from '@/app/agent-made';
import { MessageActions } from '@/app/message-actions';
import { ReplyCard } from '@/app/reply-card';
import { ModelLine } from '@/app/model-line';
import { modelOutcome } from '@/lib/model-causes';
import type { ConversationRecord } from '@/lib/conversation-frame';
import { localeFor } from '@/lib/i18n.mjs';
import { useReportRun } from '@/lib/live-runs';
import { useArrivals, useSentIntoNewChat, type Arrival } from '@/lib/arrivals';
import { useSending, type Send, type Sending } from '@/lib/sending';
import { ReadAloudButton, ReadingTag, useReadingReply, useReadNewReplies } from '@/app/read-aloud';
import { counted } from '@/lib/i18n.mjs';

export type ThreadConversation=ConversationRecord['conversation'];
type Text=(key:string,...values:unknown[])=>string;
type BidiText=(key:string,...values:ReactNode[])=>ReactNode[];
const replyCardIds=(messages:ConversationRecord['messages'])=>messages.flatMap(message=>message.cards?.flatMap(card=>card.kind==='reply'?[card.card.id]:[])??[]);
// What each drawn message is known by for its rise (lib/arrivals), and the element it is drawn as (its key in the list).
// A message drawn as it was sent (`sending`, #756), and a turn still waiting (`queued`), are drawn again as the stored
// message once the record holds it or its Run starts, under a new id, so the person's words are known by their text and
// how many times it was said before, and are drawn as that one element: the stored message is the same one, the element
// stays in place, and a rise it began goes on without starting again (#1072: a new chat's first read can land while the
// message it sent still rises). A typed answer to a question is the person's words the same way. A made Agent's card is
// known by its Agent.
const saidKinds=new Set([undefined,'queued','sending','answer']);
const arrivals=(messages:ConversationRecord['messages']):Arrival[]=>{
 const said=new Map<string,number>();
 return messages.map(message=>{
  const element=`${message.kind||'m'}${message.id}`;
  if(message.author!=='person'||!saidKinds.has(message.kind)) return {key:element,element};
  const times=said.get(message.body)??0; said.set(message.body,times+1);
  const key=`said:${times}:${message.body}`;
  return {key,element:key};
 });
};
// A card can be drawn first in a turn of its own and moved into the Agent's reply once it is in, which draws it again
// as a new element: the element names its turn, so the moved card stays still.
const madeArrival=(message:ConversationRecord['messages'][number],agent:string):Arrival=>({key:`made:${agent}`,element:`${message.kind||'m'}${message.id}/made:${agent}`});
const madeArrivals=(messages:ConversationRecord['messages']):Arrival[]=>messages.flatMap(message=>message.cards?.flatMap(card=>card.kind==='made'?[madeArrival(message,card.agent.id)]:[])??[]);
// A team chat's line for a message to or from a profile that is no Agent of the Company (#1031), by its kind.
const profileLines={profileFrom:'teamChatFromProfile',profileTo:'teamChatToProfile',profileReply:'teamChatReplyFromProfile'} as const;
// The cause of a model error a retry cannot fix (#457), as the record names it.
const refusalCause={credit:'noCredit',key:'keyRefused',model:'modelMissing',access:'noAccess'} as const;

export function useConversationText() {
 const {language}=useI18n(); const own:Record<string,string>=language==='ar'?conversationAr:conversationEn;
 const c:Text=(key,...values)=>own[key].replace(/\{(\d+)\}/g,(_,index)=>String(values[Number(index)] ?? ''));
 // The same, each value isolated in its own direction (a name or a rule in the other script).
 const cb:BidiText=(key,...values)=>own[key].split(/\{(\d+)\}/).map((part,index)=>index%2?<bdi key={index}>{values[Number(part)]}</bdi>:part);
 return {c,cb};
}

// What a Conversation draws while it is open: its frame, with each message its person sends drawn at once, before the
// send is answered (#756, `sending`), and the Agent shown working from then. Its messages are its Engine session's, which
// the Conversation's own view reads and lays in (app/c/[slug]/conversations/[id]/conversation.tsx); nothing here asks
// the server for a record (#883).
export function useConversationRecord({company,initial}:{company:string,initial:ConversationRecord}) {
 const {list:sendingList,start:sending,reading,release,end,claim,handed}=useSending({company,conversation:initial.conversation.id});
 const drawn=useMemo(()=>withSending(initial,sendingList),[initial,sendingList]);
 return {record:drawn,sending,reading,release,end,claim,handed};
}
// The record as drawn: the messages just sent after it, and the Agent working on them. A message whose Run ended without
// the Engine storing it (#1101) is the person's and takes its place by its time; one still on its way or working is last.
const withSending=(record:ConversationRecord,list:Sending[]):ConversationRecord=>{
 if(!list.length) return record;
 const drawn=list.map(sending=>({id:sending.id,author:'person' as const,author_name:'',body:sending.body,created_at:sending.at,kind:'sending' as const,
  ...(sending.ended?{ended:true as const}:{}),...(sending.posting?{posting:true as const}:{}),...(sending.run?{run:sending.run}:{}),...(!sending.ended&&sending.queued?{behind:true as const}:{}),...(sending.files.length?{files:sending.files.map((name,at)=>({id:at,name}))}:{})}));
 const ended=drawn.filter(message=>message.ended);
 const active=drawn.filter(message=>!message.ended);
 // A message whose Run ended takes its place by its time; those still on their way or working are last (#1101).
 const messages=[...record.messages,...ended].sort((one,two)=>one.created_at.localeCompare(two.created_at)).concat(active);
 return {...record,pending:active.length>0,messages};
};

const noChange=()=>()=>{};
// The transcript while the Conversation is still loading (#172; design-reference: skeletonHTML): the person's message,
// a reply with its face, and a reply with a card.
// `ask` is a script the server's HTML runs where the placeholder stands, as it is parsed, before the page's code: it marks
// the placeholder `data-held` when the browser holds what the page will draw at once, which keeps it out of sight however
// late that code arrives (#172, #1072). The page drawn in the browser has no such question: it is never rendered there.
export function ChatPlaceholder({ask}:{ask?:string}) {
 const {c}=useConversationText();
 const drawnHere=useSyncExternalStore(noChange,()=>true,()=>false);
 const line=(width:number)=><div className="sk sk-line" style={{width:`${width}%`}}/>;
 // The mark is the parser's, never React's: the hydrated element keeps it without a mismatch.
 return <div className="transcript sk-hold" aria-busy="true" suppressHydrationWarning>{ask&&!drawnHere&&<script dangerouslySetInnerHTML={{__html:ask}}/>}<span className="sr-only">{c('chatLoading')}</span><div className="transcript__col" aria-hidden="true">
  <div className="sk-msg" style={{alignSelf:'flex-end',width:'55%'}}>{line(100)}{line(70)}</div>
  <div className="sk-msg" style={{width:'80%'}}><div className="sk" style={{width:20,height:20,borderRadius:'50%'}}/>{line(90)}{line(95)}{line(60)}</div>
  <div className="sk-msg" style={{width:'90%'}}>{line(100)}{line(80)}<div className="sk" style={{height:180,borderRadius:'var(--gw-r-card)',width:'100%'}}/></div>
 </div></div>;
}

// The messages as the reference draws them (design-reference: msgHTML): the Agent's turns on the start side, the
// person's on the end side, with every card and line the Conversation has; then whether the Agent is working, and for
// whom, or that the reply failed, and why when the Company has no model to reply with (#422) or its model call cannot
// succeed on a retry (#457). While the Agent works, a message sent meanwhile waits as its sender's next turn (marked as
// the reference marks a queued message).
// A question the Agent waits on (#138) is answered from its card: a pick goes to the waiting Run, and the record is asked
// for again at once. While it waits, the Agent is not shown working. The main Agent's question draws as the reference's
// chip card, any other Agent's as the lettered card (#143).
// A request the Agent's Run waits on to allow an action (#163) is decided from its card with the choices this person may
// send, and the record is asked for again at once; while it waits, the Agent is still working. A Viewer sees the wait
// line.
// `details`: the Agent's details are beside this chat, so a Routine the Agent made is a way into them (#205).
// `live` (#876): a Conversation whose messages are the Engine's draws its open Run from its own live read, the reply as
// it is written and its steps (app/api/conversation-live).
// `ending` (#879): a Run seen to fail or stop did not finish, and `again` sends the person's message again; `stopped`
// (#878): its person stopped it, mid-reply or before it wrote any. `card` is what the Run waits on its person for,
// drawn in its live turn. `retry` (#1408): Try again under the last turn when it was cut off before it replied and no Run
// was seen to end here.
export type EngineLive={view:LiveRun|null,reply:string,thought?:Thought|null,thinking?:boolean,working:boolean,ending?:'unfinished',stopped?:'reply'|'before'|null,again?:()=>void,retry?:()=>void,card?:ReactNode};
// A person's message the Engine queued behind the Run working now (#877), still waiting its turn.
const queuedBehind=(message:ConversationMessage)=>(message.kind==='queued'||message.kind==='sending')&&!!message.behind;
export function ConversationTurns({slug,company,record,writer,asked,details=false,live:engineLive,names=false}:{slug:string,company:string,record:ConversationRecord,writer:boolean,asked:()=>void,details?:boolean,live:EngineLive,names?:boolean}) {
 const {t,language}=useI18n(); const {c,cb}=useConversationText(); const zone=useZone();
 const {conversation,messages,pending,failed}=record;
 const clock=(at:string)=>clockOf(at,language,zone,'2-digit');
 // What a Copy under a message last said, on one polite line a screen reader reads (#1477).
 const [said,setSaid]=useState('');
 const modelCause=record.noModel?'noModel' as const:record.modelRefused?refusalCause[record.modelRefused.reason]:null;
 // A card an Agent shows while the chat is open rises in once (design-reference: card-in); those already there do not.
 const [drawnCards]=useState(()=>new Set(replyCardIds(messages)));
 // So does a message, a line or the card of an Agent Lead made (design-reference: msg-in, agentCardHTML's card-in):
 // what the Conversation held when it opened stays still, unless it was opened by the first message just sent into it.
 const drawn=arrivals(messages);
 // Each artifact's version is counted across the Conversation (#1489): how many of each came in the Agent's earlier messages.
 // The last entry counts every message drawn, for the reply still being written after them.
 const artifacts=useMemo(()=>artifactsBefore([...messages.map(message=>message.author==='agent'?message.body:''),'']),[messages]);
 const {rises}=useArrivals([...drawn,...madeArrivals(messages)],{fresh:useSentIntoNewChat(conversation.id)});
 // While the Agent works, the line under the transcript and the turn's steps follow its Run live (#646). The reply that
 // lands after live steps were drawn takes their place without rising in again, its list open if the live one was.
 // A message just sent sets the Agent working at once (#756), a typed answer to the question it waits on too.
 const working=(pending&&!record.asking)||messages.some(message=>message.kind==='sending'&&!message.ended)||!!engineLive?.working;
 // The reply's wait is measured where the Run's end is seen live (lib/waits useReplyWait, #1066).
 const newest=messages.findLast(message=>message.author==='agent'&&!isAsked(message))?.id??null;
 // The open Run's steps are its own live read's (#876), which the Conversation's view follows.
 const steps=engineLive.view;
 const landing=useLanding({working,live:steps,newest,reply:engineLive?.reply});
 // Read replies aloud (#1482): the newest reply that can be read, read as it lands while the person's switch is on.
 const readable=messages.findLast(readAloudable);
 // The newest reply whose turn has ended: the Agent is done, or a later turn has started (a message that waited its turn).
 const ended=messages.findLast((message,index)=>readAloudable(message)&&(!working||messages.slice(index+1).some(later=>!!later.turn&&later.turn!==message.turn)));
 useReadNewReplies({ended:ended?{id:ended.id,at:ended.created_at}:null,latest:readable?.id??null,working});
 // On a phone, a tap on a reply, or on a person's message, opens the row under it (design-reference-conversation/NOTES.md,
 // Phone); the keyboard reaches the row by focus, so the tap has no key of its own.
 const row=useOpenRow();
 const isOn=(index:number)=>row.open===drawn[index].element;
 // The open Run's face, on the page and in a Card's sheet alike (#184, #700): thinking until its first step, working
 // after it, done once it ended well in front of the reader. A Run waiting on its person's answer (#138) has ended for
 // the face, as the reference's has when its question card is drawn, and waits on them; one that failed or was stopped
 // shows the state the sidebar reads for it.
 // On the Engine's live read (#878) the Run waiting on its question stays the live turn that draws the card, and the face
 // waits on its person.
 const waitsOnPerson=!!engineLive&&record.asking===true;
 useReportRun(conversation.agent_id,waitsOnPerson?'ended':working?(steps&&(steps.steps.length||steps.now)?'working':'thinking'):failed||record.asking?'ended':'well');
 const live=landing.view;
 // The Run working now replies under the message it carries: the person's messages still queued behind it (#877) stay
 // under its live turn, as the reference draws a message typed mid-step, never above it (#1101, #1118). The live turn
 // is one more keyed item of the list, so no message or the turn itself is drawn again as the queue moves on.
 let liveAt=messages.length;
 while(liveAt>0&&messages[liveAt-1].author==='person'&&queuedBehind(messages[liveAt-1])) liveAt--;
 const withLiveTurn=(turns:ReactNode[])=>!working?turns:[...turns.slice(0,liveAt),<LiveTurn key={`live${live?.run??''}`} view={live} agent={conversation.agent_name} face={conversation.face} c={c} cb={cb} open={landing.open} toggled={landing.toggled} reply={engineLive?.reply} thought={engineLive?.thought} thinking={engineLive?.thinking} before={artifacts.at(-1)}>{engineLive?.card}</LiveTurn>,...turns.slice(liveAt)];
 // A question the Agent asked (#1328) is drawn from the session once its live card was, or as the chat opens: it never
 // rises in again, nor does its card.
 const rise=(index:number)=>rises(drawn[index])&&!isAsked(messages[index])&&!(messages[index].author==='agent'&&landing.landed(messages[index].id))?' msg-in':'';
 // The sender's face: the Conversation's Agent's, or the one the message itself names — a job command's answer is the
 // target Agent's, drawn with its own face (#358).
 // A file of the Conversation (#880), by its key under its message in the Engine's session.
 const fileHref=(file:{id:number,key?:string})=>`/c/${slug}/files/conversation/${conversation.id}/${file.key??''}`;
 const face=(size:number,agent?:string,name=conversation.agent_name)=><span aria-hidden="true"><AgentFace agent={agent||conversation.face} name={name} size={size}/></span>;
 return <>
  <ol className="turns" aria-label={t('conversationMessages')}>{withLiveTurn(messages.map((message,index)=>
   // A turn of a kind this screen does not draw yet (#1027: another Agent's message, the Engine's own notice) is a plain
   // line of the chat, never hidden.
   message.kind==='plain'?<li key={`plain${message.id}`} className={`note${rise(index)}`} data-author="engine" data-kind="plain"><span dir="auto">{message.body}</span></li>
   // A message to or from a profile that is no Agent of the Company (#1031: the Engine's root profile, the Company's
   // shared space, an Agent this reader is not shown) is a plain line naming that profile, never hidden.
   :message.kind&&message.kind in profileLines?<li key={`${message.kind}${message.id}`} className={`note${rise(index)}`} data-author="engine" data-kind={message.kind}><span><b><bdi>{t(profileLines[message.kind as keyof typeof profileLines],message.to||'')}</bdi></b> <bdi dir="auto">{message.body}</bdi></span></li>
   // A message another profile was sent and that did not reach it (#1031): one line naming it, the Engine's words aside.
   :message.kind==='undelivered'?<li key={`undelivered${message.id}`} className={`note${rise(index)}`} data-author="engine" data-kind="undelivered" role="status"><span><bdi>{t('teamChatUndelivered',message.to||'')}</bdi></span></li>
   // A Routine that failed says so in the team chat (#1029), in plain words, under its name; the Engine's notice is not shown.
   :message.kind==='routineFailed'?<li key={`routineFailed${message.id}`} className={`note note--icon${rise(index)}`} data-author="engine" data-kind="routineFailed"><ShellIcon name="repeat" className="note__icon"/><span><bdi dir="auto">{t('teamChatRoutineFailed',message.to||'')}</bdi></span></li>
   // The Engine's own compaction summary (#875) is the Engine's, never a person's message: a quiet line between the
   // turns, marked as the Engine's, with the words it kept of the turns it compacted.
   :message.author==='engine'?<li key={`summary${message.id}`} className={`note note--icon${rise(index)}`} data-author="engine" data-kind="summary"><ShellIcon name="spark" className="note__icon"/><span><b>{c('conversationEngineSummary')}</b>{!!message.body&&<> <bdi dir="auto">{message.body}</bdi></>}</span></li>
   :message.author==='person'?<li key={drawn[index].element} className={`turn turn--user msg${queuedBehind(message)?' is-queued':''}${message.posting?' is-sending':''}${isOn(index)?' is-on':''}${rise(index)}`} data-author="person" data-kind={message.kind} data-prompt={message.id} aria-busy={message.posting?true:undefined}>
   {/* A team chat names the Member over every message they sent (#1027); a message whose row is gone is a Member's, unnamed. */}
   {names&&<div className="sender sender--user"><bdi>{message.author_name||t('teamChatMember')}</bdi></div>}
   {!!message.body.trim()&&<Bubble className="bubble bubble--user" c={c} time={<ReaderTime at={message.created_at} className="bubble__time"/>} onClick={event=>row.tap(event,drawn[index].element)}>{message.body}</Bubble>}
   {/* A message being sent has no stored files to open yet: their names alone (#756). */}
   {!!message.files?.length&&message.kind==='sending'&&<div className="msg-files">{message.files.map(file=><span key={file.id} className="file-chip"><ShellIcon name="clip"/><bdi dir="auto">{file.name}</bdi></span>)}</div>}
   {/* A person's image on the Engine (#880) is drawn from the session that carried it to the Agent, as a thumbnail of
       itself; it has no name of its own there. */}
   {!!message.files?.length&&message.kind!=='sending'&&<div className="msg-files">{message.files.map(file=>file.key
    ?<a key={file.key} className="file-thumb" href={fileHref(file)} target="_blank" rel="noreferrer" aria-label={t('attachOpen',file.name||c('conversationImage',file.id+1))} data-file={file.key}>
      {/* eslint-disable-next-line @next/next/no-img-element -- the file's own private route, never an optimised image */}
      <img src={fileHref(file)} alt={file.name||c('conversationImage',file.id+1)} loading="lazy"/></a>
    :<a key={file.id} className="file-chip" href={fileHref(file)} target="_blank" rel="noreferrer"><ShellIcon name="clip"/><bdi dir="auto">{file.name}</bdi></a>)}</div>}
   {/* Copy under a person's message (#1477), once it is sent: their own, or in a team chat a Member's, named. */}
   {!!message.body.trim()&&!message.posting&&<MessageActions user text={message.body} c={c} say={setSaid} open={isOn(index)}
    label={names&&message.author_name?c('messageActsTheirs',message.author_name,clock(message.created_at)):c('messageActsYours',clock(message.created_at))}/>}
   {queuedBehind(message)&&<span className="queued"><ShellIcon name="clock"/>{c('conversationQueued')}</span>}
   {message.kind==='answer'&&message.failed&&<p className="note" role="status">{c('conversationAnswerNotDelivered')}</p>}
   {message.kind==='note'&&<span className="queued" data-addressed>{c('conversationAddressed',message.to||'')}</span>}
   {message.lost&&<p className="note" data-outcome="lost">{t('conversationRunLost')}</p>}
  </li>:<Fragment key={`${message.kind||'m'}${message.id}`}><li className={`turn turn--agent msg${isOn(index)?' is-on':''}${rise(index)}`} data-author="agent" data-kind={message.kind} onClick={event=>row.tap(event,drawn[index].element)}>
   <div className="sender">{readAloudable(message)?<ReplyFace reply={message.id} agent={message.face||conversation.face} name={message.author_name}/>:face(20,message.face,message.author_name)}<bdi>{message.author_name}</bdi>
    {readAloudable(message)&&<SenderReading reply={message.id}/>}
    {/* Another Agent's message or reply in a team chat, and this Agent's own message to another (#1031): the other side
        named on the sender line, as the Engine's head names it, never the head itself. */}
    {(message.kind==='fromAgent'||message.kind==='toAgent')&&message.to&&<span className="sender__to">{cb('agentMessageTo',message.to)}</span>}
    {/* A Routine's result in the team chat (#1029): the Agent's own output, named as that Routine's. */}
    {message.kind==='routine'&&message.to&&<span className="sender__to"><bdi dir="auto">{t('teamChatRoutineResult',message.to)}</bdi></span>}<ReaderTime at={message.created_at} className="sender__time"/></div>
   {/* The Turn's thinking (#1487), above its Steps, as the Engine kept it. */}
   {message.thought&&<ThinkingBlock thought={message.thought} c={c}/>}
   {!!message.steps?.list.length&&<StepsList steps={message.steps} c={c} cb={cb} opened={landing.opened(message.id)}/>}
   {/* The reply's words as Markdown (#1474), a link the Agent says still one its person can open (#1133); a long one
       folds, unless it landed while its person watched it being written. */}
   {(!!message.body||!!message.files?.length)&&<AgentBubble text={message.body} c={c} files={message.files} href={fileHref} open={landing.landed(message.id)||landing.kept(message.id)} before={artifacts[index]} agent={message.author_name}/>}
   <ReplyFiles files={message.files} missed={message.missed} href={fileHref}/>
   {/* The row under the Agent's words (#1477; group 6's): Copy, "Copy full response" when its Turn wrote them in several
       parts, and Read aloud after them in a person's own Conversation (#1482). */}
   {(!!message.body.trim()||!!message.parts?.length)&&<ReplyActions message={message} readable={writer&&readAloudable(message)} c={c} say={setSaid}
    latest={message.id===readable?.id||(message.id===newest&&!working)} open={isOn(index)} label={c('messageActsReply',message.author_name,clock(message.created_at))}/>}
   {/* A tool the Engine could not run because the Company's work sandbox is down (#398): one plain line under the reply,
       which the Conversation still gave. */}
   {message.steps?.list.some(step=>step.sandbox)&&<p className="note" role="alert" data-outcome="sandbox">{t('workSandboxNotRunning')}</p>}
   {message.cards?.map(card=>card.kind==='made'?<Fragment key={card.agent.id}><MadeCard slug={slug} agent={card.agent} fresh={rises(madeArrival(message,card.agent.id))}/>{card.agent.fresh&&<AgentMadeToast company={company} slug={slug} agent={card.agent}/>}</Fragment>
    :<ReplyCard key={`reply${card.card.id}`} card={card.card} fresh={!isAsked(message)&&!drawnCards.has(card.card.id)} chips={record.lead===true} may={record.permit}/>)}
   {/* A turn its person stopped (#1330) keeps the stop note under what it did, read from the Engine's session on every
       read; the newest one, just stopped here, takes over the line under the transcript and its Try again. */}
   {message.stopped&&<StopNote said={!!message.body.trim()} agent={message.author_name} again={writer&&index===messages.length-1&&engineLive?.ending&&engineLive.stopped?engineLive.again:undefined}/>}
   {/* A turn cut off before it replied (#1408), an Engine restart's, keeps its steps and says it was cut off under them,
       so its person reads what was done before Try again asks for it once more. */}
   {message.cut&&<CutNote agent={message.author_name} again={writer&&index===messages.length-1?engineLive?.ending&&!engineLive.stopped?engineLive.again:engineLive?.retry:undefined}/>}
  </li>{message.steps?.list.flatMap((step,at)=>step.routine?[<RoutineLine key={at} routine={step.routine} details={details} rise={rise(index)}/>]:step.card?[<CardLine key={at} slug={slug} card={step.card} rise={rise(index)}/>]:step.signIns?step.signIns.map(one=><SignInLine key={`${at}:${one.app}:${one.agent.id}`} company={company} signIn={one} rise={rise(index)}/>):[])}</Fragment>))}
  </ol>
  <p className="sr-only" aria-live="polite">{said}</p>
  {working&&!waitsOnPerson&&<WorkingLine view={live} working={record.workingFor?cb('conversationWorkingForPerson',record.workingFor):undefined} agent={conversation.agent_name} face={conversation.face} c={c} cb={cb}/>}
  {failed&&(modelCause
   // The Company has no model at all (#422), or a model error a retry cannot fix (#457): sending again cannot work, so
   // the line says its cause and where the Owner fixes it.
   ?<p className="note convo-status" role="alert" data-outcome={modelOutcome(modelCause)}><ModelLine cause={modelCause} agent={record.modelRefused?.agent??conversation.agent_name} slug={slug} owner={(record.noModel??record.modelRefused)?.owner===true} resets={record.modelRefused?.resetsAt} ranOut={record.modelRefused?.ranOut}/></p>
   // A Conversation on the Engine (#879): the reply did not finish, or none came, and Try again sends the words again.
   // A Run its person stopped (#878; design-reference: stopRun's note): it stopped mid-reply, or before it replied.
   // Once the transcript holds the stopped turn, its own note says it (#1330), and this line is not drawn twice.
   :engineLive?.ending&&engineLive.stopped?(messages.at(-1)?.stopped?null:<StopNote status said={engineLive.stopped==='reply'} agent={conversation.agent_name} again={writer?engineLive.again:undefined}/>)
   // A Run that did not finish after steps is a cut turn once the session is read again (#1408): its own note says it.
   :engineLive?.ending&&messages.at(-1)?.cut?null
   :engineLive?.ending?<p className="note convo-status" role="alert" data-outcome="unfinished">{c('conversationNotFinished')}
    {writer&&engineLive.again&&<> <button type="button" className="link-btn" onClick={engineLive.again}>{c('conversationTryAgain')}</button></>}</p>
   :<p className="note convo-status" role="alert">{t('conversationReplyFailed')}</p>)}
 </>;
}

// A reply that can be read aloud (#1482): an Agent's reply in its Engine session, with words. A stopped or cut-off turn,
// the main Agent's opening (no message of the session) and a question's card are not.
// The reply's face is awake while it is read aloud (design-reference-conversation/NOTES.md, "While it reads").
function ReplyFace({reply,agent,name}:{reply:number,agent:string,name:string}) {
 const reading=useReadingReply(reply);
 return <span aria-hidden="true"><AgentFace agent={agent} name={name} size={20} state={reading?'working':undefined}/></span>;
}
// On a phone only the newest reply shows its row, as a phone has no hover: a tap on another message opens its row, and a
// second tap or Esc closes it (design-reference-conversation/NOTES.md, Phone). A tap on a link, a button or a Step's
// summary inside the turn, or one that ends a text selection, is its own. A message is named by its drawn key.
const phone='(max-width: 767px)';
function useOpenRow() {
 const [open,setOpen]=useState<string|null>(null);
 useEffect(()=>{
  if(open===null) return;
  const close=(event:KeyboardEvent)=>{ if(event.key==='Escape') setOpen(null); };
  document.addEventListener('keydown',close); return ()=>document.removeEventListener('keydown',close);
 },[open]);
 return {open,tap:(event:MouseEvent<HTMLElement>,key:string)=>{
  if(!window.matchMedia(phone).matches||(event.target as Element).closest('a,button,summary')||window.getSelection()?.toString()) return;
  setOpen(was=>was===key?null:key);
 }};
}
// The sender line says "Reading aloud" while this reply is read (design-reference-conversation/4-voice.html: .read-tag).
function SenderReading({reply}:{reply:number}) {
 return useReadingReply(reply)?<ReadingTag/>:null;
}
// The row under a reply (#1477, #1482; design-reference-conversation: .msg-acts): Copy, then Read aloud where it works
// (a person's own Conversation, a reply with words to speak). It shows in full on the newest reply and while it reads.
function ReplyActions({message,readable,...row}:{message:ConversationMessage,readable:boolean,c:(key:string,...values:unknown[])=>string,say:(words:string)=>void,latest:boolean,open:boolean,label:string}) {
 const reading=useReadingReply(message.id);
 return <MessageActions text={message.body} parts={message.parts} reading={reading} {...row}>{readable&&<ReadAloudButton reply={message.id} at={message.created_at}/>}</MessageActions>;
}

// A Run its person stopped (#878; design-reference: stopRun's note): it stopped mid-reply, or before it replied, and
// Try again sends the person's message again. Under the transcript while the Run's end is seen live (`status`), and in
// the stopped turn itself once the Engine's session holds it (#1330).
function StopNote({said,agent,again,status=false}:{said:boolean,agent:string,again?:()=>void,status?:boolean}) {
 const {c,cb}=useConversationText();
 return <p className={`note note--icon${status?' convo-status':''}`} role={status?'status':undefined} data-outcome="stopped"><ShellIcon name="stop" className="note__icon"/><span>{cb(said?'conversationStoppedMidReply':'conversationStoppedBefore',agent)}
  {again&&<> <button type="button" className="link-btn" onClick={again}>{c('conversationTryAgain')}</button></>}</span></p>;
}

// A turn cut off before it replied (#1408): it ended with steps and no reply, as when its Engine restarted, and Try again
// sends the person's message again. Its words are a stopped turn's, in its own form.
function CutNote({agent,again}:{agent:string,again?:()=>void}) {
 const {c,cb}=useConversationText();
 return <p className="note note--icon" data-outcome="cut"><ShellIcon name="alert" className="note__icon"/><span>{cb('conversationCutOff',agent)}
  {again&&<> <button type="button" className="link-btn" onClick={again}>{c('conversationTryAgain')}</button></>}</span></p>;
}

// What goes under the messages (design-reference: composerHTML): the composer for a person who may write, whose stop
// square stops the open run for the person who started it, or a Manager or Owner; the view-only line for a Viewer. The
// Conversation's own page adds its usage line; a Card's sheet draws none. While the record is still on its way (#172) it
// already takes a message, with no stop square, and keeps the usage line's place.
// A message sent is drawn in the transcript at once (`sending`, #756), so the box lets it go as it is sent and takes it
// back if the send is refused.
// A Conversation whose messages are the Engine's steers its open Run through `steer` (#878): its stop square stops the
// Run the page follows, and while the Run waits on a question the person's typed words answer it (`answer`) rather than
// start another Run; a refused answer stays in the box.
const sentBefore=(messages:readonly ConversationMessage[])=>messages.filter(message=>message.author==='person'&&message.body.trim()).map(message=>message.body).reverse();
export type Steer={stop?:()=>Promise<string|null>,answer?:(text:string)=>Promise<string|null>};
export function ConversationComposer({company,conversation,record,writer,asked,sending,box,usage,sent,steer}:{company:string,conversation:ThreadConversation,record:ConversationRecord|null,writer:boolean,asked:()=>void,sending?:Send,box?:Ref<MessageBoxHandle>,usage:boolean,sent?:()=>void,steer?:Steer}) {
 const {t,language}=useI18n(); const {c}=useConversationText();
 // A Run waiting on its person's answer is not working (#138): the box keeps its send arrow, as the reference's does.
 const working=record?.asking?null:record?.working; const canStop=record?.canStop;
 const count=(value:number)=>new Intl.NumberFormat(localeFor(language)).format(value);
 // What the person sent in this Conversation, the newest first, for Up in the empty box (#1468, A10): Hermes Desktop
 // reads it from the session's own messages each time (composer-input-history.ts), and so does this, from the record.
 const messages=record?.messages; const history=useMemo(()=>sentBefore(messages??[]),[messages]);
 return <>
  {writer?<MessageBox key={conversation.id} draft={conversation.id} ref={box} history={history} placeholder={t('writeTo',conversation.agent_name)} voice={conversation.agent_id?{company,agent:conversation.agent_id}:undefined} to={conversation.agent_id} stop={steer?.stop?{label:c('conversationStop',conversation.agent_name),run:steer.stop}:working&&canStop?{label:c('conversationStop',conversation.agent_name),run:async()=>{
   const failure=await postMessage({company,conversation:conversation.id,intent:'stop'});
   if(!failure) asked();
   return failure;
  }}:undefined} drawn={!!sending&&!steer?.answer} send={async(message,sendKey,files)=>{
   if(steer?.answer&&!files.length) return await steer.answer(message);
   const settled=sending?.(sendKey,message,files);
   const {failure,answer}=files.length?await postMessageWithFilesAnswer({company,conversation:conversation.id,message,sendKey},files):await postMessageAnswer({company,conversation:conversation.id,message,sendKey});
   settled?.(failure,answer);
   if(!failure) { asked(); sent?.(); }
   return failure;
  }}/>:<p className="ro-line" role="note"><ShellIcon name="eye"/><span>{t('viewOnly')}</span></p>}
  {usage&&(record?.usage?<p className="chat-usage" data-usage>{t(...counted('conversationUsage',record.usage.input+record.usage.output,count(record.usage.input+record.usage.output),count(record.usage.input),count(record.usage.output)))}</p>
   :<p className="chat-usage" aria-hidden="true">{'\u00a0'}</p>)}
 </>;
}

// Under a reply in which the Agent made a Routine (#205; design-reference: routineFromChat's note): its name and when it
// runs, and the way to it in the details beside the chat (design-reference: showRoutines).
// The schedule is in words as the Routine's row has it (lib/routine-schedule.mjs), in the interface's language.
function RoutineLine({routine,details,rise}:{routine:{name:string,schedule:string},details:boolean,rise:string}) {
 const {t}=useI18n();
 const schedule=scheduleLabel(t,{expr:formOf(routine.schedule)?routine.schedule:null,display:routine.schedule});
 return <li className={`note note--icon${rise}`} data-kind="routine"><ShellIcon name="repeat" className="note__icon"/><span><bdi>{t('chatRoutineMade',routine.name,schedule)}</bdi></span>
  {details&&<button type="button" className="link-btn note__link" onClick={showRoutines}>{t('chatRoutineSee')}</button>}</li>;
}

// Under a reply in which the Agent made a Card with the Engine's own Kanban tool (spec #831, #844; design-reference:
// the chat's note with the board icon): the Card's Agent and title, and the way to the Card over the board. It is drawn
// from the step the Engine reported for the call, so gtmworks keeps nothing for it, and no Handover row is made.
function CardLine({slug,card,rise}:{slug:string,card:RunStepCard,rise:string}) {
 const {cb,c}=useConversationText();
 return <li className={`note note--icon${rise}`} data-kind="card"><ShellIcon name="board" className="note__icon"/>
  <span><bdi>{card.agent?cb('chatCardMade',card.agent.name):c('chatCardMadeAlone')}</bdi> · <bdi dir="auto">{card.title}</bdi></span>
  <Link className="link-btn note__link" href={`/c/${slug}/work/board?card=${encodeURIComponent(card.id)}`}>{c('chatCardOpen')}</Link></li>;
}

// Under a reply in which the main Agent gave an Agent an App with a browser sign-in (#1135, spec #1124): the App waits
// for the Administrator's own sign-in for that Agent, started here with the same sign-in as Settings, Apps and an Agent's
// Connected tools (app/app-sign-in.ts), so the App is connected without leaving the Conversation. /api/company-apps
// checks the Owner again and logs the connect. Drawn from the step the Engine reported for the call; gtmworks keeps
// nothing for it, so a reply read again offers it again, and a second sign-in of a connected App only renews it.
function SignInLine({company,signIn,rise}:{company:string,signIn:RunStepSignIn,rise:string}) {
 const {t}=useI18n(); const {cb,c}=useConversationText(); const openSheet=useAppsSheet(); const reader=useAppsReader(company);
 const [state,setState]=useState<'waiting'|'connecting'|'connected'>('waiting'); const [error,setError]=useState('');
 const name=appByKey(signIn.app)?.name??signIn.app;
 const signInNow=async()=>{
  if(state!=='waiting') return;
  setError(''); setState('connecting');
  const result=await signInToApp({company,agent:signIn.agent.id,app:signIn.app,openApp:key=>openSheet?.(null,key,signIn.agent.id)});
  if('state' in result&&result.state==='connected') { setState('connected'); void appsChanged(reader); return; }
  setState('waiting');
  if('error' in result) setError(result.error);
 };
 return <li className={`note note--icon${rise}`} data-kind="sign-in"><ShellIcon name={state==='connected'?'check':'plug'} className="note__icon"/>
  <span>{cb(state==='connected'?'chatAppSignedIn':'chatAppSignIn',name,signIn.agent.name)}</span>
  {state!=='connected'&&<button type="button" className="link-btn note__link" aria-disabled={state==='connecting'} onClick={()=>void signInNow()}>{state==='connecting'?t('connectConnecting'):c('chatAppSignInDo')}</button>}
  {error&&<span className="note__error" role="alert">{t(error)}</span>}</li>;
}

// The tool calls the Engine reported for the reply's Run (#141; design-reference: stepsHTML, toggle-steps) are drawn by
// StepsList (app/run-steps.tsx).
