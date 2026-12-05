'use client';
// The tool calls the Engine reported for a reply's Run (#141; design-reference: stepsHTML, toggle-steps): how many and
// how long, on a button that opens and closes their list, one line per call and whether it ended ("Done") or failed
// ("Skipped", the reference's other state). A call reads as Hermes's own label of it where Hermes gave one (#1329), and
// pressing it shows the raw detail beneath: the tool's name and the Engine's preview, the line a call with no label reads
// as. Opened, the lines rise one after another and each check draws itself, only for a moment after opening (`is-just`).
// Drawn by a Conversation, which supplies the words of its own catalogue; Hermes's labels are its own words, never in it.
import { useEffect, useId, useState, type CSSProperties, type ReactNode } from 'react';
import { ShellIcon } from '@/components/shell-icon';
import { counted } from '@/lib/i18n.mjs';
import type { RunSteps } from '@/lib/conversations';

export type StepsText=(key:string,...values:unknown[])=>string;
export type StepsBidiText=(key:string,...values:ReactNode[])=>ReactNode[];
// Hermes's tool search (#1453; v0.23.0 tools/tool_labels.py _bridge_labels): its two tools that find the tools a Run may
// call and read their details are named in words, live and once the reply is in, never by their names.
const bridgeWords:Record<string,string>={tool_search:'stepSearchingTools',tool_describe:'stepReadingTools'};
const stepName=(tool:string,c:StepsText)=>bridgeWords[tool]?c(bridgeWords[tool]):tool;
const justFor=700;
// A call as the Engine names it: the tool, and its preview after it.
export const rawLine=(step:{tool:string,preview:string|null},c:StepsText,cb:StepsBidiText):ReactNode[]=>
 step.preview?cb('stepLine',stepName(step.tool,c),step.preview):[<bdi key="tool">{stepName(step.tool,c)}</bdi>];

function StepLabel({step,c,cb}:{step:RunSteps['list'][number],c:StepsText,cb:StepsBidiText}) {
 const detail=useId(); const [open,setOpen]=useState(false);
 if(!step.label) return <span className="step__label">{rawLine(step,c,cb)}</span>;
 return <span className="step__label">
  <button type="button" className="step__open" aria-expanded={open} aria-controls={detail} onClick={()=>setOpen(!open)}><bdi>{step.label}</bdi></button>
  <span className="step__raw" id={detail} hidden={!open}>{rawLine(step,c,cb)}</span>
 </span>;
}

// `opened`: drawn open, as the live list it takes the place of was (#646); `toggled` hears each press.
export function StepsList({steps,c,cb,opened=false,toggled}:{steps:RunSteps,c:StepsText,cb:StepsBidiText,opened?:boolean,toggled?:(open:boolean)=>void}) {
 const list=useId();
 const [open,setOpen]=useState(opened); const [openedAt,setOpenedAt]=useState<number|null>(null);
 useEffect(()=>{ if(openedAt===null) return; const timer=setTimeout(()=>setOpenedAt(null),justFor); return ()=>clearTimeout(timer); },[openedAt]);
 const count=steps.list.length;
 // Each count takes its number's form (#1415): Egyptian Arabic's plural for three to ten (أدوات, دقايق, ثواني) and the
 // singular otherwise, as the reference does up to ten; English's plural from two.
 const used=c(...counted('stepsUsed',count));
 const minutes=Math.floor((steps.seconds??0)/60); const seconds=(steps.seconds??0)%60;
 const secondsText=c(...counted('stepsSeconds',seconds)); const minutesText=c(...counted('stepsMinutes',minutes));
 const took=steps.seconds===null?null:!minutes?secondsText:seconds?c('stepsMinutesSeconds',minutesText,secondsText):minutesText;
 return <div className="steps">
  <button type="button" className="steps__toggle" aria-expanded={open} aria-controls={list} onClick={()=>{ setOpen(!open); setOpenedAt(open?null:Date.now()); toggled?.(!open); }}>
   <span>{took?c('stepsUsedTook',used,took):used}</span><ShellIcon name="chevronDown" className="chev"/>
  </button>
  <ol className={`steps__list${open&&openedAt!==null?' is-just':''}`} id={list} hidden={!open}>{steps.list.map((step,index)=>
   <li key={index} className={`step step--${step.state==='failed'?'skipped':step.state}`} style={{'--i':index} as CSSProperties}><span className="step__dot" aria-hidden="true"/>
    <StepLabel step={step} c={c} cb={cb}/>
    {step.state!=='started'&&<span className="step__state">{step.state==='done'?<><ShellIcon name="check" className="step__ck"/>{c('stepDone')}</>:c('stepSkipped')}</span>}</li>)}</ol>
 </div>;
}
