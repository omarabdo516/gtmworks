'use client';
// While an Agent works, its reader sees what it is doing, step by step (#646; design-reference: syncActivityKey, the live
// activity line, and stepsHTML): the line under the transcript names the Agent and the step it is on now, and the steps
// it finished in this Run fill the turn's steps list (app/run-steps.tsx) before the reply lands. Both come from the open
// Run's tool calls as the Engine streams them, a Conversation's from its own live read (app/api/conversation-live), with
// the words of its own catalogue. Before the Run's first view the line reads "Thinking" (#756), and it never falls
// back to another line (#763, vault decision 0071): a stream that ends, cannot be read or no longer knows the Run keeps
// what the line shows until the reply is drawn.
import { useState, type ReactNode } from 'react';
import { AgentFace } from '@/components/agent-face';
import { useAgentState } from '@/app/sidebar-live';
import { StepsList, stepName, type StepsBidiText, type StepsText } from '@/app/run-steps';
import type { LiveView } from '@/lib/live-steps.mjs';
import { anyAgent, takeFileTags } from '@/lib/media-tags.mjs';
import { AgentBubble } from '@/app/agent-reply';
import { ThinkingBlock } from '@/app/thinking-block';
import type { Thought } from '@/lib/conversations';

// The Run's view while the place it works in waits on it, null while there is none to draw: nothing works, or no Run has
// reached the Engine yet, which the line reads as "Thinking" (#756). A view stays drawn once its Run's events end
// (`ended`), and also when the stream is cut, refused or never answers, until the reply lands (#763).
export type LiveRun=LiveView&{ended?:true};

// The reply that lands after live steps were drawn takes their place (#646): the turn it is drawn in does not rise in
// again, and its list is drawn open if the person opened the live one. `newest` is the newest reply now. A Run whose
// events ended is over once a newer reply lands, so its view is no longer drawn, though the place may still wait on a
// next Run (a queued turn, or the next Agent a message called) that is not read yet; a Run still streaming is never
// taken for over, whatever else the place draws meanwhile. Whether the live list is open is kept here, per Run, so a
// read again of the same Run draws it as it was. Kept as state from the render before, as React keeps it.
// A reply the person watched being written (`reply`, its words so far), steps or none, stays open once it lands, so it does
// not fold away under them (#1474): `kept` names it.
export function useLanding<Id>({working,live,newest,reply}:{working:boolean,live:LiveRun|null,newest:Id|null,reply?:string}) {
 const [writing,setWriting]=useState(false); const [kept,setKept]=useState<Id|null>(null);
 if(working&&!!reply&&!writing) setWriting(true);
 if(!working&&writing) { setWriting(false); setKept(newest); }
 const [shown,setShown]=useState<string|null>(null); const [landed,setLanded]=useState<{id:Id|null,open:boolean}>({id:null,open:false});
 const [openRun,setOpenRun]=useState<string|null>(null);
 const [ended,setEnded]=useState<{run:string,newest:Id|null}|null>(null);
 if(live?.ended&&ended?.run!==live.run) setEnded({run:live.run,newest});
 const over=!!live?.ended&&ended?.run===live.run&&ended.newest!==newest;
 if(working&&!over&&!!live?.steps.length&&shown!==live.run) setShown(live.run);
 if((!working||over)&&shown!==null) { setShown(null); setLanded({id:newest,open:openRun===shown}); }
 const run=live?.run??null;
 return {view:over?null:live,open:run!==null&&openRun===run,toggled:(open:boolean)=>setOpenRun(open?run:null),
  landed:(id:Id)=>landed.id!==null&&id===landed.id,kept:(id:Id)=>kept!==null&&id===kept,opened:(id:Id)=>landed.id!==null&&id===landed.id&&landed.open};
}

