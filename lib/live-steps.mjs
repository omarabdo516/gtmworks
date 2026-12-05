// The steps of a Run while it works (#646), as the page draws them: the Engine's tool calls, read as they happen through
// the engine contract (`steps`), folded into what the reader sees at each moment. A line is the whole view, never a
// change to one, so a reader who comes in late or reads again is drawn the same: the Run, its calls that ended (done or
// failed) in the Engine's order, and the call it is making now (null between calls and after the last one, when the
// Agent writes the reply). The last line says how the read ended. gtmworks keeps none of it (ADR 0017): once the reply
// is in, the session's turn is the record of the Run's steps (#346).

// shortcut: a Run past 200 calls shows its first 200 live; upgrade if Runs grow so long.
export const mostLiveSteps=200;

// `label`: Hermes's own label of the call, when it sent one (#1329); the tool and its preview stay, as the raw detail.
/** @typedef {{call:string|null,tool:string,preview:string|null,state:'started'|'done'|'failed',label?:string}} StepEvent */
/** @typedef {{call:string,tool:string,preview:string|null,state:'started'|'done'|'failed',label?:string}} LiveCall */
/** @typedef {{run:string,steps:{tool:string,preview:string|null,state:'done'|'failed',label?:string}[],now:{tool:string,preview:string|null,label?:string}|null}} LiveView */
// A Conversation's Run (#879) ends with how it went (lib/run-outcome.mjs): did not finish, and why, when it did not.
// `paused`: the Run's events ended at once because it waits behind a turn the Engine lost in a restart (#1407).
/** @typedef {LiveView|{end:'ended'|'closed'|'gone'|'unreachable'|'none',run?:string,paused?:true}|import('./run-outcome.mjs').RunEnd&{run?:string,row?:number,dropped?:string[]}} LiveLine */
/** @typedef {{delta:string}} LiveDelta */
// A turn the Engine lost in a restart holds the Conversation back (#1407, lib/paused-turn.mjs): that turn's Run.
/** @typedef {{heldBy:{run:string}}} LiveHeld */

// One call starting is added once (a replay sends it again); one ending marks the call of its id, or, when the Engine
// gave the call none, the oldest open call of its tool among those it gave none either (known by their start's number,
// `#<seq>`, which no id of the Engine's holds). An end with no call it belongs to changes nothing.
/** @param {LiveCall[]} calls @param {StepEvent} step @returns {LiveCall[]} */
export function withStep(calls,step) {
 if(step.state==='started') {
  if(step.call===null||calls.some(call=>call.call===step.call)||calls.length>=mostLiveSteps) return calls;
  return [...calls,{call:step.call,tool:step.tool,preview:step.preview,state:'started',...(step.label?{label:step.label}:{})}];
 }
 const at=step.call!==null?calls.findIndex(call=>call.call===step.call&&call.state==='started'):calls.findIndex(call=>call.state==='started'&&call.tool===step.tool&&call.call.startsWith('#'));
 if(at<0) return calls;
 return calls.map((call,index)=>index===at?{...call,state:step.state}:call);
}

// The call made now is the latest one still open; several open at once show the one started last.
/** @param {string} run @param {LiveCall[]} calls @returns {LiveView} */
export function liveView(run,calls) {
 const open=calls.findLast(call=>call.state==='started');
 const labelled=(/** @type {{label?:string}} */ call)=>call.label?{label:call.label}:{};
 return {run,steps:calls.flatMap(call=>call.state==='started'?[]:[{tool:call.tool,preview:call.preview,state:call.state,...labelled(call)}]),
  now:open?{tool:open.tool,preview:open.preview,...labelled(open)}:null};
}

// The lines for one Run: its view at once (nothing made yet), then again each time a call starts or ends, and its end.
// Older calls the Engine no longer has are gone from the view; the rest is still drawn.
// With `reply` (#876, a Conversation whose messages are the Engine's), each piece of the reply as it is written is a line
// of its own between them, `{delta}`, which the reader adds to the words it shows; gtmworks keeps none of it.
/** @param {string} run @param {AsyncIterable<import('./engine.mjs').RunEvent>} events @param {{reply?:boolean}} [options] @returns {AsyncGenerator<LiveLine|LiveDelta>} */
export async function* liveLines(run,events,{reply=false}={}) {
 let calls=/** @type {LiveCall[]} */([]);
 yield liveView(run,calls);
 for await(const event of events) {
  if('end' in event) { yield {end:event.end,...('paused' in event&&event.paused?{paused:/** @type {const} */(true)}:{})}; return; }
  if(reply&&'delta' in event) { yield {delta:event.delta}; continue; }
  if(!('step' in event)) continue;
  const next=withStep(calls,event.step);
  if(next!==calls) { calls=next; yield liveView(run,calls); }
 }
 yield {end:'closed'};
}
