'use client';
// The Agent's thinking in a Turn (#1487; design-reference-conversation/5-reading-a-reply.html: the thinking line), drawn
// above its Steps: "Thinking" with its newest three lines rolling in, faint, while the model reasons; then one fold,
// "Thought for 12s", that opens to the whole text. A finished block opens or stays folded as its person last left one
// (lib/thinking-fold.ts) when it is first drawn; a press here folds or opens this one alone and is their preference for
// the blocks drawn from then on, so reading one never opens or folds the others around it.
import { useId, useState, useSyncExternalStore } from 'react';
import { ShellIcon } from '@/components/shell-icon';
import { thoughtLabel } from '@/lib/thinking-label.mjs';
import { keepThinkingOpen, useThinkingOpen } from '@/lib/thinking-fold';
import type { Thought } from '@/lib/conversations';
import type { StepsText } from '@/app/run-steps';

const noChange=()=>()=>{};

export function ThinkingBlock({thought,live=false,c}:{thought:Thought,live?:boolean,c:StepsText}) {
 const body=useId();
 const preferred=useThinkingOpen();
 // The preference as this block was first drawn in the browser (the server knows none), then this block's own presses.
 const drawn=useSyncExternalStore(noChange,()=>true,()=>false);
 const [shown,setShown]=useState<boolean|null>(null);
 if(shown===null&&drawn) setShown(preferred);
 const open=shown??preferred;
 if(!thought.text.trim()) return null;
 if(live) return <div className="think" data-thinking="live">
  <p className="think__live"><ShellIcon name="thought"/><span>{c('activityThinking')}</span></p>
  <div className="think__body think__body--live" aria-hidden="true"><span>{thought.text}</span></div>
 </div>;
 return <div className="think" data-thinking="done">
  <button type="button" className="steps__toggle" aria-expanded={open} aria-controls={body} onClick={()=>{ setShown(!open); keepThinkingOpen(!open); }}>
   <ShellIcon name="thought"/><span>{c(...thoughtLabel(thought.ms))}</span><ShellIcon name="chevronDown" className="chev"/>
  </button>
  <div className="think__body" id={body} hidden={!open} dir="auto">{thought.text}</div>
 </div>;
}