// The line under the transcript while an Agent works: the live line, "Thinking" while no Run's view is drawn yet (#756).
// One element across them, so the first view read does not rise in over "Thinking". A turn that waits behind another
// person's Run says whom the Agent works for (`working`), after the line.
const beforeTheRun:LiveView={run:'',steps:[],now:null};
export function WorkingLine({view,writing,working,agent,face,c,cb}:{view:LiveView|null,writing?:boolean,working?:ReactNode,agent:string,face:string,c:StepsText,cb:StepsBidiText}) {
 return <ActivityLine view={view??beforeTheRun} writing={writing} working={working} agent={agent} face={face} c={c} cb={cb}/>;
}

// The live line (design-reference: .activity): the working dot, the Agent's face and name, then its step now: the tool
// and the Engine's preview as the steps list reads them, "Writing the reply" between calls and after the last one, and
// "Thinking" before the first. Each new step rises in and breathes (`is-swap`); the first does not rise.
function ActivityLine({view,writing,working,agent,face,c,cb}:{view:LiveView,writing?:boolean,working?:ReactNode,agent:string,face:string,c:StepsText,cb:StepsBidiText}) {
 const now=view.now;
 const said=now?(now.preview?cb('stepLine',stepName(now.tool,c),now.preview):[<bdi key="tool">{stepName(now.tool,c)}</bdi>]):[c(view.steps.length||writing?'activityWriting':'activityThinking')];
 const key=now?`${view.steps.length}:${now.tool}:${now.preview??''}`:`${view.steps.length}:none`;
 const [first]=useState(key);
 return <p className="activity convo-status" role="status" aria-live="polite" data-live>
  <span className="dot dot--working" aria-hidden="true"/><span aria-hidden="true"><AgentFace agent={face} size={16}/></span>
  <bdi className="activity__who">{agent}</bdi><span key={key} className={`activity__t shimmer${key!==first?' is-swap':''}`}>{said}…</span>
  {working&&<span className="activity__for">{working}</span>}
 </p>;
}

// The Agent's turn while it works, from the moment the person sent (#694): its sender line, and once a step ended the
// steps it finished so far (`view`, null until the Run's live read answers), in the list the reply will carry, open as
// the person left it for this Run (`open`, `toggled`). `reply` (#876): the reply's words so far, as the model writes them.
// `children`: what the Run waits on its person for, drawn under its words (#878: a question or a request to act).
// `thought` (#1487): a socket Turn's thinking so far, above its Steps, live while the model reasons now (`thinking`).
export function LiveTurn({view,agent,face,c,cb,open,toggled,reply,thought,thinking=false,before,children}:{view:LiveView|null,agent:string,face:string,c:StepsText,cb:StepsBidiText,open:boolean,toggled:(open:boolean)=>void,reply?:string,thought?:Thought|null,thinking?:boolean,before?:Map<string,number>,children?:ReactNode}) {
 // Its face is 24px and alive, in the state the chat's head and the sidebar show (#700): thinking until the Run's first
 // step, working after it. Past replies are 20px and still.
 const state=useAgentState(face,'working');
 // A MEDIA line (ADR 0028) names a file, listed under the reply once it lands (#880): it is never shown as words, nor
 // is a bare path in an Agent's work folder (#1319). The page holds no profile, and this view serves nothing, so a path
 // in any Agent's work folder is hidden here.
 const written=reply?takeFileTags(reply,anyAgent).body:'';
 return <li className="turn turn--agent msg" data-author="agent" data-live>
  <div className="sender"><span aria-hidden="true"><AgentFace agent={face} size={24} state={state} live/></span><bdi>{agent}</bdi></div>
  {thought&&<ThinkingBlock thought={thought} live={thinking} c={c}/>}
  {!!view?.steps.length&&<StepsList steps={{list:view.steps,seconds:null}} c={c} cb={cb} opened={open} toggled={toggled}/>}
  {/* Drawn as Markdown as it is written (#1474), never folded while it is. */}
  {!!written&&<AgentBubble text={written} c={c} writing before={before}/>}
  {children}
 </li>;
}
