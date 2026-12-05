import { appKey } from '../app-catalogue.mjs';
import { secretLike } from '../secret-text.mjs';
import { engineRequest, isHermesAddressAllowed, onProfile } from './transport.mjs';
import { count, usageOf } from './runs.mjs';
import { boundedJson, manage, query, reachable, refusal, requestTime } from './wire.mjs';
import { boundedBytes } from './files.mjs';

// A Conversation's session keeps the archived mark its Conversation has (#674): the pinned release's own sidebar flag,
// set on the API listener with the profile's key (v0.23.0 PATCH /api/sessions/<id>, gateway/platforms/api_server.py
// _handle_patch_session, set_session_archived), which hides the session and its compression lineage and keeps every
// message; the flag is the only field sent, so nothing else of the session, and none of the Agent's memory, changes.
// Marked, missing (the profile keeps no such session: there is nothing to mark), refused (the key) or unreachable.
export async function markSession(connection,session,archived) {
 if(typeof archived!=='boolean') return 'missing';
 return patchSession(connection,session,{archived});
}
// A Conversation's title is its session's own title (#881): renaming writes it on the same route the archived mark
// takes, the title the only field sent. The Engine refuses a title it does not take (a duplicate of another session's,
// one too long: hermes_state set_session_title) with 400 invalid_title, which is `invalid`.
/** @param {{address:string,profile:string,key:string}} connection @param {string} session @param {string} title */
export async function titleSession(connection,session,title) {
 if(typeof title!=='string'||!title.trim()) return 'invalid';
 return patchSession(connection,session,{title:title.trim()});
}
/** @param {{address:string,profile:string,key:string}} connection @param {string} session @param {{archived?:boolean,title?:string}} fields */
async function patchSession({address,profile,key},session,fields) {
 if(typeof session!=='string'||!sessionIdLike.test(session)||session.includes('..')) return 'missing';
 if(!isHermesAddressAllowed(address)) return 'unreachable';
 try {
  const response=await engineRequest({address,key},{method:'PATCH',path:onProfile(profile,`/api/sessions/${encodeURIComponent(session)}`),body:fields});
  if(response.ok) return 'marked';
  if(response.status===404) return 'missing';
  if(response.status===400&&'title' in fields) return 'invalid';
  return refusal(response);
 } catch { return 'unreachable'; }
}

// A Conversation deleted is its session deleted on the Engine (#1261; docs/engine-probes/session-delete.md): the Run
// API's own DELETE of the route the archived mark takes (v0.23.0 api_server.py _handle_delete_session), which removes
// the session, its messages and its files on disk. `deleted` when the Engine removed it or holds no such session (a
// delete already taken, or one made by another tab, is the same result; so is a profile the Engine no longer knows); `busy` when a Run is still open in it (409
// session_active_turn: the Engine refuses and keeps the session whole); refused (the key) or unreachable otherwise.
const unknownProfile='Unknown or unconfigured profile';
/** @param {{address:string,profile:string,key:string}} connection @param {string} session
 * @returns {Promise<'deleted'|'busy'|'refused'|'unreachable'>} */
export async function deleteSession({address,profile,key},session) {
 if(!sessionLike(session)||!isHermesAddressAllowed(address)) return 'unreachable';
 try {
  const response=await engineRequest({address,key},{method:'DELETE',path:onProfile(profile,`/api/sessions/${encodeURIComponent(session)}`),deadline:15000});
  const result=await boundedJson(response);
  if(response.ok) return result?.deleted===true||result?.deleted===false?'deleted':'unreachable';
  // Only the Engine's own two answers that nothing is left: any other 404 (a route this Engine lacks) removes nothing here.
  if(response.status===404&&(result?.error?.code==='session_not_found'||result?.error===unknownProfile)) return 'deleted';
  if(response.status===409&&result?.error?.code==='session_active_turn') return 'busy';
  return refusal(response);
 } catch { return 'unreachable'; }
}
// A Conversation exported is its session as the Engine exports it (#1261): the management listener's own export (v0.23.0
// hermes_cli/web_routers/sessions.py export_session_endpoint), the session's fields and every message — the person's,
// the Agent's replies, its tool calls and the tools' answers — as one JSON document. A file the person sent is a line
// naming where the Engine keeps it, not its bytes (docs/engine-probes/session-delete.md).
// gtmworks adds nothing and keeps nothing: the bytes go to the person as the Engine wrote them, read within the
// download's time and up to `exportLimit`. A session the Engine does not hold is `missing`.
const exportLimit=64*1024*1024;
/** @param {any} connection @param {string} session
 * @returns {Promise<{state:'found',body:Uint8Array<ArrayBuffer>}|{state:'missing'|'refused'|'unreachable'|'tooLarge'}>} */
