import { checkSettings } from '../lib/settings.mjs';
import { createClient } from '@supabase/supabase-js';
import { wakeAgentReplies } from '../lib/agent-replies.mjs';
import { switchGoodMornings } from '../lib/good-morning-switch.mjs';
import { selfHosted as isSelfHosted, enginePass } from '../lib/company-engine.mjs';
import { keepCompanyProfiles, releaseKeyWaits, keepLeadSouls } from '../lib/company-profiles.mjs';
import { cleanUpProfiles } from '../lib/profile-cleanup.mjs';
import { finishProfileShares } from '../lib/profile-shares.mjs';
import { keepMadeAgents } from '../lib/made-agents.mjs';
import { keepKanbanCards } from '../lib/kanban-card-rows.mjs';
import { keepConversationRows } from '../lib/conversation-drift.mjs';
import { keepHeldConversationRuns } from '../lib/conversation-held-runs.mjs';
import { logHeldAgentChanges } from '../lib/agent-change-log.mjs';
import { keepProviderAccounts } from '../lib/provider-switches.mjs';
import { erasePlanBoardFiles } from '../lib/plan-board-files.mjs';
checkSettings();
// The worker's elevated database client; every loop uses it.
const db=createClient(process.env.NEXT_PUBLIC_SUPABASE_URL,process.env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false}});
let stopping=false;
process.on('SIGTERM',()=>{stopping=true}); process.on('SIGINT',()=>{stopping=true});
// Each kind of work keeps its own loop, so a start that waits on an engine never delays the others. The Handover is gone
// (#1031): Agents message each other from their team chats with the Engine's own tool, and no loop moves their Runs.
// Channels are switched off (#922) and the old board's notes left with it (#846): neither has a loop. A Conversation's
// Runs are the Engine's own (#883): the worker only lets go of the Runs a row holds once they ended (Held Conversation
// Runs). A loop waits `every` milliseconds between passes, and stops waiting as soon as the worker is asked to stop.
const pause=every=>new Promise(resolve=>{ const end=Date.now()+every; const tick=()=>stopping||Date.now()>=end?resolve():setTimeout(tick,Math.min(1000,end-Date.now())); tick(); });
// The stack starts the worker beside the gateway and PostgREST (after a backup, an update), so the database may not answer
// yet: wait up to a minute for one answer before the first pass. A database that never answers still fails every pass.
for(let tries=60;tries>0&&!stopping;tries--) { const {error}=await db.rpc('setup_is_open').then(answer=>answer,error=>({error})); if(!error) break; await pause(1000); }
// Each pass reads a Company's Engine record once (lib/company-engine.mjs enginePass, #781).
const loop=async(name,work,every=1000)=>{ while(!stopping) { try { await enginePass(work); } catch(error) { console.error(`${name} worker:`,error.message); } await pause(every); } };
// A self-hosted install gives each Company its own profile in the bundled Hermes and one shared Skills folder, holding its
// Company knowledge (#122, #344), each made once with what is the main Agent's own (its Run key, its start folder, the
// line that reads the shared folder and its lock on the shared Skill) and nothing in either checked again (#1057, ADR
// 0040). An Agent the main Agent makes gets the same from the make-Agent tool, inside the Engine. The fixed tools, the
// approvals, the Screen, gtmworks's plugin and the money rule are the install's, held for every Agent once (#1055,
// #1056, spec #1054). An Agent waiting for a model starts once its own profile has the Company's Providers (#660); a
// hosted install has none of it. No Agent is moved between profiles: an install from before ADR 0016 is refused by the
// update before anything runs (#1058). Each call asks the one module for the Engine of the Company it serves
// (lib/company-engine.mjs), and Runs go to that Engine on each Agent's profile (#342, ADR 0018).
const selfHosted=isSelfHosted();
// The first start after the update takes out once what gtmworks itself put in a profile and no longer keeps: the old plugin
// copy and the instructions' section (#1056), the lock on the team's lessons, and a main Agent's old default soul for this
// release's (#434, #1057); a profile found clean is not written again, so later starts do nothing. The update starts this worker before
// the app writes the Company's Engine record, and an Engine can be slow or briefly unavailable: cleanup retries those
// profiles within its first two minutes, and keeps trying every minute beside the loops until every profile is clean.
if(selfHosted) {
 const cleanUp=async()=>{
  const done=await cleanUpProfiles(db,{waitMs:120000}).catch(error=>{ console.error('Profile cleanup:',error.message); return {pending:1}; });
  const souls=await keepLeadSouls(db).catch(error=>{ console.error('Lead souls:',error.message); return {pending:1}; });
  if(done.pending||souls.pending) setTimeout(cleanUp,60000);
 };
 cleanUp();
 // A profile the previous release made but had not yet pointed at the Company's shared Skills folder when the update
 // stopped it is shared once, with its lock (#1074): the update's cutover lists them, which may come after this start, so
 // this asks every minute until each listed profile is shared or gone; a later start finds none.
 const finishShares=async()=>{
  const done=await finishProfileShares(db).catch(error=>{ console.error('Profile shares:',error.message); return {pending:1}; });
  if(done.pending&&!stopping) setTimeout(finishShares,60000).unref();
 };
 finishShares();
}
// Good morning is a Routine of the main Agent with "send the result to the team chat" on (#1030): the first start after
// the update turns that switch on, once, for each Company's existing Good morning job, and records it. A Company whose
// Engine does not answer yet is tried again every minute until each is done; a later start finds none to do.
const switchMornings=async()=>{
 const done=await switchGoodMornings(db).catch(error=>{ console.error('Good morning switch:',error.message); return {pending:1}; });
 if(done.pending&&!stopping) setTimeout(switchMornings,60000).unref();
};
switchMornings();
const keyWaits=new Map(); const providerAccounts=new Map(); const replies=new Map();
await Promise.all([
 // The exception for an Agent's reply (#1031, ADR 0036's exceptions to item 3): the Engine wakes no Agent when another
 // profile's reply to its message lands in its team chat, so this check starts that one Run.
 loop('Agent replies',()=>wakeAgentReplies(db,{seen:replies}),5000),
 // A new Company's Engine may not answer yet when the Company is made: its shared space and its first profile are made
 // once it does, and nothing else is done here (#1057).
 selfHosted&&loop('Hermes',()=>keepCompanyProfiles(db),2000),
 // The exception for Provider keys (probe #936): an Agent waiting for the Company's keys starts once its profile has them.
 // No Agent is moved between profiles (#1058).
 selfHosted&&loop('Agent key waits',()=>releaseKeyWaits(db,{waiting:keyWaits}),2000),
 // A row kept beside a Card whose task is gone from its Company's Engine is forgotten by the slow check for drift, every
 // five minutes and never on a page read (#836, ADR 0031 item 4): any install whose Companies have Engines.
 loop('Card rows',()=>keepKanbanCards(db,{}),60000),
 // A Conversation's row whose session is gone from its Engine, as when its Agent was deleted, is forgotten by the same
 // slow check for drift, every five minutes (#881).
 loop('Conversation rows',()=>keepConversationRows(db,{}),60000),
 // A Run an Engine Conversation's row holds is let go once the Engine says it ended, when nobody had the Conversation open
 // to see its end, so the Agent's face stops showing it working (#882).
 loop('Held Conversation Runs',()=>keepHeldConversationRuns(db,{}),60000),
 // An Agent the main Agent made with the plugin's tool and the Conversation did not see made is added to the Company's
 // list by the slow check for drift, every five minutes (#885, lib/made-agents.mjs).
 selfHosted&&loop('Made Agents',()=>keepMadeAgents(db,{}),60000),
 // Each Company's Engine takes its subscription accounts in the Owner's order, and each move it made from one account to
 // the next is logged once (#621).
 loop('Provider accounts',()=>keepProviderAccounts(db,{memory:providerAccounts}),10000),
 // A memory or skill change whose log the app could not write is logged once by this pass (#370).
 loop('Held changes',()=>logHeldAgentChanges(db),60000),
 // A Company's Plan board files stored before its Plan board data was deleted go from the install's storage once the
 // Add-on has erased its boards (#1375, lib/plan-board-files.mjs).
 loop('Plan board files',()=>erasePlanBoardFiles(db),5000)]);
