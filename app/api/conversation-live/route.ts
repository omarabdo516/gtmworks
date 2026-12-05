import { NextRequest, NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';
import { agentEngine, companyEngine, turnEnded, turnRows } from '@/lib/engine/handle.mjs';
import { routeAllowed } from '@/lib/route-permissions.mjs';
import { liveLines, type LiveDelta, type LiveHeld, type LiveLine, type LiveThought } from '@/lib/live-steps.mjs';
import { runEnd, type RunEnd } from '@/lib/run-outcome.mjs';
import { ranOutAccounts } from '@/lib/ran-out-accounts.mjs';
import { placedName, readProviderNames } from '@/lib/provider-names.mjs';
import { conversationLines, turnLines, type LiveAskingLine } from '@/lib/conversation-live.mjs';
import { turnsOnSocket } from '@/lib/conversation-start.mjs';
import { logFallbackMove } from '@/lib/fallback-model.mjs';
import { createClient } from '@supabase/supabase-js';
import { supabaseConfig } from '@/lib/supabase-config';
import { logActionFailure } from '@/lib/diagnostics.mjs';
import type { PermissionChoice } from '@/lib/engine.mjs';
import { adoptMadeAgents, type LiveMade } from '@/lib/made-agents.mjs';
import { connectionsTool, noteToolSignIns } from '@/lib/company-apps.mjs';
import { adoptAgentActs, agentRemovalTool, madeAgentTool, agentSettingTool, giveAppsTool } from '@/lib/agent-acts.mjs';
import { isUuid } from '@/lib/uuid.mjs';
import { pausedTurn } from '@/lib/paused-turn.mjs';

// The open Run of a Conversation whose messages are the Engine's, as it happens (#876): gtmworks's web server follows the
// Run's event stream on the Engine and relays it to the Conversation's own person, one JSON line each, as it carries the
// Screen's stream (ADR 0011: no browser reaches the Engine or holds its key). A view line is the Run's steps so far and
// the call it makes now; a `{delta}` line is the next words of the reply as the model writes them; the last line says
// how it ended, and why when it did not finish (#879). Once the Run's end is seen, or the Engine no longer knows the Run,
// the row no longer holds it (end_conversation_run). Nothing of it is kept.
// Between them (#878), what the Run waits on its person for, a question or a request to act, with the choices of the
// request this person's Role may send (permission_choices: "Always allow" for an Owner and a Manager only), and how it
// settled (lib/conversation-live.mjs).
// A turn the Engine lost in a restart (#1407, lib/paused-turn.mjs) is the Run followed, or holds it back: `{heldBy}` names
// that turn's Run, the read ends, and the page offers its Discard. The row keeps every Run it holds, since the Engine
// runs the ones behind it once the lost one is discarded.
type Line=LiveLine|LiveDelta|LiveThought|LiveAskingLine|LiveMade|LiveHeld;
type Database=Awaited<ReturnType<typeof supabase>>;
type Engine=Extract<Awaited<ReturnType<typeof agentEngine>>,{state:'found'}>['engine'];
// no-transform: the server's compression would hold the lines back until enough of them came.
const headers={'Content-Type':'application/x-ndjson; charset=utf-8','Cache-Control':'no-store, no-transform','X-Accel-Buffering':'no'};
const refuse=(error:string,status:number)=>NextResponse.json({error},{status,headers:{'Cache-Control':'no-store'}});
const encoder=new TextEncoder();
const line=(value:Line)=>encoder.encode(`${JSON.stringify(value)}\n`);
const only=(value:Line)=>new Response(line(value),{headers});
// The server's own client, for what only the server writes: the Fallback model's log line and the Agents the main Agent made.
const service=()=>createClient(supabaseConfig.url,process.env.SUPABASE_SERVICE_ROLE_KEY!,{auth:{persistSession:false,autoRefreshToken:false}});

export async function GET(request:NextRequest) {
 try {
  const db=await supabase(); const {data:{user}}=await db.auth.getUser();
  if(!user) return refuse('conversationNotFound',401);
  const params=request.nextUrl.searchParams;
  const company=params.get('company'); const conversation=params.get('conversation');
  // The open card a reader that comes back still draws (#878), checked against the Run's record on its first read.
  const heldKind=params.get('held'); const heldId=params.get('heldId');
  const held=(heldKind==='question'||heldKind==='permission')&&heldId&&/^[\w@-]{1,120}$/.test(heldId)?{kind:heldKind,id:heldId} as const:null;
  if(!isUuid(company)||!isUuid(conversation)) return refuse('conversationFailed',400);
  if(!await routeAllowed(db,'app/api/conversation-live/route.ts','GET',company,user.id)) return refuse('conversationNotAllowed',403);
  // Only the Conversation's own person: the row is read with their session and named as theirs.
  const {data:found}=await db.from('conversations').select('id,agent_id,open_runs,unseen_run,hermes_session_id').eq('id',conversation).eq('company_id',company).eq('person_id',user.id).maybeSingle<{id:string,agent_id:string|null,open_runs:string[]|null,unseen_run:string|null,hermes_session_id:string|null}>();
  if(!found) return refuse('conversationNotFound',404);
  if(!found.agent_id) return only({end:'none'});
  const onSocket=await turnsOnSocket(db,company);
  const target=await agentEngine(db,{company,agent:found.agent_id,presence:true});
  if(target.state==='missing'||target.state==='profileMissing') return refuse('conversationNotFound',404);
  // A Company whose Conversations run their Turns on the Engine's socket (#1473, ADR 0046): the open Turn is read from the
  // socket gtmworks holds in this process (lib/engine/turns.mjs), never from the Engine and never by the page itself.
  // A Run its row still holds, started before the switch was turned on, is followed as a Run until it ends.
  if(onSocket&&!found.open_runs?.length&&!found.unseen_run) return turnStream(request,db,{company,conversation,person:user.id,session:found.hermes_session_id,
   ...(target.state==='found'?{engine:target.engine,main:target.agent.main===true}:{})});
  // The oldest open Run first: the Engine runs a session's Runs in the order they were started.
  // A Run that did not finish while nobody had the Conversation open, which the worker let go of (#882), is told next.
  const run=found.open_runs?.[0]??found.unseen_run;
  if(!run) return only({end:'none'});
  if(target.state!=='found') return only({end:'unreachable'});
  const engine=target.engine;
  // How the Run ended is the Run's own record (#879). A person who comes back after it ended is told so at once, and
  // its reply is the session's, read next; a Run the Engine no longer knows is let go the same way.
 // A Run that ran out of every account it could use names the accounts that ran out of its provider (#731): the one the
 // Run named (the model chosen for the Conversation, #158), else its Agent's own,
 // as Settings › Providers names them, read from the Engine's credential pool now; one that cannot be read names none.
 const named=async(end:RunEnd|null,chosen?:{provider:string}|null):Promise<RunEnd|null>=>{
  if(!end||end.end!=='ended'||end.cause!=='access') return end;
  try {
   const whole=await companyEngine(company); if(!whole) return end;
   const out=await ranOutAccounts(whole,target.agent.profile);
   const provider=chosen?.provider??out.ownProvider;
   const rows=out.accounts.filter(row=>!provider||row.provider===provider).sort((a,b)=>a.provider.localeCompare(b.provider)||a.place-b.place);
   if(!rows.length) return end;
   const names=await readProviderNames(db,company);
   return {...end,ranOut:rows.map(row=>placedName(names,row.provider,row.account,row.place))};
  } catch { return end; }
 };
 // A Run the Company's Fallback model answered is logged in Activity once (#644), as the server, which alone writes it;
 // the worker's pass over held Runs logs one nobody watched, and the database keeps the first.
 const logged=async(read:Awaited<ReturnType<typeof engine.runs.read>>)=>{
  if(read.state!=='completed') return;
  await logFallbackMove(service(),{company,run,result:read,engine:{models:()=>engine.models.read(),fallbackChain:()=>engine.models.fallbackChain()}});
 };
 // The end as this route tells it names its Run (#1101), so the page lets go of the message that Run carried.
 type Told=RunEnd&{run?:string};
 const told=async():Promise<Told|LiveHeld|null>=>{
  try {
   const read=await engine.runs.read(run);
   const heldBy=await pausedTurn(engine,{run,read,session:found.hermes_session_id});
   if(heldBy) return {heldBy};
   const end=runEnd(read); if(end) await logged(read); const settled=await named(end,read.chosen); return settled?{...settled,run}:settled;
  } catch { return null; }
 };
  // The main Agent's tool made an Agent (#885): the profiles this Conversation's own calls of the tool made, which the
  // Company's list lacks, are added naming this reader as the Owner whose ask it was (the database names them only while
  // the reader is an active Owner), when the tool's call ends in the Run's events and again when a Run of the main Agent
  // ends, since a Run that ended before this read began is never followed. A `{made}` line tells the page, which draws itself again so the
  // sidebar and the Agents list show the new Agent (lib/made-agents.mjs). The team tools' acts of this session are written
  // into the Activity log with this reader's name at the same moments (#1134, lib/agent-acts.mjs). An Agent the removal
  // tool removed (#1136) has its row and its Conversations removed there too, and the same line names it, so the page
  // draws itself again without it in the sidebar and the Agents list.
  const session=found.hermes_session_id;
  const {adopted,signIns}=sessionHooks(db,{company,conversation,person:user.id,engine,session,run});
  const main=target.agent.main===true;
  const settled=await told();
  // The lost turn may have made or changed Agents before the restart cut it (#885, #1134): what its session holds is
  // adopted as a Run's end would, since Discard ends it with no live read to do so.
  if(settled&&'heldBy' in settled) {
   await signIns();
   const made=main?await adopted():null;
   return made?new Response(new Blob([line(made),line(settled)]),{headers}):only(settled);
  }
  if(settled) {
   await db.rpc('end_conversation_run',{conversation,run});
   // A Run that ended before this read began is never followed: its own connections call is kept here, so the link in its
   // reply still finishes (a sign-in already kept is never replaced).
   await signIns();
   const made=main?await adopted():null;
   return made?new Response(new Blob([line(made),line(settled)]),{headers}):only(settled);
  }
  const stopped=new AbortController();
  request.signal.addEventListener('abort',()=>stopped.abort(),{once:true});
  const {data:may}=await db.rpc('permission_choices',{c:company});
  let doneCalls=0; let doneSettings=0; let doneRemovals=0; let doneSignIns=0;
  // A Run sent behind a lost turn has its events end at once (`paused`, #1407) and runs once that turn is discarded: unless
  // a lost turn still holds it, it is followed by its record until it ends, with no steps or words to show meanwhile; the
  // card it asks meanwhile is read from that record as for any Run (conversationLines). A reader who leaves stops it with
  // nothing ended: the stream closes, and the row keeps the Run.
  const followed=run; const ownSession=session;
  async function* byRecord(source:AsyncIterable<Line>):AsyncGenerator<Line|LiveHeld> {
   for await (const each of source) {
    if(!('end' in each&&each.end==='ended'&&'paused' in each&&each.paused===true)) { yield each; continue; }
    // An Engine that cannot be read for a minute is told as not reached, as any read of it is: the page reads again.
    for(let failed=0;!stopped.signal.aborted;) {
     const read=await engine.runs.read(followed).catch(()=>null);
     if(!read||read.state==='unreachable') { if(++failed>=60) { yield {end:'unreachable'}; return; } }
     else {
      failed=0;
      const heldBy=await pausedTurn(engine,{run:followed,read,session:ownSession});
      if(heldBy) { yield {heldBy}; return; }
      if(runEnd(read)) { yield {end:'ended'}; return; }
     }
     await new Promise<void>(resolve=>{
      const done=()=>{ clearTimeout(timer); stopped.signal.removeEventListener('abort',done); resolve(); };
      const timer=setTimeout(done,1000); stopped.signal.addEventListener('abort',done,{once:true});
     });
    }
    return;
   }
  }
  const lines=conversationLines(run,byRecord(liveLines(run,engine.sessions.follow(run,{signal:stopped.signal}),{reply:true})),{read:()=>engine.runs.read(run),may:(may as PermissionChoice[]|null)??[],held})[Symbol.asyncIterator]();
  return new Response(new ReadableStream({
   async pull(controller) {
    try {
     const next=await lines.next();
     if(next.done) { controller.close(); return; }
     let value:Line=next.value;
     // The Run ended, or the Engine no longer knows it: the row lets it go, and the reader reads the session. An end is
     // told as the Run's record says it went: one that failed or was stopped did not finish, and says why.
     // The record may not say so the moment the events end: it is read again a few times, and an end it never names
     // is told plainly, which the page shows as no reply under the person's message.
     // A Run the Engine no longer streams may be a turn it lost in a restart (#1407): its record says so.
     if('end' in value&&(value.end==='ended'||value.end==='gone')) {
      let read=await told();
      for(let tries=0;value.end==='ended'&&!read&&tries<3;tries++) { await new Promise(resolve=>setTimeout(resolve,300)); read=await told(); }
      value=read??value;
     }
     if('heldBy' in value) {
      await signIns();
      const made=main?await adopted():null;
      if(made) controller.enqueue(line(made));
      controller.enqueue(line(value)); controller.close(); return;
     }
     if('end' in value&&(value.end==='ended'||value.end==='gone')) {
      await db.rpc('end_conversation_run',{conversation,run});
      // The Run's own connections call, kept once more at its end: the answer is surely in the session by now.
      await signIns();
      const made=main?await adopted():null;
      if(made) controller.enqueue(line(made));
     }
     // A call of the tool that ended done since the last view: what it made is added before the view is told, an act
     // of the settings tool or the give tool is written into the Activity log with the reader's name (#1134, #1135), and an Agent the removal
     // tool removed leaves gtmworks's lists (#1136).
     if('steps' in value) {
      const done=value.steps.filter(step=>step.tool===madeAgentTool&&step.state==='done').length;
      const settings=value.steps.filter(step=>(step.tool===agentSettingTool||step.tool===giveAppsTool)&&step.state==='done').length;
      const removals=value.steps.filter(step=>step.tool===agentRemovalTool&&step.state==='done').length;
      if(done>doneCalls||settings>doneSettings||removals>doneRemovals) {
       doneCalls=Math.max(doneCalls,done); doneSettings=Math.max(doneSettings,settings); doneRemovals=Math.max(doneRemovals,removals);
       const made=await adopted(); if(made) controller.enqueue(line(made));
      }
      // Hermes's own connections tool (#1133) answered with a sign-in link: the row the way back finds is kept now, while
      // the person reads the link in this Conversation.
      const signs=value.steps.filter(step=>step.tool===connectionsTool&&step.state==='done').length;
      if(signs>doneSignIns) { doneSignIns=signs; await signIns(); }
     }
     controller.enqueue(line(value));
    } catch { controller.enqueue(line({end:'unreachable'})); controller.close(); }
   },
   async cancel() { stopped.abort(); await lines.return?.(undefined); },
  }),{headers});
 } catch { return refuse('conversationFailed',500); }
}

// What a Turn or a Run of the Conversation did that gtmworks keeps (#885, #1133, #1134, #1136), read from its session:
// the Agents the main Agent's tool made, added naming the reader as the Owner whose ask it was, and the team tools' acts
// written into the Activity log (`adopted`, a `{made}` line for the page when it changed a list); and the sign-in Hermes's
// connections tool started (#1133), kept for the way back (`signIns`): the vendor's link comes back to gtmworks, the open
// sign-in row it matches names the person, the Company and the Agent whose profile the tool ran in, and nothing of it is
// told to the page. `run` names the Run whose turn it reads; Turns on the socket name their messages' rows, and without
// either the session's last turn is read.
function sessionHooks(db:Database,{company,conversation,person,engine,session,run}:{company:string,conversation:string,person:string,engine:Engine,session:string|null,run?:string}) {
 const adopted=async():Promise<LiveMade|null>=>{
  if(!session) return null;
  const [made,acts]=await Promise.all([
   adoptMadeAgents(service(),{company,owner:person,from:{on:engine,session}}).catch(()=>{ logActionFailure('conversation',new Error('Made Agent not added')); return []; }),
   adoptAgentActs(service(),{company,from:{on:engine,session}}).catch(()=>{ logActionFailure('conversation',new Error('Main Agent act not logged')); return {written:0,cursor:0,removed:[],added:[] as string[],unread:null}; }),
  ]);
  // Either read may add the Agent first (the make tool's own act names this reader too, #1353): the page is told it either way.
  const added=[...new Set([...made,...acts.added])];
  return added.length||acts.removed.length?{made:added,...(acts.removed.length?{removed:acts.removed}:{})}:null;
 };
 // `rows`: the Engine's rows of the messages of the Turns to read (#1473), each read from its own message on.
 const signIns=async(rows?:number[]):Promise<void>=>{
  if(!session) return;
  await noteToolSignIns(db,{company,conversation,profile:engine.profile,session,person,on:engine,...(run?{run}:{}),...(rows?.length?{rows}:{})}).catch(()=>{ logActionFailure('conversation',new Error('App sign-in not kept')); });
 };
 return {adopted,signIns};
}

// The Conversation's open Turn on the Engine's socket, as its live lines (#1473). What the Turn did is kept as a Run's is,
// by the same hooks: when one of the team tools' calls or a connections call ends, and when the Turn ends. The Turns that
// ended in this process while nobody read them are kept when their person next opens the Conversation; the sign-ins of
// every Turn this process knows are read, each from its own message, so a queued Turn that began first hides none.
function turnStream(request:NextRequest,db:Database,{company,conversation,person,session,engine,main=false}:{company:string,conversation:string,person:string,session:string|null,engine?:Engine,main?:boolean}) {
 const ended=new AbortController();
 request.signal.addEventListener('abort',()=>ended.abort(),{once:true});
 const hooks=engine?sessionHooks(db,{company,conversation,person,engine,session}):null;
 const kept=async(controller:ReadableStreamDefaultController)=>{
  if(!hooks) return;
  await hooks.signIns(turnRows(conversation));
  const made=main?await hooks.adopted():null;
  if(made) controller.enqueue(line(made));
 };
 const endedHere=turnEnded(conversation);
 const turn=turnLines(conversation,ended.signal)[Symbol.asyncIterator]();
 let doneCalls=0; let doneSignIns=0;
 return new Response(new ReadableStream({
  async pull(controller) {
   try {
    const next=await turn.next();
    if(next.done) { controller.close(); return; }
    const value=next.value;
    if('end' in value&&(value.end==='ended'||value.end==='none'&&endedHere)) await kept(controller);
    if('steps' in value&&hooks) {
     const done=value.steps.filter(step=>[madeAgentTool,agentSettingTool,giveAppsTool,agentRemovalTool].includes(step.tool)&&step.state==='done').length;
     const signs=value.steps.filter(step=>step.tool===connectionsTool&&step.state==='done').length;
     if(done>doneCalls) { doneCalls=done; const made=main?await hooks.adopted():null; if(made) controller.enqueue(line(made)); }
     if(signs>doneSignIns) { doneSignIns=signs; await hooks.signIns(turnRows(conversation)); }
    }
    controller.enqueue(line(value));
   } catch { controller.enqueue(line({end:'unreachable'})); controller.close(); }
  },
  async cancel() { ended.abort(); await turn.return?.(undefined); },
 }),{headers});
}