export async function exportSession(connection,session) {
 if(!sessionLike(session)) return {state:'missing'};
 if(!reachable(connection)) return {state:'unreachable'};
 try {
  const response=await engineRequest(connection,{listener:'management',path:`/api/sessions/${encodeURIComponent(session)}/export${query(connection.profile)}`,
   deadline:downloadTime,signal:AbortSignal.timeout(downloadTime),stream:true});
  if(!response.ok) { await response.body?.cancel().catch(()=>{}); return {state:response.status===404?'missing':refusal(response)}; }
  const body=await boundedBytes(response,exportLimit);
  return body?{state:'found',body}:{state:'tooLarge'};
 } catch { return {state:'unreachable'}; }
}

// The list of a profile's sessions (#881; hermes_cli/web_routers/sessions.py get_sessions, the probe's read in
// docs/engine-probes/conversation-read.md): newest activity first (`order=recent`), archived ones beside the rest
// (`archived=include`), at most 100 a page, from `offset`. It cannot be narrowed to the ids gtmworks holds, so it lists
// every session of the Agent's profile, other people's among them: the caller keeps the rows its own rows name and
// drops the rest. Each row is the session's id, its title (null until the Engine titles it after its first turn), its
// preview (the opening words of its first message), its last activity in ISO time and its archived mark. A profile the
// Engine does not know (its Agent deleted) is `missing`.
const listPage=100;
/** @param {unknown} seconds */
const isoOf=seconds=>{ const at=Number(seconds); return Number.isFinite(at)&&at>0?new Date(at*1000).toISOString():null; };
/** @param {unknown} text */
const lineOf=text=>typeof text==='string'?text.toWellFormed().replace(/[\u0000-\u001f\u007f-\u009f]+/g,' ').replace(/\s+/g,' ').trim():'';
// The tokens a session has used, as the Engine counts them on its own row (#1495): its input and output tokens, the
// figures its detail gives a reply's usage (usageOf). Null when the row does not count both.
/** @param {any} row */
const tokensOf=row=>{ const usage=usageOf(row); return usage?usage.input+usage.output:null; };
/** @returns {Promise<import('../engine.mjs').SessionListRead>} */
export async function readSessionList(connection,{offset=0,limit=listPage}={}) {
 const none=state=>({state,sessions:null,total:0});
 if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>listPage) return none('unreachable');
 if(!reachable(connection)) return none('unreachable');
 try {
  const {response,result}=await manage(connection,`/api/sessions${query(connection.profile)}&order=recent&archived=include&limit=${limit}&offset=${offset}`,{timeout:requestTime});
  if(response.status===404) return none('missing');
  if(!response.ok) return none(refusal(response));
  if(!Array.isArray(result?.sessions)) return none('unreachable');
  const sessions=result.sessions.flatMap(row=>typeof row?.id==='string'&&sessionIdLike.test(row.id)?[{id:row.id,title:lineOf(row.title)||null,preview:lineOf(row.preview),
   at:isoOf(row.last_active??row.last_activity_at??row.started_at),archived:row.archived===true||row.archived===1,
   messages:Number.isSafeInteger(row.message_count)&&row.message_count>=0?row.message_count:null,tokens:tokensOf(row)}]:[]);
  return {state:'found',sessions,total:Number.isSafeInteger(result.total)?result.total:offset+sessions.length};
 } catch { return none('unreachable'); }
}
// The words an Agent wrote in the message that paused its Run (#647): the model asks with clarify, or calls a tool that
// waits for approval, in an assistant message that may also carry its answer so far. The pinned release keeps that
// message in the session before it runs the call (agent/turn_tool_round.py), but the run record has no text until the
// Run completes, and then only what came after the pause (the interim text is an SSE event only, api_server_runs.py
// _interim_cb). So the paused message is the session's latest one but its tool results, after the person's last
// message; its words are kept, as a reply's are, when it made a call. Null when it has none or the session cannot be read.
const pausedPage=50;
/** @param {any} connection @param {string} session @returns {Promise<string|null>} */
export async function pausedWords(connection,session) {
 if(!sessionIdLike.test(session)||session.includes('..')||!reachable(connection)) return null;
 try {
  const {response,result}=await manage(connection,`/api/sessions/${encodeURIComponent(session)}/messages${query(connection.profile)}&order=latest&limit=${pausedPage}&inline_images=false`,{timeout:requestTime});
  if(!response.ok||!Array.isArray(result?.messages)) return null;
  const paused=result.messages.findLast(message=>message?.role==='assistant'||message?.role==='user'&&message.display_kind!=='hidden');
  const calls=parsed(paused?.tool_calls);
  if(paused?.role!=='assistant'||!Array.isArray(calls)||!calls.length||typeof paused.content!=='string') return null;
  // The paused message's words are its own; what it wrote before the call is kept as the reply's words.
  const text=paused.content.toWellFormed().replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]+/g,' ').trim();
  return text||null;
 } catch { return null; }
}

// The Engine's rule for a scheduled run that sends nothing (cron/scheduler.py _is_cron_silence_response, gateway/
// response_filters.py is_autonomous_silence_response): a silence marker as the whole reply or its own first or last
// line, or a bracketed one that opens it, case aside. A marker inside a sentence is a real reply.
const silenceMarkers=new Set(['[SILENT]','SILENT','NO_REPLY','NO REPLY','[静默]','静默','[沉默]','沉默']);
/** @param {unknown} reply */
export function isSilentReply(reply) {
 const text=typeof reply==='string'?reply.trim():'';
 if(!text) return false;
 const lines=text.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
 const upper=text.toUpperCase();
 return ['[SILENT]','[静默]','[沉默]'].some(marker=>upper.startsWith(marker))||[text,lines[0],lines.at(-1)].some(candidate=>silenceMarkers.has(candidate.toUpperCase()));
}

// A conversation's steps (#346) are read from its Hermes session, never kept by gtmworks: the management listener's
// session messages (v0.23.0 GET /api/sessions/<id>/messages?profile=, hermes_cli/web_routers/sessions.py), oldest first,
// page by page. Each person's message starts a turn; a turn's steps are the tool calls its assistant messages made, in
// order, each done or failed once its result is in the session (failed as Hermes judges a result, agent/display.py
// _detect_tool_failure), else started; its length is from its first message to its last on Hermes's clock.
// The preview is the call's main argument (Hermes's own fallback keys, agent/display.py _FALLBACK_PREVIEW_KEYS, and an
// address), dropped when it holds a path, looks like a key or names the Engine. A tool that names the Engine is no step.
// shortcut: previews use the fallback keys only, not Hermes's per-tool builders; upgrade if a tool's line reads wrong.
const previewKeys=['query','text','command','path','name','prompt','code','goal','url','urls'];
// A file path, not every slash: a word that starts a path (/, ~/, ./, ../), one with a backslash or a drive letter, or one
// of three or more parts joined by slashes. An address (://), a date such as 1/12 or a 50/50 split is kept.
const pathLike=text=>text.split(' ').some(word=>!word.includes('://')&&(/^["'(]?(~|\.{1,2})?\//.test(word)||/\\/.test(word)||/(^|[^\w])[A-Za-z]:[\\/]/.test(word)||/[^/\s]+\/[^/\s]+\/[^/\s]*/.test(word)));
export const engineName=/(^|[^\p{L}])hermes(?![\p{L}])/iu;
const toolName=/^[\w.:-]{1,64}$/;
const previewSize=300; const sessionPage=500;
// A download's whole body is read under the request's own signal, up to the size gtmworks serves (25 MiB), so it gets
// longer than a JSON call: a slow Engine must not cut a file the person asked for at five seconds.
export const downloadTime=60000;
// shortcut: a session past 20 pages (10,000 messages) shows the steps of its first 10,000; upgrade if chats grow so long.
const sessionPages=20;
export const sessionIdLike=/^[\w.:-]{1,200}$/;
/** @param {unknown} preview */
export const cleanPreview=preview=>{
 if(typeof preview!=='string') return null;
 const text=preview.toWellFormed().replace(/[\u0000-\u001f\u007f-\u009f�]+/g,' ').replace(/\s+/g,' ').trim();
 if(!text||pathLike(text)||secretLike(text)||engineName.test(text)) return null;
 const points=Array.from(text);
 return points.length<=previewSize?text:`${points.slice(0,previewSize-1).join('').trimEnd()}…`;
};
// Hermes's own label of a call (#1329; v0.23.0 tools/tool_labels.py ToolLabel.as_payload, sent as `labels` on the
// socket's Step events and as `tool_call_labels` on a session read's message): its `text`, the app or the verb and the
// action, worded in the Engine's own language. gtmworks keeps no word of it; it is cleaned as a preview is.
/** @param {unknown} label */
export const labelText=label=>label&&typeof label==='object'?cleanPreview(/** @type {{text?:unknown}} */(label).text):null;
/** @param {unknown} raw */
const parsed=raw=>{ if(typeof raw!=='string') return raw; try { return JSON.parse(raw); } catch { return raw; } };
// Hermes's tool search is previewed with the first thing it searched for, as Hermes's own label of it reads
// (tools/tool_labels.py _bridge_labels).
/** @param {unknown} raw @param {string} [tool] */
export function previewOf(raw,tool) {
 const args=parsed(raw);
 if(!args||typeof args!=='object') return null;
 const key=tool==='tool_search'?'queries':previewKeys.find(name=>name in args); const value=key?args[key]:null;
 return cleanPreview(Array.isArray(value)?value[0]:value);
}
// A call inside Hermes's bridge that the bridge refused holds the bridge's own error and nothing of the tool (#1453), so a
// terminal call answered with no exit code there reads as any refused call does.
/** @param {string} tool @param {unknown} content @param {boolean} [bridged] */
export function failedResult(tool,content,bridged=false) {
 const data=parsed(content);
 if(!data||typeof data!=='object'||Array.isArray(data)) return false;
 if(data.user_summary) return true;
 if(tool==='terminal'&&!(bridged&&!Number.isFinite(data.exit_code))) return Number.isFinite(data.exit_code)&&data.exit_code!==0;
 const error=data.error||data.message;
 return !!error&&(data.success===false||'error' in data);
}
// The Engine's own answer for a tool it could not run because its terminal backend is down (#398): `status: "degraded"`
// (v0.23.0 tools/terminal_tool.py _degraded_result), which in this install is the Company's work sandbox. A failed step
// with it is shown as the sandbox's own plain state, not as an ordinary failed command.
/** @param {unknown} content */
const sandboxDown=content=>{ const data=parsed(content); return !!data&&typeof data==='object'&&!Array.isArray(data)&&data.status==='degraded'; };
// A Routine the Agent made in the turn (#205): the Engine's scheduling tool (v0.23.0 tools/cronjob_tools.py, registered
// as cronjob_manage) called to create, whose result names the job made, its name and its schedule as the Engine shows
// it (a cron expression, or its own words for another shape).
const scheduleTool='cronjob_manage';
/** @param {unknown} content */
function routineMade(content) {
 const data=parsed(content);
 if(!data||typeof data!=='object'||data.success!==true||typeof data.job_id!=='string') return null;
 const name=cleanPreview(data.name); const schedule=cleanPreview(data.schedule);
 return name&&schedule?{name,schedule}:null;
}
// A Card the Agent made in the turn (spec #831, #844): the Engine's own Kanban tool (v0.23.0 tools/kanban_tools.py
// _handle_create, registered as kanban_create) called with a title and the profile it gives the Card to, whose result is
// the Engine's `ok` naming the task made. It is read from the session, as every step is, and gtmworks keeps none of it
// (ADR 0033); the profile stays on the server, which names the Agent it is (lib/conversation-steps.ts).
const cardTool='kanban_create';
const taskId=/^t_[A-Za-z0-9_-]{1,62}$/; const profileName=/^[A-Za-z0-9_-]{1,64}$/;
/** @param {unknown} raw @param {unknown} content @returns {{id:string,title:string,profile:string}|null} */
function cardMade(raw,content) {
 const args=parsed(raw); const data=parsed(content);
 if(!args||typeof args!=='object'||!data||typeof data!=='object'||data.ok!==true||typeof data.task_id!=='string'||!taskId.test(data.task_id)) return null;
 const title=typeof args.title==='string'?Array.from(args.title.toWellFormed().replace(/[\u0000-\u001f\u007f-\u009f]+/g,' ').replace(/\s+/g,' ').trim()).slice(0,200).join(''):'';
 const profile=typeof args.assignee==='string'&&profileName.test(args.assignee)?args.assignee:null;
 return title&&profile?{id:data.task_id,title,profile}:null;
}
// The Apps the main Agent gave that wait for a sign-in (#1135): gtmworks's plugin answers its give tool, and its make tool
// for the Agent it made, with each App given and its state (lib/engine/gtmworks-plugin/__init__.py give_apps,
// make_agent). An App given as its entry only waits for the Administrator's own sign-in for that Agent, which the
// Conversation offers under the reply (app/conversation-thread.tsx). Read from the session, as every step is; the profile
// stays on the server, which names the Agent it is (lib/conversation-messages.ts).
const appTools=new Set(['gtmworks_give_apps','gtmworks_make_agent']);
/** @param {unknown} content @returns {{app:string,profile:string}[]} */
function appsWaiting(content) {
 const data=parsed(content);
 if(!data||typeof data!=='object'||data.success!==true) return [];
 const agents=Array.isArray(data.given)?data.given:typeof data.profile==='string'?[{profile:data.profile,apps:data.apps}]:[];
 return agents.flatMap(agent=>typeof agent?.profile==='string'&&profileName.test(agent.profile)&&Array.isArray(agent.apps)
  ?agent.apps.filter(one=>one?.state==='sign_in'&&typeof one.app==='string'&&appKey.test(one.app)).map(one=>({app:one.app,profile:agent.profile})):[]);
}
// A call made through Hermes's bridge (#1453; v0.23.0 tools/tool_search.py, tools/tool_labels.py BRIDGE_TOOL_NAMES,
// labels_for_call): `tool_call` runs the calls it carries, in `arguments.calls[]` (each a name and its arguments) or, with
// no `calls`, the arguments themselves as one call. Each is a step of its own, named and previewed as the same call made
// directly, so a Routine or a Card made through it is carried as one made directly. The Engine keeps one tool message for
// the whole call (docs/engine-probes/bridge-call.md): for a local tool, which the bridge takes one at a time, it holds
// that tool's own result; for a batch of connector calls (connectors__…), one result for each call in order, under
// `results[]` by `index`, each its `response` or its `error`. The steps of a call whose calls cannot be read are none, as
// a tool with no name is no step.
export const bridgeCall='tool_call'; export const bridgeTools=new Set([bridgeCall,'tool_search','tool_describe']);
export const connectorCall=/^connectors__/;
/** @param {unknown} raw @returns {{tool:string,args:unknown,position:number}[]} */
export function callsInside(raw) {
 const args=parsed(raw);
 if(!args||typeof args!=='object'||Array.isArray(args)) return [];
 const given=args.calls===undefined||args.calls===null?args:parsed(args.calls);
 const entries=Array.isArray(given)?given:given&&typeof given==='object'?[given]:[];
 return entries.map((entry,position)=>({tool:typeof entry?.name==='string'?entry.name.trim():'',args:entry?.arguments,position}));
}
// What each call drawn from a bridge call answered: its own result in a connector batch, found by its position in the
// whole call, the message's for a local call (a batch of several local calls is refused as a whole, and each reads that
// refusal).
/** @param {unknown} content @param {boolean} batch @param {{position:number}[]} drawn @returns {unknown[]} */
export function answersInside(content,batch,drawn) {
 const data=parsed(content);
 const results=batch&&data&&typeof data==='object'&&Array.isArray(data.results)?data.results:null;
 return drawn.map(({position})=>{
  if(!results) return content;
  const entry=results.find(one=>one?.index===position);
  return !entry||'error' in entry?{error:entry?.error??'no result'}:entry.response;
 });
}
// A tool is a step when its name is a tool's name and does not name the Engine (live too, lib/engine/runs.mjs).
/** @param {unknown} tool @returns {tool is string} */
export const stepTool=tool=>typeof tool==='string'&&toolName.test(tool)&&!/hermes/i.test(tool);
/** @param {any[]} messages @returns {import('../engine.mjs').SessionTurn[]} */
function turnsOf(messages) {
 /** @type {(import('../engine.mjs').SessionTurn&{last:number,calls:Map<string,{from:number,inside:{position:number}[]|null,batch:boolean}>,asked:unknown[]})[]} */
 const turns=[];
 for(const message of messages) {
  const at=Number(message?.timestamp);
  if(message?.role==='user'&&message.display_kind!=='hidden'&&Number.isFinite(at)) { turns.push({at,seconds:0,steps:[],last:at,calls:new Map(),asked:[]}); continue; }
  const turn=turns.at(-1); if(!turn) continue;
  if(Number.isFinite(at)&&at>turn.last) turn.last=at;
  if(message?.role==='assistant') for(const call of Array.isArray(parsed(message.tool_calls))?parsed(message.tool_calls):[]) {
   const tool=call?.function?.name;
   if(!stepTool(tool)) continue;
   const inside=tool===bridgeCall?callsInside(call.function.arguments):null;
   const drawn=inside?inside.filter(one=>stepTool(one.tool)&&!bridgeTools.has(one.tool)):[{tool,args:call.function.arguments,position:0}];
   if(!drawn.length) continue;
   if(typeof call.id==='string') turn.calls.set(call.id,{from:turn.steps.length,inside:inside&&drawn,batch:connectorCall.test(inside?.[0]?.tool??'')});
   // Hermes labels each bridge call in the read, one label for each call it carries in order (#1329); a direct call's
   // read carries none, and its step keeps its name.
   const given=typeof call.id==='string'?message.tool_call_labels?.[call.id]:null; const labels=Array.isArray(given)?given:[];
   for(const one of drawn) {
    const label=labels[one.position]?.name===one.tool?labelText(labels[one.position]):null;
    turn.asked.push(one.args); turn.steps.push({tool:one.tool,preview:previewOf(one.args,one.tool),state:'started',...(label?{label}:{})});
   }
  }
  if(message?.role==='tool'&&turn.calls.has(message.tool_call_id)) {
   const {from,inside,batch}=/** @type {{from:number,inside:{position:number}[]|null,batch:boolean}} */(turn.calls.get(message.tool_call_id));
   const answers=inside?answersInside(message.content,batch,inside):[message.content];
   answers.forEach((content,index)=>{
    const at=from+index; const step=turn.steps[at];
    step.state=failedResult(step.tool,content,!!inside)?'failed':'done';
    if(step.state==='failed'&&sandboxDown(content)) step.sandbox=true;
    if(step.state!=='done') return;
    const routine=step.tool===scheduleTool&&parsed(turn.asked[at])?.action==='create'?routineMade(content):null;
    if(routine) step.routine=routine;
    const card=step.tool===cardTool?cardMade(turn.asked[at],content):null;
    if(card) step.card=card;
    const signIns=appTools.has(step.tool)?appsWaiting(content):[];
    if(signIns.length) step.signIns=signIns;
   });
  }
 }
 return turns.map(({at,last,steps})=>({at,seconds:Math.round(last-at),steps}));
}
// A Conversation opens on the last messages its Engine session holds (#875), one page of 50 at a time, the 50 before
// for scrolling back (the Engine's own routes as the probe measured them, docs/engine-probes/conversation-read.md):
// `order=latest&limit=50&offset=`, with compacted messages asked for so a person's older words are still theirs. Images
// are not inlined (#880, `inline_images=false`), so one page stays kilobytes and under the transport's 4 MB bound. The
// pinned release keeps a person's message as text anyway, each image a line naming the file it committed (#1316,
// agent/session_persistence.py _durable_content), and each image is read on its own from there (files.mjs
// readPersonImage). A page that starts in
// the middle of a turn also asks for the page before it, so the first reply on it can carry the call its turn made;
// only the requested page is drawn.
// shortcut: a turn longer than `turnPages` pages loses the tool calls before them.
const messagePage=50;
// The most pages read back to the start of a turn that began before the page (#1408): 500 messages.
const turnPages=10;
/** @param {{profile:string}} connection @param {string} session @param {number} offset @param {number} limit */
const pagePath=(connection,session,offset,limit)=>`/api/sessions/${encodeURIComponent(session)}/messages${query(connection.profile)}&order=latest&limit=${limit}&offset=${offset}&include_compacted=true&inline_images=false`;
const sessionLike=session=>typeof session==='string'&&sessionIdLike.test(session)&&!session.includes('..');
/** @param {any} message */
const startsTurn=message=>message?.role==='user'&&(message.display_kind!=='hidden'||/^\s*\[CONTEXT COMPACTION/i.test(String(message.content??'')));
/** @returns {Promise<import('../engine.mjs').SessionMessagesRead>} */
export async function readSessionMessages(connection,session,{offset=0,limit=messagePage}={}) {
 const none=state=>({state,messages:null,prefix:[],suffix:[],more:false});
 if(typeof session!=='string'||!sessionIdLike.test(session)||session.includes('..')) return none('missing');
 if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>messagePage) return none('unreachable');
 if(!reachable(connection)) return none('unreachable');
 const read=async(from,size)=>{
  const {response,result}=await manage(connection,pagePath(connection,session,from,size),{timeout:requestTime});
  return {response,result};
 };
 try {
  const {response,result}=await read(offset,limit);
  if(response.status===404) return none('missing');
  if(!response.ok) return none(refusal(response));
  if(!Array.isArray(result?.messages)) return none('unreachable');
  const messages=result.messages;
  // The pages before are read back to the turn's start (#1408), so a turn longer than a page keeps all its steps and a
  // turn cut off before it replied is known as a person's; at most `turnPages` of them, past which its start is not
  // known and the turn is not taken as cut.
  let prefix=[];
  try {
   for(let pages=0;pages<turnPages&&messages.length&&!startsTurn(prefix[0]??messages[0]);pages++) {
    const before=await read(offset+messages.length+prefix.length,messagePage);
    if(!before.response.ok||!Array.isArray(before.result?.messages)) break;
    prefix=[...before.result.messages,...prefix];
    if(before.result.messages.length<messagePage) break;
   }
  } catch { /* The page still reads; its first turn may only lack steps. */ }
  // A turn can also cross the newer edge: the page's last words may be interim and its reply on the page after it. The
  // first page after is read for context, never drawn, so the reply is drawn once (on the newer page). The oldest page is
  // short of a whole one and still has newer messages after it, so it reads them too: without them a turn that goes on
  // past its end would look ended there, and be drawn as cut off (#1408).
  let suffix=[];
  if(offset>0) {
   try {
    const after=await read(Math.max(0,offset-limit),limit);
    if(after.response.ok&&Array.isArray(after.result?.messages)) suffix=after.result.messages;
   } catch { /* The page still reads; its last turn may draw interim words. */ }
  }
  return {state:'found',messages,prefix,suffix,more:messages.length>=limit};
 } catch { return none('unreachable'); }
}

// One message of a session, found by `matches` from the newest page back (#880), as a page shows it: the file a reply
// names, or the image a person sent, is found again from the Engine's own message each time a person opens it, never
// from a copy. `offset` is how many messages are newer than it now.
// shortcut: only the last 20 pages (1,000 messages) are searched; a file named further back is not found. Upgrade with
// the Engine's own lookup of one message by its id if Conversations grow so long.
const searchedPages=20;
// The session's pages as a page shows them, from the newest back, each handed to `each` until it answers something other
// than undefined (that answer is the read's), a page short of a whole one ends the session (`done`), or the searched pages
// are read. Shared by the file search and the Files tab's list, so both read the same pages.
/** @template T @param {any} connection @param {string} session @param {(messages:any[],page:number)=>T|undefined} each @param {()=>T} done
 * @returns {Promise<T|{state:'missing'|'refused'|'unreachable'}>} */
async function eachPage(connection,session,each,done) {
 if(!sessionLike(session)) return {state:'missing'};
 if(!reachable(connection)) return {state:'unreachable'};
 try {
  for(let page=0;page<searchedPages;page++) {
   const {response,result}=await manage(connection,pagePath(connection,session,page*messagePage,messagePage),{timeout:requestTime});
   if(response.status===404) return {state:'missing'};
   if(!response.ok) return {state:refusal(response)};
   if(!Array.isArray(result?.messages)) return {state:'unreachable'};
   const answer=each(result.messages,page);
   if(answer!==undefined) return answer;
   if(result.messages.length<messagePage) break;
  }
  return done();
 } catch { return {state:'unreachable'}; }
}
/** @param {any} connection @param {string} session @param {(message:any)=>boolean} matches
 * @returns {Promise<{state:'found',message:any,offset:number}|{state:'missing'|'refused'|'unreachable'}>} */
export async function findSessionMessage(connection,session,matches) {
 return eachPage(connection,session,(messages,page)=>{
  const at=messages.findLastIndex(matches);
  return at>=0?{state:/** @type {const} */('found'),message:messages[at],offset:page*messagePage+messages.length-1-at}:undefined;
 },()=>({state:/** @type {const} */('missing')}));
}
// Every message of a session as a page shows it (no image inlined), oldest first, for the files a Conversation's Files
// tab lists (#1331): the same pages a file is searched in (findSessionMessage), so the list holds every file a person can
// open from the thread and no other.
// shortcut: a session past those 1,000 messages lists none of its older files, which the thread could not open either;
// upgrade both with the file search when Conversations grow so long.
/** @param {any} connection @param {string} session
 * @returns {Promise<{state:'found',messages:any[]}|{state:'missing'|'refused'|'unreachable'}>} */
export async function readSessionAll(connection,session) {
 /** @type {any[][]} */ const pages=[];
 return eachPage(connection,session,messages=>{ pages.unshift(messages); return undefined; },()=>({state:/** @type {const} */('found'),messages:pages.flat()}));
}
// The tool calls of the turn that starts at `from` and reaches `to`, in order, as a reply's steps (#875): the session's
// own assistant messages beside it, never matched to it by time. Null when the turn made none.
/** @param {any[]} messages @param {number} from @param {number} to @returns {{list:import('../engine.mjs').RunStep[],seconds:number}|null} */
export function stepsBetween(messages,from,to) {
 const turn=turnsOf(messages.slice(from,to+1))[0];
 return turn?.steps.length?{list:turn.steps,seconds:turn.seconds}:null;
}

// A session's token use (#347), its detail's, read on its own request (ADR 0030): null when the Engine does not know the
// session or cannot be asked.
/** @param {any} connection @param {string} session @returns {Promise<import('../engine.mjs').SessionUsage|null>} */
export async function readSessionUsage(connection,session) {
 if(typeof session!=='string'||!sessionIdLike.test(session)||session.includes('..')||!reachable(connection)) return null;
 try {
  const {response,result}=await manage(connection,`/api/sessions/${encodeURIComponent(session)}${query(connection.profile)}`,{timeout:requestTime});
  return response.ok?usageOf(result):null;
 } catch { return null; }
}

// Whether the Engine still holds one session (#881): the slow drift check confirms each session the paged list did not
// show before its row is forgotten, since a session that moved between pages while the list was read is not gone.
// `missing` only when the Engine answers 404 for it on its profile; anything else is `unreachable`.
/** @param {any} connection @param {string} session @returns {Promise<'found'|'missing'|'unreachable'>} */
export async function sessionHeld(connection,session) {
 if(typeof session!=='string'||!sessionIdLike.test(session)||session.includes('..')||!reachable(connection)) return 'unreachable';
 try {
  const {response}=await manage(connection,`/api/sessions/${encodeURIComponent(session)}${query(connection.profile)}`,{timeout:requestTime});
  return response.ok?'found':response.status===404?'missing':'unreachable';
 } catch { return 'unreachable'; }
}

/** @returns {Promise<import('../engine.mjs').SessionRead>} */
export async function readSession(connection,session) {
 const none=state=>({state,turns:null,usage:null});
 if(typeof session!=='string'||!sessionIdLike.test(session)||session.includes('..')) return none('missing');
 if(!reachable(connection)) return none('unreachable');
 try {
  // The session's token use (#347) is its detail's, read beside the messages; unknown when it cannot be read.
  const totals=manage(connection,`/api/sessions/${encodeURIComponent(session)}${query(connection.profile)}`,{timeout:requestTime})
   .then(({response,result})=>response.ok?usageOf(result):null,()=>null);
  const messages=[];
  for(let page=0;page<sessionPages;page++) {
   const {response,result}=await manage(connection,`/api/sessions/${encodeURIComponent(session)}/messages${query(connection.profile)}&order=oldest&limit=${sessionPage}&offset=${page*sessionPage}&inline_images=false`,{timeout:requestTime});
   if(response.status===404) return none('missing');
   if(!response.ok) return none(refusal(response));
   if(!Array.isArray(result?.messages)) return none('unreachable');
   messages.push(...result.messages);
   if(result.messages.length<sessionPage) break;
  }
  return {state:'found',turns:turnsOf(messages),usage:await totals};
 } catch { return none('unreachable'); }
}

// An Agent's token use (#347) is its profile's own, never counted by gtmworks: the management listener's usage
// analytics (v0.23.0 GET /api/analytics/usage?profile=&days=, hermes_cli/web_routers/analytics.py), summed over the
// sessions the profile started in the last `days` (1 to 365). A sum Hermes leaves empty is zero. #32: its by_model rows
// are kept as each model's own count, without `estimated_cost` or any other price; Hermes merges auxiliary usage into
// them, so their sum can pass the totals above and is never added to it.
export async function readUsage(connection,days) {
 const none=state=>({state,input:null,output:null,sessions:null,models:null});
 if(!Number.isSafeInteger(days)||days<1||days>365) return none('unreachable');
 if(!reachable(connection)) return none('unreachable');
 return profileUsage(connection,days);
}
/** @param {any} connection @param {number} days */
async function profileUsage(connection,days) {
 const none=state=>({state,input:null,output:null,sessions:null,models:null});
 try {
  const {response,result}=await manage(connection,`/api/analytics/usage${query(connection.profile)}&days=${days}`,{timeout:requestTime});
  if(response.status===404) return none('missing');
  if(!response.ok) return none(refusal(response));
  const total=value=>value===null||value===undefined?0:count(value)?value:null;
  const [input,output,sessions]=[result?.totals?.total_input,result?.totals?.total_output,result?.totals?.total_sessions].map(total);
  const models=(Array.isArray(result?.by_model)?result.by_model:[]).flatMap(row=>{
   if(typeof row?.model!=='string'||!row.model) return [];
   const [eachInput,eachOutput,eachSessions]=[row.input_tokens,row.output_tokens,row.sessions].map(total);
   return eachInput===null||eachOutput===null||eachSessions===null?[]:[{model:row.model,input:eachInput,output:eachOutput,sessions:eachSessions}];
  });
  return input===null||output===null||sessions===null?none('unreachable'):{state:'found',input,output,sessions,models};
 } catch { return none('unreachable'); }
}
