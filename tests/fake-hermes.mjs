import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { readFileSync } from 'node:fs';
import { load } from 'js-yaml';
import { noteRoute } from './engine-routes.mjs';
import { managedPlatforms, managedToolsets, noAgentGets } from '../lib/agent-toolsets.mjs';
import { sharedSkillNames } from '../lib/shared-skills.mjs';
import { chatSocket, labelsOf } from './fake-hermes-socket.mjs';
// #422: the pinned release's line for a Run on an Engine with no model provider (api_server_runs.py, the provider-auth
// failure's user_text around AuthError no_provider_configured in hermes_cli/auth.py).
// The Engine's own row that closes a lost turn once it is discarded (agent/turn_failure_copy.py PARTIAL_FAILED_TURN_NOTICE,
// docs/engine-probes/lost-turn.md).
export const lostTurnNotice='This turn did not complete. Some actions may already have run; verify their effects before resending.';
export const noProviderError='⚠️ Provider authentication failed: Hermes is not connected to any AI provider yet. Run `hermes model` to pick one, type `/login` in chat, or add a key with `hermes auth add <provider>`. (Advanced: put an API key such as OPENROUTER_API_KEY in /opt/data/.env.)';
// A Run that failed before its turn began names that failure in its record with this plain line only
// (gateway/run_turn_runner.py _resolution_failure_reply, locales/en.yaml gateway.errors.no_credentials): the cause's own
// words ride on the run.failed event's error alone, which is where gtmworks reads no_provider_configured (#1101).
export const noProviderCopy='⚠️ I couldn\'t connect to the AI model service, so this message wasn\'t processed. Use /login to sign in again, or /model to pick a different model. If it keeps failing, run `hermes doctor` on the host.';
// #457: the pinned release's lines for a Run whose model call cannot succeed on a retry, in the Run record's output
// (agent/turn_failure_copy.py, agent/turn_recovery.py). A failed Run carries no error code, only that English text.
export const creditExhaustedError='Billing or credits exhausted: HTTP 400: Your credit balance is too low to access the Anthropic API. Add credits in the Anthropic Console, then retry.';
export const apiKeyRefusedError='Anthropic rejected your API key, so the model can\'t be reached. Add a new key with `hermes auth add anthropic`, or sign in again.';
export const signInRefusedError='Anthropic rejected your sign-in, so the model can\'t be reached. Sign in again with `hermes login`.';
export const modelMissingError='Model \'claude-fable\' isn\'t available on Anthropic. Pick another model with `hermes model`.';
// #642, measured on the pinned release with a ChatGPT account answering HTTP 429 usage_limit_reached (resets_in_seconds
// 435483): the first Run's exhausted copy (agent/turn_failure_copy.py exhausted_copy, with turn_recovery.py
// _stamp_limit_reset's last line), and every later Run's, which the Engine answers without a model call once the account
// is marked exhausted (gateway/run.py _rate_limit_reply, locales/en.yaml gateway.errors.usage_limit_resets).
export const usageLimitFirstError='ChatGPT or Codex Subscription rate-limited every one of 3 attempts — its usage limit resets in ~121h. Send /retry after that, or switch models with /model. To avoid this in future, add a backup provider with `hermes fallback add`.\n\nProvider said: HTTP 429: The usage limit has been reached\n\nLimit resets at 19:24 (in 120h 58m).';
export const usageLimitError='⏱️ The AI model service\'s usage limit is reached; it resets in ~121h. Use /retry after that, or /model to switch models.';
export const failedRunText='Something else went wrong while the model was answering.';
// #1056: the main Agent's profile, `co-<company id>` (lib/agent-toolsets.mjs), the one profile the bundled plugin offers its
// tool on, as the product's plugin registers it.
const MAIN_PROFILE=/^co-[0-9a-f]{32}$/;
/** @param {any} settings @param {string} name */
const pluginLoaded=(settings,name)=>settings.bundledPlugin===true||settings.pluginsLoaded.has(name);
/** @param {any} settings @param {string} name */
const pluginToolOffered=(settings,name)=>pluginLoaded(settings,name)&&MAIN_PROFILE.test(name);
/** @param {any} settings @param {string} name */
const pluginDescription=(settings,name)=>settings.bundledPlugin===true?settings.bundledPluginDescription:settings.pluginsLoaded.get(name);
// #712: one grab of a Screen, as the pinned Engine's display.thumbnail sends it (tools/bot_desktop/thumbnail.py: a JPEG
// data URL): a 16 by 10 JPEG whose comment names the grab, so every grab is a picture of its own.
const screenJpeg=Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCAAKABADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDGooor6Q8w/9k=','base64');
/** @param {string} viewer */
// The kind of one request to the fake Engine (#762): a Run's start, read, events or other control, a session read,
// memory, a soul, skills, apps (MCP), or other.
/** @param {string} method @param {string} url */
export function requestKind(method,url) {
 const path=url.split('?')[0].replace(/^\/p\/[^/]+/,'');
 if(path==='/v1/runs'&&method==='POST') return 'runStart';
 if(/^\/v1\/runs\/[^/]+\/events$/.test(path)) return 'runEvents';
 if(/^\/v1\/runs\/[^/]+$/.test(path)&&method==='GET') return 'runRead';
 if(path.startsWith('/v1/runs')) return 'runControl';
 if(path.startsWith('/api/sessions')) return 'session';
 if(path.startsWith('/api/memory')||path.startsWith('/api/learning')) return 'memory';
 if(/^\/api\/profiles\/[^/]+\/soul$/.test(path)) return 'soul';
 if(path.startsWith('/api/skills')) return 'skills';
 if(path.startsWith('/api/mcp')) return 'apps';
 return 'other';
}
export const viewerHash=viewer=>createHash('sha256').update(viewer).digest('hex').slice(0,12);
/** @param {number} grab */
export function screenFrame(grab) {
 const note=Buffer.from(`grab ${grab}`);
 return Buffer.concat([screenJpeg.subarray(0,2),Buffer.from([0xff,0xfe,0,note.length+2]),note,screenJpeg.subarray(2)]);
}
// The pinned release's Kanban board (spec #831; hermes_cli/kanban_workflow.py DEFAULT_WORKFLOW, hermes_cli/kanban_db.py
// Task): its statuses in column order, and its tasks as the Task dataclass holds them. A test puts a task on it with
// `task(fields)` (an id `t_` and eight hex digits, as _new_task_id makes), links a child to the parent it waits for with
// `link`, and comments with `comment`; `board()` is GET /board's answer. Each change is a row of its append-only
// `events` (kanban_db.py task_events: an id, the task, its Run, its kind and payload), which the board's event socket
// tails and GET /tasks/{id} lists; a test moves a task to another status with `move`, as a worker or another person
// would, records any other change with `event`, and gives a task its Runs with `run` (the Run dataclass). A Card whole
// is `detail(id)`, GET /tasks/{id}'s answer.
// A Card an Agent made in a Run with kanban_create (#844) subscribes the Run's session (`subscribe`, the Engine's
// _maybe_auto_subscribe): once the Card is done, `told` is given the task, that session and its summary, as the Engine's
// notifier wakes the session that made it (docs/engine-probes/kanban-board.md, section 5).
export const kanbanStatuses=['triage','todo','scheduled','ready','running','blocked','review','done'];
function kanbanBoard() {
 const tasks=/** @type {any[]} */([]);
 const links=/** @type {{parent_id:string,child_id:string}[]} */([]);
 const comments=/** @type {{id:number,task_id:string,author:string,body:string,created_at:number}[]} */([]);
 const events=/** @type {{id:number,task_id:string,run_id:number|null,kind:string,payload:any,created_at:number}[]} */([]);
 const runs=/** @type {any[]} */([]);
 // A person's file on a Card (#843; kanban_db.py task_attachments): its row, and its bytes as the Engine keeps them under
 // `/opt/data/kanban/attachments/<task>/<name>` (attachments_root), which `stored_path` names.
 const attachments=/** @type {{id:number,task_id:string,filename:string,stored_path:string,content_type:string|null,size:number,uploaded_by:string|null,created_at:number,body:Uint8Array}[]} */([]);
 let clock=Math.floor(Date.now()/1000);
 /** @param {string} task @param {string} kind @param {any} [payload] @param {number|null} [run] */
 const event=(task,kind,payload=null,run=null)=>{ events.push({id:events.length+1,task_id:task,run_id:run,kind,payload,created_at:++clock}); };
 const summaryOf=id=>runs.filter(run=>run.task_id===id&&run.summary).at(-1)?.summary??tasks.find(task=>task.id===id)?.latest_summary??null;
 const subscriptions=/** @type {Map<string,string>} */(new Map());
 return {tasks,links,comments,events,event,runs,attachments,
  // The Engine's one cap for a Card's file, the dashboard's, the tools' and the CLI's (KANBAN_ATTACHMENT_MAX_BYTES).
  attachmentLimit:25*1024*1024,
  /** A file on a Card, as the dashboard's upload stores it (upload_task_attachment). @param {string} task @param {{filename:string,body:string|Uint8Array,content_type?:string|null,uploaded_by?:string|null}} file */
  attach(task,{filename,body,content_type=null,uploaded_by='dashboard'}) {
   const bytes=typeof body==='string'?new TextEncoder().encode(body):body;
   const row={id:attachments.length+1,task_id:task,filename,stored_path:`/opt/data/kanban/attachments/${task}/${filename}`,content_type,size:bytes.byteLength,uploaded_by,created_at:++clock,body:bytes};
   attachments.push(row);
   event(task,'attached',{filename,size:row.size,by:uploaded_by});
   return row;
  },
  told:/** @type {((task:any,session:string,summary:string|null)=>void)|null} */(null),
  /** @param {string} id @param {string} session */
  subscribe(id,session) { subscriptions.set(id,session); },
  /** @param {string} id @param {string} status */
  move(id,status) {
   const task=tasks.find(found=>found.id===id); if(!task) return;
   task.status=status; if(status==='done') task.completed_at=++clock;
   event(id,'status',{status});
   if(status==='done'&&subscriptions.has(id)) this.told?.(task,/** @type {string} */(subscriptions.get(id)),summaryOf(id));
  },
  /** @param {Record<string,any>} fields */
  task(fields) {
   const at=++clock;
   const task={id:`t_${randomUUID().replaceAll('-','').slice(0,8)}`,title:'',body:null,assignee:null,status:fields.assignee?'ready':'todo',priority:0,created_by:'dashboard',
    created_at:at,started_at:null,completed_at:null,workspace_kind:'scratch',workspace_path:null,claim_lock:null,claim_expires:null,tenant:null,branch_name:null,
    project_id:null,result:null,idempotency_key:null,consecutive_failures:0,worker_pid:null,last_failure_error:null,max_runtime_seconds:null,
    last_heartbeat_at:null,current_run_id:null,workflow_template_id:null,current_step_key:null,skills:null,model_override:null,provider_override:null,
    reasoning_effort:null,max_retries:null,goal_mode:false,goal_max_turns:null,session_id:null,block_kind:null,block_recurrences:0,completion_contract:null,...fields};
   if(task.status==='done'&&task.completed_at==null) task.completed_at=at;
   tasks.push(task);
   event(task.id,'created',{assignee:task.assignee,status:task.status});
   return task;
  },
  /** @param {string} task @param {Record<string,any>} fields */
  run(task,fields={}) {
   const run={id:runs.length+1,task_id:task,profile:null,step_key:null,status:'running',claim_lock:null,claim_expires:null,worker_pid:null,max_runtime_seconds:null,
    last_heartbeat_at:null,started_at:++clock,ended_at:null,outcome:null,summary:null,metadata:null,error:null,...fields};
   runs.push(run);
   return run;
  },
  // GET /tasks/{id} (get_task): the task with its full latest summary, its comments, events, attachments, links (each
  // linked task's id, title and status), its children's results and its Runs; null for a task that is not there.
  /** @param {string} id */
  detail(id) {
   const task=tasks.find(found=>found.id===id);
   if(!task) return null;
   const parents=links.filter(link=>link.child_id===id).map(link=>link.parent_id).sort();
   const children=links.filter(link=>link.parent_id===id).map(link=>link.child_id).sort();
   const linked=[...new Set([...parents,...children])].map(other=>tasks.find(found=>found.id===other)).filter(Boolean);
   return {task:{...task,latest_summary:summaryOf(id),current_run_started_at:null},
    comments:comments.filter(comment=>comment.task_id===id),events:events.filter(event=>event.task_id===id),attachments:attachments.filter(row=>row.task_id===id).map(({body:_,...row})=>row),
    links:{parents,children},link_tasks:linked.map(other=>({id:other.id,title:other.title,status:other.status})),
    child_results:children.map(child=>tasks.find(found=>found.id===child)).filter(Boolean).map(child=>({id:child.id,title:child.title,status:child.status,latest_summary:summaryOf(child.id),result:child.result})),
    runs:runs.filter(run=>run.task_id===id)};
  },
  /** @param {string} parent @param {string} child */
  link(parent,child) { links.push({parent_id:parent,child_id:child}); },
  // PATCH /tasks/{id} with a status (#842; plugin_api.py _patch_status, kanban_db.py archive_task, complete_task and
  // _set_status_direct): `archived` closes an open Run as `reclaimed` (the Engine stops its worker) and frees every Card
  // that waited for it; a move back from the archive is to triage, todo or ready (kanban_workflow.py ARCHIVED), and
  // re-gates the Cards that wait for it; `done` completes a ready, running, blocked or review Card with its summary.
  // A person's move (#838): `ready` from `blocked` or `scheduled` lets the Card go on (unblock_task, the failure counter
  // starting again), `scheduled` parks it from todo, ready, running or blocked where the dispatcher does not start it
  // (schedule_task, an open Run ending `scheduled`), and `running` is the dispatcher's alone.
  // A person's drop (#837): leaving `review` for `ready` or `todo` reopens it to its implementer (reopen_review_task), a
  // Card goes back to `todo` rather than `ready` while a Card it waits for is open, and `blocked` or `review` are taken
  // only from `ready` or `running`; a refusal for an open parent names it, as the Engine's does.
  // Answers null when done, or the Engine's refusal. `delete` is DELETE /tasks/{id}, which gtmworks never asks.
  /** @param {string} id @param {string} status @param {{summary?:string|null,result?:string|null}} [fields] @returns {{code:number,detail:string}|null} */
  status(id,status,{summary=null,result=null}={}) {
   const task=tasks.find(found=>found.id===id);
   const satisfied=other=>links.filter(link=>link.child_id===other).every(link=>['done','archived'].includes(tasks.find(found=>found.id===link.parent_id)?.status));
   const refused=detail=>({code:409,detail});
   const open=runs.find(run=>run.task_id===id&&run.ended_at==null);
   const children=links.filter(link=>link.parent_id===id).map(link=>tasks.find(found=>found.id===link.child_id)).filter(Boolean);
   if(!task) return {code:404,detail:`task ${id} not found`};
   if(status==='running') return {code:400,detail:'running is set by the dispatcher'};
   const landing=satisfied(id)?'ready':'todo';
   if(status==='ready'&&['blocked','scheduled'].includes(task.status)) {
    Object.assign(task,{status:landing,current_run_id:null,consecutive_failures:0,last_failure_error:null});
    event(id,'unblocked',landing==='ready'?null:{status:landing});
    return null;
   }
   // A review sent back (#839) or dropped out of review (#837; reopen_review_task): `ready` or `todo` from `review` goes
   // back to the implementer the latest review_requested names, as review_reopened, landing in `todo` while a Card it
   // waits for is open.
   if((status==='ready'||status==='todo')&&task.status==='review') {
    const implementer=events.filter(row=>row.task_id===id&&row.kind==='review_requested').at(-1)?.payload?.implementer??null;
    Object.assign(task,{status:landing,current_run_id:null,claim_lock:null,claim_expires:null,worker_pid:null,...implementer?{assignee:implementer}:{}});
    event(id,'review_reopened',implementer?{status:landing,implementer}:landing==='ready'?null:{status:landing});
    return null;
   }
   if(status==='blocked'||status==='review') {
    if(!['ready','running'].includes(task.status)||status==='review'&&!satisfied(id)) return refused(`status transition to '${status}' not valid from current state`);
    if(open) Object.assign(open,{status:'done',outcome:status==='blocked'?'blocked':'review_requested',ended_at:++clock});
    Object.assign(task,{status,claim_lock:null,claim_expires:null,worker_pid:null,current_run_id:null});
    event(id,status==='blocked'?'blocked':'review_requested',null,open?.id??null);
    return null;
   }
   if(status==='scheduled') {
    if(!['todo','ready','running','blocked'].includes(task.status)) return refused(`status transition to 'scheduled' not valid from current state`);
    if(open) Object.assign(open,{status:'scheduled',outcome:'scheduled',ended_at:++clock});
    Object.assign(task,{status:'scheduled',claim_lock:null,claim_expires:null,worker_pid:null,current_run_id:null});
    event(id,'scheduled',{reason:null},open?.id??null);
    return null;
   }
   if(status==='archived') {
    if(task.status==='archived') return refused(`status transition to 'archived' not valid from current state`);
    if(open) Object.assign(open,{status:'reclaimed',outcome:'reclaimed',summary:'task archived with run still active',ended_at:++clock});
    Object.assign(task,{status:'archived',claim_lock:null,claim_expires:null,worker_pid:null,current_run_id:null});
    event(id,'archived',null,open?.id??null);
   } else if(['triage','todo','ready'].includes(status)) {
    if(status==='ready'&&!satisfied(id)) return refused(`Cannot move to 'ready': blocked by parent(s) not done`);
    if(open) Object.assign(open,{status:'reclaimed',outcome:'reclaimed',summary:`status changed to ${status} (dashboard/direct)`,ended_at:++clock});
    const reopened=['done','archived'].includes(task.status);
    Object.assign(task,{status,claim_lock:null,claim_expires:null,worker_pid:null});
    event(id,'status',{status,requested_status:status},open?.id??null);
    if(reopened) for(const child of children) if(['ready','review','running','done'].includes(child.status)) { child.status='todo'; event(child.id,'status',{status:'todo'}); }
   } else if(status==='done') {
    if(!satisfied(id)) return refused(`cannot move ${id} to 'done': unsatisfied parent dependencies; complete the parents first (done or archived)`);
    if(!['ready','running','blocked','review'].includes(task.status)) return refused(`status transition to 'done' not valid from current state`);
    if(task.status!=='review'&&!summary?.trim()&&!result?.trim()&&!task.result?.trim()) return {code:400,detail:'completion needs a summary or a result'};
    const closing=open??this.run(id,{status:'done',profile:task.assignee});
    Object.assign(closing,{status:'done',outcome:'completed',summary:summary??result,ended_at:++clock});
    Object.assign(task,{status:'done',result,completed_at:clock,claim_lock:null,claim_expires:null,worker_pid:null,current_run_id:null});
    event(id,'completed',null,closing.id);
   } else return {code:400,detail:`unknown status: ${status}`};
   // Cards that waited for this one go on once it is done or archived (recompute_ready).
   for(const child of children) if(child.status==='todo'&&satisfied(child.id)) { child.status='ready'; event(child.id,'promoted',null); }
   return null;
  },
  /** @param {string} id */
  delete(id) { const at=tasks.findIndex(found=>found.id===id); if(at<0) return false; tasks.splice(at,1); return true; },
  // recompute_ready: a `todo` Card whose parents are all done or archived is `ready`.
  recompute() {
   for(const task of tasks.filter(found=>found.status==='todo')) {
    const parents=links.filter(link=>link.child_id===task.id).map(link=>tasks.find(found=>found.id===link.parent_id));
    if(parents.every(parent=>parent&&['done','archived'].includes(parent.status))) { task.status='ready'; event(task.id,'promoted',null); }
   }
  },
  /** POST /links: a Card waits for another; a running Card, itself or a cycle is a 400. @param {string} parent @param {string} child @returns {[number,any]} */
  addLink(parent,child) {
   if(parent===child) return [400,{detail:'a task cannot depend on itself'}];
   const [up,down]=[tasks.find(found=>found.id===parent),tasks.find(found=>found.id===child)];
   if(!up||!down) return [400,{detail:`unknown task(s): ${[up?null:parent,down?null:child].filter(Boolean).join(', ')}`}];
   if(down.status==='running') return [400,{detail:`cannot link ${parent} -> ${child}: child is already running`}];
   const above=(/** @type {string} */ id,/** @type {Set<string>} */ seen=new Set())=>{ for(const link of links.filter(found=>found.child_id===id)) { if(seen.has(link.parent_id)) continue; seen.add(link.parent_id); above(link.parent_id,seen); } return seen; };
   if(above(parent).has(child)) return [400,{detail:`linking ${parent} -> ${child} would create a cycle`}];
   if(!links.some(link=>link.parent_id===parent&&link.child_id===child)) { links.push({parent_id:parent,child_id:child}); event(child,'linked',{parent,child}); }
   const gated=!['done','archived'].includes(up.status)&&down.status==='ready';
   if(gated) down.status='todo';
   return [200,{ok:true,gated}];
  },
  /** DELETE /links @param {string} parent @param {string} child */
  removeLink(parent,child) {
   const at=links.findIndex(link=>link.parent_id===parent&&link.child_id===child);
   if(at<0) return {ok:false};
   links.splice(at,1); event(child,'unlinked',{parent,child}); this.recompute();
   return {ok:true};
  },
  /** @param {string} task @param {string} author @param {string} body */
  comment(task,author,body) { comments.push({id:comments.length+1,task_id:task,author,body,created_at:++clock}); event(task,'commented',{author,len:body.length}); },
  // The Engine's own stop for an open Run (reclaim_task, #838): the worker and its Run end `reclaimed`, the claim is
  // released, the failure counter starts again and the Card goes back to `ready`; false for a Card with no open Run.
  /** @param {string} id @param {string|null} [reason] */
  reclaim(id,reason=null) {
   const task=tasks.find(found=>found.id===id);
   if(!task||task.status!=='running'&&!task.claim_lock) return false;
   const open=runs.find(run=>run.task_id===id&&run.ended_at==null);
   if(open) Object.assign(open,{status:'reclaimed',outcome:'reclaimed',ended_at:++clock,error:reason?`manual_reclaim: ${reason}`:null});
   // A reviewer's Run goes back to review (_retry_status_for_run: the Run's claim came from `review`), #839.
   const fromReview=open&&events.some(row=>row.kind==='claimed'&&row.run_id===open.id&&row.payload?.source_status==='review');
   Object.assign(task,{status:fromReview?'review':'ready',claim_lock:null,claim_expires:null,worker_pid:null,current_run_id:null,consecutive_failures:0,last_failure_error:null});
   event(id,'reclaimed',{manual:true,reason},open?.id??null);
   return true;
  },
  // An Agent parks its own Card for later (#906; kanban_tools.py kanban_schedule, kanban_db.py schedule_task): its open
  // Run ends `scheduled` with the reason as its summary, and the `scheduled` event names that Run.
  /** @param {string} id @param {string|null} [reason] */
  schedule(id,reason=null) {
   const task=tasks.find(found=>found.id===id); const open=runs.find(run=>run.task_id===id&&run.ended_at==null); if(!task||!open) return;
   Object.assign(open,{status:'scheduled',outcome:'scheduled',ended_at:++clock,summary:reason});
   Object.assign(task,{status:'scheduled',claim_lock:null,claim_expires:null,worker_pid:null,current_run_id:null});
   event(id,'scheduled',{reason},open.id);
  },
  // A review on the Engine, as its Agents do it (#839; kanban_db.py request_review, request_changes, complete_task): the
  // worker hands its work in (`requestReview`: its open Run, or one of no length, ends review_requested with its summary,
  // the Card in review); the Engine's tick starts a reviewing Agent on it (`claimReview`: a Run claimed from review, on
  // the Card's own Agent unless another is named); and that Agent passes it (`reviewerPasses`, kanban_complete: done) or
  // returns it with a reason (`reviewerReturns`, kanban_request_changes: ready again, on the implementer).
  /** @param {string} id @param {string} summary */
  requestReview(id,summary) {
   const task=tasks.find(found=>found.id===id); if(!task) return;
   const open=runs.find(run=>run.task_id===id&&run.ended_at==null);
   const ended=open?Object.assign(open,{status:'review',outcome:'review_requested',ended_at:++clock,summary}):this.run(id,{profile:task.assignee,status:'review',outcome:'review_requested',summary});
   if(!open) ended.ended_at=ended.started_at;
   Object.assign(task,{status:'review',claim_lock:null,claim_expires:null,worker_pid:null,current_run_id:null});
   event(id,'review_requested',{summary,implementer:ended.profile,reviewer:null},ended.id);
  },
  /** @param {string} id @param {string|null} [profile] */
  claimReview(id,profile=null) {
   const task=tasks.find(found=>found.id===id); if(!task||task.status!=='review') return null;
   const opened=this.run(id,{profile:profile??task.assignee,claim_lock:`fake:${id}`});
   Object.assign(task,{status:'running',claim_lock:`fake:${id}`,current_run_id:opened.id});
   event(id,'claimed',{assignee:opened.profile,run_id:opened.id,source_status:'review'},opened.id);
   return opened;
  },
  /** @param {string} id @param {string} summary */
  reviewerPasses(id,summary) {
   const task=tasks.find(found=>found.id===id); const open=runs.find(run=>run.task_id===id&&run.ended_at==null); if(!task||!open) return;
   Object.assign(open,{status:'done',outcome:'completed',ended_at:++clock,summary});
   Object.assign(task,{status:'done',completed_at:++clock,claim_lock:null,current_run_id:null,consecutive_failures:0});
   event(id,'completed',{summary},open.id);
   if(subscriptions.has(id)) this.told?.(task,/** @type {string} */(subscriptions.get(id)),summary);
  },
  /** @param {string} id @param {string} reason */
  reviewerReturns(id,reason) {
   const task=tasks.find(found=>found.id===id); const open=runs.find(run=>run.task_id===id&&run.ended_at==null); if(!task||!open) return;
   const implementer=events.filter(row=>row.task_id===id&&row.kind==='review_requested').at(-1)?.payload?.implementer??task.assignee;
   Object.assign(open,{status:'ready',outcome:'changes_requested',ended_at:++clock,summary:reason});
   Object.assign(task,{status:'ready',assignee:implementer,claim_lock:null,current_run_id:null});
   event(id,'changes_requested',{reason,implementer,reviewer:open.profile,status:'ready'},open.id);
  },
  // POST /tasks (create_task, #836): a Card made by a person on the dashboard. With an idempotency key it already holds on
  // a Card that is not archived, the Engine answers that Card again. `ready` unless asked for triage or a parent is not
  // done, an assignee or none (hermes_cli/kanban_db_graph.py initial_task_state).
  /** @param {Record<string,any>} body */
  create(body) {
   const key=typeof body.idempotency_key==='string'&&body.idempotency_key?body.idempotency_key:null;
   const again=key&&tasks.find(task=>task.idempotency_key===key&&task.status!=='archived');
   if(again) return again;
   const parents=Array.isArray(body.parents)?body.parents:[];
   const open=parents.some(parent=>tasks.find(task=>task.id===parent)?.status!=='done');
   const made=this.task({title:String(body.title).trim(),body:body.body??null,assignee:body.assignee||null,tenant:body.tenant??null,idempotency_key:key,
    status:body.triage?'triage':open?'todo':'ready'});
   for(const parent of parents) links.push({parent_id:parent,child_id:made.id});
   return made;
  },
  // Every PATCH /tasks/{id} body asked, in order (#842: a restore never leaves a Card ready with an Agent between moves).
  /** @type {{id:string,body:any}[]} */
  patches:[],
  // A PATCH /tasks/{id} this names is made, then its answer is lost (the connection closed), as a network drop would.
  /** @type {((id:string,body:any)=>boolean)|null} */
  loseAnswer:null,
  // Runs right after a reclaim the Engine made, before its answer, as a dispatcher tick landing between a person's Stop
  // and the caller's next call would (#1178).
  /** @type {((id:string)=>void)|null} */
  afterReclaim:null,
  // One dispatcher tick (dispatch_once): every `ready` Card with an Agent is claimed and its worker spawned, so it is
  // `running`; a Card with no Agent is never claimed. `ticks` counts the ticks asked for. The Engine's own tick runs
  // every 60 s; the fake runs one only when it is asked, through POST /dispatch or a test calling this. Each claim is a
  // `claimed` event, so a live board sees the Card start.
  // Each claim opens a Run on the Card's Agent (#838), and the worker's first prompt is kept in `prompts`, as the
  // Engine builds it (hermes_cli/kanban_db_context.py): its header line, its body and every comment under its author.
  ticks:0,
  prompts:/** @type {{task:string,run:number,profile:string,prompt:string}[]} */([]),
  dispatch() {
   this.ticks++;
   // A tick first promotes every Card whose parents are done (dispatch_once's recompute_ready).
   this.recompute();
   const spawned=tasks.filter(task=>task.status==='ready'&&task.assignee);
   for(const task of spawned) {
    const opened=this.run(task.id,{profile:task.assignee,claim_lock:`fake:${task.id}`});
    Object.assign(task,{status:'running',started_at:task.started_at??clock,claim_lock:`fake:${task.id}`,current_run_id:opened.id});
    event(task.id,'claimed',{assignee:task.assignee,run_id:opened.id},opened.id);
    const thread=comments.filter(comment=>comment.task_id===task.id).flatMap(comment=>[`comment from worker \`${comment.author}\`:`,comment.body,'']);
    this.prompts.push({task:task.id,run:opened.id,profile:task.assignee,prompt:[`# Kanban task ${task.id}: ${task.title}`,'','## Body',task.body??'','',...thread.length?['## Comment thread',...thread]:[]].join('\n')});
   }
   return {reclaimed:0,crashed:[],timed_out:[],auto_blocked:[],promoted:0,spawned:spawned.map(task=>[task.id,task.assignee,`/opt/data/kanban/workspaces/${task.id}`]),skipped_unassigned:[],skipped_nonspawnable:[]};
  },
  // GET /board (get_board): every task not archived, in its status's column, each with its link, comment and child counts
  // and its latest Run's summary; the queue columns by priority then age, Done newest finished first.
  board({archived=false}={}) {
   const counts=id=>({parents:links.filter(link=>link.child_id===id).length,children:links.filter(link=>link.parent_id===id).length});
   const progress=id=>{ const children=links.filter(link=>link.parent_id===id).map(link=>tasks.find(task=>task.id===link.child_id)).filter(Boolean);
    return children.length?{done:children.filter(child=>child.status==='done').length,total:children.length}:null; };
   const now=Math.floor(Date.now()/1000);
   const columns=[...kanbanStatuses,...archived?['archived']:[]].map(name=>{
    const listed=tasks.filter(task=>task.status===name).map(task=>({...task,age:{created_age_seconds:now-task.created_at,started_age_seconds:task.started_at==null?null:now-task.started_at,
     time_to_complete_seconds:task.completed_at==null?null:task.completed_at-(task.started_at??task.created_at)},latest_summary:summaryOf(task.id)?.slice(0,200)??null,current_run_started_at:null,
     link_counts:counts(task.id),comment_count:comments.filter(comment=>comment.task_id===task.id).length,progress:progress(task.id),warnings:null}));
    if(name==='done') listed.sort((a,b)=>(b.completed_at??0)-(a.completed_at??0)||(b.id<a.id?-1:1));
    else listed.sort((a,b)=>b.priority-a.priority||a.created_at-b.created_at);
    return {name,tasks:listed};
   });
   return {columns,tenants:[...new Set(tasks.flatMap(task=>task.tenant?[task.tenant]:[]))].sort(),assignees:[...new Set(tasks.flatMap(task=>task.assignee?[task.assignee]:[]))].sort(),
    latest_event_id:events.length,now};
  },
 };
}

// The Engine's own dashboard, small (#869; hermes_cli/web_server_dashboard.py mount_spa): its first page at `/` and at any
// page's path, with the absolute code addresses rewritten under the prefix a reverse proxy names (X-Forwarded-Prefix) and
// that prefix given to the page as __HERMES_BASE_PATH__; its code at /assets/, where the second page's code is asked
// for at the root, as the dashboard's lazily loaded pages ask (Probe B, docs/engine-probes/engine-dashboard.md); an API
// route, /api/status; and its live parts (#870), each a socket opened with a single-use ticket from
// POST /api/auth/ws-ticket: the chat, /api/ws, which says gateway.ready; its terminal, /api/pty, which writes a prompt;
// and the Kanban board's event stream, /api/plugins/kanban/events, which reports each Card made with
// POST /api/plugins/kanban/tasks by the Card's id, as Hermes does. The tickets and the board are the Engine's one store
// and one board (socketTickets, kanbanBoard above, spec #831), which gtmworks's own board reaches on the management
// listener's routes below: a ticket or a Card asked through the dashboard's gate (it names the prefix the gate serves
// the dashboard under) is kept with the dashboard's requests, not the management listener's. Every request needs the
// Engine's key, as the gated dashboard does. Answers whether the request was the dashboard's.
// #872: its themes, as Hermes keeps them (hermes_cli/web_routers/dashboard_ui.py): a built-in one and gtmworks's own file
// (scripts/engine-dashboard-theme.yaml, which every Engine reads), the active one in `settings.dashboardTheme` (gtmworks's,
// as scripts/engine-dashboard-theme.sh leaves a new Engine), GET /api/dashboard/themes and PUT /api/dashboard/theme. The
// page applies the active theme's palette to the root's custom properties and paints with them, as Hermes's
// ThemeProvider does, and reads its language only from localStorage['hermes-locale'], as Hermes's i18n does, Arabic right
// to left, with one word translated and the rest in English.
// From the repository root: Playwright compiles this file to CommonJS, where import.meta does not exist.
const gtmworksTheme=load(readFileSync('scripts/engine-dashboard-theme.yaml','utf8'));
const layer=value=>typeof value==='string'?{hex:value,alpha:1}:value;
const dashboardThemes=[
 {name:'default',label:'Hermes Teal',description:'Classic dark teal',definition:{palette:{background:layer('#041c1c'),midground:layer('#ffe6cb')}}},
 {name:gtmworksTheme.name,label:gtmworksTheme.label,description:gtmworksTheme.description,definition:{...gtmworksTheme,palette:{...gtmworksTheme.palette,background:layer(gtmworksTheme.palette.background),midground:layer(gtmworksTheme.palette.midground)}}},
];
const dashboardPage=prefix=>`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Hermes Agent - Dashboard</title><style>html,body{background-color:var(--background-base,#041c1c);color:var(--midground-base,#ffe6cb)}</style><script>window.__HERMES_BASE_PATH__=${JSON.stringify(prefix)};</script><script type="module" src="${prefix}/assets/index.js"></script></head><body><div id="root"></div></body></html>`;
const dashboardCode=`const base=window.__HERMES_BASE_PATH__||'';
const root=document.getElementById('root');
let locale='en'; try { if(localStorage.getItem('hermes-locale')==='ar') locale='ar'; } catch {}
document.documentElement.lang=locale; document.documentElement.dir=locale==='ar'?'rtl':'ltr';
async function dress(){
 const {themes,active}=await (await fetch(base+'/api/dashboard/themes')).json();
 const palette=(themes.find(theme=>theme.name===active)||themes[0]).definition.palette;
 document.documentElement.style.setProperty('--background-base',palette.background.hex);
 document.documentElement.style.setProperty('--midground-base',palette.midground.hex);
 const line=root.querySelector('#engine-theme'); if(line) line.textContent=active;
 const pick=root.querySelector('#pick-theme');
 if(pick&&!pick.options.length) { for(const theme of themes) pick.add(new Option(theme.label,theme.name)); pick.value=active; pick.addEventListener('change',async()=>{ await fetch(base+'/api/dashboard/theme',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:pick.value})}); dress(); }); }
}
async function draw(){
 const path=location.pathname.slice(base.length)||'/';
 if(path.startsWith('/sessions')){ const {render}=await import('/assets/sessions.js'); render(root); return; }
 root.innerHTML='<h1>Hermes dashboard</h1><nav><a id="to-sessions" href="'+base+'/sessions">'+(locale==='ar'?'الجلسات':'Sessions')+'</a></nav><p id="engine-status">Reading…</p><p id="engine-socket">Connecting…</p><p id="engine-theme">…</p><select id="pick-theme"></select>';
 dress();
 root.querySelector('#to-sessions').addEventListener('click',event=>{ event.preventDefault(); history.pushState(null,'',base+'/sessions'); draw(); });
 fetch(base+'/api/status').then(answer=>answer.json()).then(status=>{ root.querySelector('#engine-status').textContent='Engine '+status.version; });
 const ticket=await (await fetch(base+'/api/auth/ws-ticket',{method:'POST'})).json();
 const socket=new WebSocket((location.protocol==='https:'?'wss://':'ws://')+location.host+base+'/api/ws?ticket='+ticket.ticket);
 socket.addEventListener('message',event=>{ const line=root.querySelector('#engine-socket'); if(line) line.textContent=JSON.parse(event.data).type; });
 socket.addEventListener('close',()=>{ const line=root.querySelector('#engine-socket'); if(line) line.textContent='closed'; });
}
addEventListener('popstate',draw);
draw();
`;
const dashboardSessions='export function render(root){ root.innerHTML=\'<h1>Sessions</h1><p id="sessions-page">Every session of every Agent</p>\'; }\n';
function dashboardAnswer(settings,request,response) {
 const url=new URL(request.url||'/','http://management');
 const path=url.pathname;
 const page=path==='/'||path==='/sessions'||path.startsWith('/sessions/');
 const shared=(path==='/api/auth/ws-ticket'||path==='/api/plugins/kanban/tasks')&&request.headers['x-forwarded-prefix']!==undefined;
 if(!page&&!shared&&!path.startsWith('/assets/')&&path!=='/api/status'&&path!=='/api/dashboard/themes'&&path!=='/api/dashboard/theme') return false;
 const prefix=String(request.headers['x-forwarded-prefix']??'').replace(/\/$/,'');
 settings.dashboardRequests.push({method:request.method||'GET',path:request.url||'/',authorization:request.headers.authorization,cookie:request.headers.cookie,prefix});
 const answer=(status,type,body)=>{ response.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store'}); response.end(body); };
 if(request.headers.authorization!==`Bearer ${settings.key}`) { answer(401,'application/json','{"detail":"Unauthorized"}'); return true; }
 if(path==='/api/auth/ws-ticket'&&request.method==='POST') {
  const ticket=randomUUID().replaceAll('-',''); settings.socketTickets.set(ticket,Date.now()+30000);
  answer(200,'application/json',JSON.stringify({ticket,ttl_seconds:30}));
 }
 else if(path==='/api/plugins/kanban/tasks'&&request.method==='POST') {
  const chunks=[]; request.on('data',chunk=>chunks.push(chunk));
  request.on('end',()=>{
   let body=null; try { body=JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* no body */ }
   if(typeof body?.title!=='string'||!body.title.trim()) { answer(400,'application/json','{"detail":"title is required"}'); return; }
   answer(200,'application/json',JSON.stringify({task:settings.kanban.create(body)}));
  });
 }
 else if(page) answer(200,'text/html; charset=utf-8',dashboardPage(prefix));
 else if(path==='/assets/index.js') answer(200,'text/javascript',dashboardCode);
 else if(path==='/assets/sessions.js') answer(200,'text/javascript',dashboardSessions);
 else if(path==='/api/status') answer(200,'application/json',JSON.stringify({version:settings.version,gateway_running:true,gateway_busy:settings.gatewayBusy,active_agents:settings.gatewayBusy?1:0}));
 else if(path==='/api/dashboard/themes') answer(200,'application/json',JSON.stringify({themes:dashboardThemes,active:settings.dashboardTheme}));
 else if(path==='/api/dashboard/theme'&&request.method==='PUT') {
  const chunks=[]; request.on('data',chunk=>chunks.push(chunk)); request.on('end',()=>{
   const name=String(JSON.parse(Buffer.concat(chunks).toString()||'{}').name??'');
   if(!dashboardThemes.some(theme=>theme.name===name)) { answer(400,'application/json','{"detail":"Unknown theme"}'); return; }
   settings.dashboardTheme=name; answer(200,'application/json',JSON.stringify({ok:true,theme:name}));
  });
 }
 else answer(404,'application/json','{"error":"not found"}');
 return true;
}
// `host` is the loopback address both listeners take: a spec that needs the management listener on its fixed port 9119
// (the driver's default beside the Hermes address) takes an address of its own, so lanes never share that port. `port`
// fixes the gateway's (tests/lane.mjs laneHermes: the address the app under test is given).
export async function fakeHermes({port=0,managementPort=0,host='127.0.0.1'}={}) {
 // Run ids are unique across fakes, as Hermes's are: the database refuses a Member's run already used elsewhere (#287).
 const instance=randomUUID().slice(0,8);
 // Every route this fake is asked for, on either listener, once each, in the run's log (tests/engine-routes.mjs, #842).
 const routes=new Set();
 // Each run's event stream (#141; api_server_runs.py _RunStream): its numbered events in memory, the last `backlogLimit`
 // of them kept, and the readers following it. A null event is the stream's end, as in the pinned release.
 const streams=/** @type {Map<string,{backlog:{seq:number,event:any}[],next:number,ended:boolean,readers:Set<import('node:http').ServerResponse>}>} */(new Map());
 const frame=(/** @type {{seq:number,event:any}} */ {seq,event})=>`id: ${seq}\ndata: ${JSON.stringify({...event,seq})}\n\n`;
 const push=(/** @type {string} */ id,/** @type {any} */ event)=>{
  const stream=streams.get(id); if(!stream||stream.ended) return;
  const item={seq:stream.next++,event:event&&{...event,run_id:id,timestamp:event.timestamp??Date.now()/1000}};
  stream.backlog.push(item); while(stream.backlog.length>settings.backlogLimit) stream.backlog.shift();
  if(!event) stream.ended=true;
  for(const reader of stream.readers) if(event) reader.write(frame(item)); else reader.end(': stream closed\n\n');
 };
 // A run that ended sends its own end, stamped with the Engine's clock `runSeconds` after the run was made, then the
 // stream closes.
 const endEvents=(/** @type {string} */ id,/** @type {string} */ name,/** @type {Record<string,unknown>} */ fields={})=>{ if(streams.get(id)?.ended===false) { const run=settings.runs.find(each=>each.id===id); push(id,{event:name,...(run?{timestamp:run.created+settings.runSeconds}:{}),...fields}); push(id,null); } };
 // runs: one entry per run Hermes created; the same Idempotency-Key replays the same run.
 // What a Run's input says in words: the text part of its last message when it carries images (#155), or the message
 // itself, so a fake's reply, questions and approvals read a person's words as they always did.
 const inputText=input=>typeof input==='string'?input:Array.isArray(input)?(input.at(-1)?.content??[]).flatMap(part=>part.type==='text'?[part.text]:[]).join(''):String(input);
 const settings={version:'0.23.0',status:200,key:'test-only-key',features:{run_submission:true,run_events_sse:true},requests:/** @type {{method?:string,path?:string,authorization?:string,session?:string,idempotency?:string}[]} */([]),runs:/** @type {{id:string,profile?:string,key?:string,session?:string,sessionId?:string,lost?:boolean,discarded?:boolean,liveDone?:boolean,liveFailed?:boolean,turnStarted?:boolean,liveEnded?:boolean,released?:boolean,release?:(value?:unknown)=>void,input:any,instructions?:string,told?:string[],card?:{title:string,body?:string,assignee:string},history?:{role:string,content:string}[],body?:string,reads:number,stopped?:boolean,output?:string,asked:{prompt_id:string,question:string,choices:string[],multi_select:boolean,answer?:string,settled:'answered'|'expired'|null,live?:boolean}[],approvals:{request_id:string,description:string,command:string,kept:string[],choices:string[],choice?:string,settled:'answered'|'expired'|null,live?:boolean}[]}[]} */([]),pendingReads:0,loseStarts:0,restart:()=>{},unknownResolutions:/** @type {{run:string,body:string}[]} */([]),runsAtOnce:0,sessionQueueLimit:32,heldElsewhere:/** @type {((run:string)=>boolean)|null} */(null),openNow:0,openAtMost:0,answerDelay:0,managed:/** @type {{method?:string,path?:string}[]} */([]),managedFail:/** @type {((method:string,path:string)=>number|null)|null} */(null),managedDelay:/** @type {((method:string,path:string)=>number|PromiseLike<unknown>|null)|null} */(null),
  // The most rows a cron job's run history lists (#535: the pinned Engine lists 100 at most).
  cronRunsAtMost:100,startDelay:0,stallEvents:false,liveSteps:/** @type {(input:string)=>{tool:string,preview?:string|null,failed?:boolean}[]} */(()=>[]),livePace:10,liveHold:false,
  release(/** @type {string} */ id) { const run=settings.runs.find(each=>each.id===id); if(run) { run.released=true; run.release?.(); } },reply:/** @type {(input:string,answers:(string|null)[],choices:(string|null)[],told:{success:boolean,error?:string,name?:string,profile?:string}[])=>string} */(input=>`Reply to: ${input}`),
  // How a finished run ends and the usage it reports; a run cleared from runs is one Hermes lost (404).
  // A run first asks the questions `questions` gives for its input (clarify, #138), one at a time, as the pinned release
  // does: it stays running with the question in pending_controls until it is answered on the run's clarify route,
  // expires (expire(run), Hermes's clarify_timeout) or the run is stopped. The reply is given the answers. `answers`
  // keeps every clarify request's status and body. A question with `said` is asked in an assistant message that also
  // carries those words (#647): the run's session holds that message, its clarify call unanswered, while the run waits,
  // as the pinned release persists a tool-call turn before it runs the call (agent/turn_tool_round.py).
  questions:/** @type {(input:string)=>{question:string,choices?:string[],multi_select?:boolean,said?:string}[]} */(()=>[]),
  answers:/** @type {{run:string,status:number,body:any}[]} */([]),
  expire(run) { const waiting=settings.runs.find(found=>found.id===run)?.asked.find(asked=>!asked.settled); if(waiting) waiting.settled='expired'; return !!waiting; },
  // After its questions a run stops to ask before each action `approvals` gives for its input (#163), one at a time, as
  // the pinned release does (#1139, measured: gateway/session_pending_controls.py register, api_server_authority_runs.py
  // run_projection): its status is waiting_for_approval with the request in pending_controls (kind approval, its
  // prompt_id and execution_generation, command, description and choices, never its pattern keys, and no `approval` on
  // the record) until it is answered on the run's approval route, times out (expireApproval(run), the profile's
  // approvals.timeout) or the run is stopped. The reply is given each request's choice, null for one that timed out.
  // A request is a flagged command, kept under its `keys` (its description, or 'recursive delete' when that is blank),
  // which the request does not list, or with `app` an app's tool on an untrusted server, in the trust gate's own words
  // (tools/mcp_tool_handlers.py _ask_for_call). Always keeps the command's keys, or mcp:<server>/<tool>,
  // in the run's profile's command_allowlist (#166), and a later request whose kept key is there is not asked: it reads
  // as allowed (`standing`), as tools/approval.py _approval_scope does, at once after the list changes.
  approvals:/** @type {(input:string)=>{description?:string,command?:string,choices?:string[],keys?:string[],app?:{server:string,tool:string},said?:string}[]} */(()=>[]),
  // `permits` keeps every approval request's status and body; with `flatPermitErrors` the route answers a refusal's code
  // at the top of its body instead of under `error`. The route takes exactly the body the pinned release takes
  // (respond_run): {request_id, execution_generation, choice}, and refuses any other with 400 invalid_params.
  permits:/** @type {{run:string,status:number,body:any}[]} */([]),flatPermitErrors:false,
  // With `keptDelay` (ms), always keeps the request's keys after the route answered, one write per key that many ms apart,
  // as the pinned release does once the waiting Run wakes (tools/approval.py _persist_choice); 0 keeps them at once.
  keptDelay:0,
  // The Engine's chat on its JSON-RPC socket (#1462): fake-hermes-socket.mjs's state, set once the listeners are made.
  chat:/** @type {ReturnType<typeof chatSocket>['state']} */(/** @type {any} */(null)),
  // An approval held open at the Engine (#1125): the next one waits for the promise this gives, called with its Run.
  holdPermit:/** @type {((run:string)=>Promise<void>)|null} */(null),
  expireApproval(run) { const waiting=settings.runs.find(found=>found.id===run)?.approvals.find(asking=>!asking.settled); if(waiting) waiting.settled='expired'; return !!waiting; },
  ending:'completed',failure:/** @type {string|undefined} */(undefined),usage:/** @type {object|undefined} */({input_tokens:14000,output_tokens:12}),
  // The management listener (Hermes's dashboard, a second port): its profiles, and the status it answers with when
  // not 200. A profile made through it has its own Run API key, none until /api/env sets it, as in the pinned release.
  managementStatus:200,profiles:/** @type {Map<string,{soul:string,provider:string,model:string,key:string|null,config:any,credentials:Record<string,string>,display_name?:string|null,description?:string,description_auto?:boolean,bot_title?:string|null,env?:Record<string,string>}>} */(new Map()),failStep:/** @type {''|'model'|'env'|'config'} */(''),modelWriteDelay:0,
  managementRequests:/** @type {{method?:string,path?:string,authorization?:string,range?:string,body:any}[]} */([]),
  // gtmworks's plugin (#884; #1056): a file `/api/files/upload` writes lands in `files` and `fileBytes` as the Engine's
  // managed files routes write it (web_routers/files.py upload_managed_file). `bundledPlugin` says the plugin arrives with
  // the install, mounted read-only where the Engine scans its bundled plugins and enabled by the managed configuration
  // (#1039, questions 3 and 4): then it is loaded for every profile at the Engine's start, its toolset is offered to the
  // main Agent's profile alone (`MAIN_PROFILE`), no profile holds a copy or a line enabling it, and a profile's own
  // `plugins` write saves nothing (the managed layer pins the lists). Without it, the older per-profile place is modelled:
  // `/api/status` says whether the gateway works a turn now (`gatewayBusy`), `/api/gateway/restart` counts in `restarts`
  // and loads the plugin of every profile that holds its plugin.yaml and names it in `plugins.enabled` (`pluginsLoaded`).
  // Either way the plugin's own route keeps each profile's Owner sessions in `ownerSessions` and answers 404 Plugin not
  // found on a profile where the plugin is not loaded, as the dashboard does.
  bundledPlugin:false,bundledPluginDescription:'gtmworks: the plugin loaded with the install.',
  gatewayBusy:false,restarts:0,pluginsLoaded:/** @type {Map<string,string>} */(new Map()),
  ownerSessions:/** @type {Map<string,Map<string,{person:string,until:number,tools?:string[]}>>} */(new Map()),
  // #1108: each profile's servers asked through the plugin's route to restart from their saved entry, in the order asked,
  // with the entry each one held then; `serverRestartFail` answers 500 for `<profile>:<server>`.
  serverRestarts:/** @type {Map<string,{server:string,entry:any}[]>} */(new Map()),serverRestartFail:/** @type {Set<string>} */(new Set()),
  // #885: the Agent a Run asks the plugin's tool to make, chosen from the Run's input: only on a profile whose plugin is
  // loaded (`pluginsLoaded`), the Run calls gtmworks_make_agent inside its turn, after its live steps. As the plugin does
  // (lib/engine/gtmworks-plugin/__init__.py), the tool makes a profile `ag-<hex>` with the given name as its display
  // name, the speciality as its description and the instructions as its SOUL.md, starting from the calling profile's
  // model and tools, in a session marked as an Owner's (`ownerSessions`, a mark within its life) and with a name no
  // profile holds; any other call is refused with the plugin's reason. The Run's events report the call and its session
  // keeps the call and its answer. `agentsMade` lists each profile the tool made.
  agentAsks:/** @type {(input:string)=>{name:string,speciality:string,instructions:string}|null} */(()=>null),
  agentsMade:/** @type {string[]} */([]),
  // #1134: the setting a Run asks the plugin's settings tool to change, chosen from the Run's input as `agentAsks` is.
  // The tool finds an Agent of this Engine by the name people call it, writes its own profile the way the plugin does and
  // records the act the route answers; `settingActs` is that record, `agentSettingFails` makes the write fail with the
  // Engine's words. A refusal (an unmarked session, a held key, an unknown Agent) changes nothing and records nothing.
  settingAsks:/** @type {(input:string)=>{agent:string,setting:string,value:string}|null} */(()=>null),
  settingActs:/** @type {{id:string,tool:string,session:string,person:string,agent_profile:string,agent_name:string,setting:string,old:string|null,new:string|null,old_chars:number|null,new_chars:number|null,at:number}[]} */([]),
  agentSettingFails:/** @type {string|null} */(null),
  // #1352: the Routine a Run asks the plugin's routine tool to put on another Agent, chosen from the Run's input as
  // `agentAsks` is, and called after the make tool in the same turn. As the plugin does (gtmworks-plugin/routines.py), the
  // job is made on the named Agent's own profile with delivery `local`, never on the calling profile, and the act is
  // recorded in `settingActs`; a refusal (an unmarked session, the main Agent, an unknown Agent) makes and records nothing.
  teamRoutineAsks:/** @type {(input:string)=>{agent:string,name:string,prompt:string,schedule:string,timezone?:string}|null} */(()=>null),
  // #1164: a patch a Run's model makes with the Engine's own skill_manage, chosen from the Run's input and the Skills its
  // profile reads (`read(name)`, the text or null): only on a profile whose Runs are offered the skills toolset. As the
  // pinned release does (tools/skill_manager_tool.py _patch_skill, skill_manager_guards.py _locked_guard), the Skill is
  // found in the profile's own folder, then in each folder its skills.external_dirs names, and patched where it is; a
  // name the profile locked is refused whichever folder holds it, as is a text the Skill does not hold once. The Run's
  // events report the call and its session keeps the call and the answer.
  skillAsks:/** @type {(input:string,read:(name:string)=>string|null)=>{name:string,old_string:string,new_string:string}|null} */(()=>null),
  // #1031: the Engine's own `message_agent`, offered inside a Bot Chat turn only (the probe's question 6), chosen from
  // the turn's input: the Agent names another profile and its message. The asking turn keeps the call, the Engine's
  // `queued` answer and its own reply; the target's Bot Chat is made if it has none and holds the message under the
  // Engine's head (`Message from 🤖 <title> (@<profile>): `) with the target's reply; and the reply comes back into the
  // asker's Bot Chat as a `process_complete` notice, as `_persist_reply_when_done` writes it for a Run API sender.
  // Nothing wakes the asker, as the pinned Engine measured. `messageAgentReply` is what the target answers (the reply
  // function by default); `messageAgentFails` makes the delivery fail instead, its notice carrying the error.
  messageAsks:/** @type {(input:string)=>{target:string,message:string}|null} */(()=>null),
  messageAgentReply:/** @type {((message:string,target:string)=>string)|null} */(null),
  messageAgentFails:false,
  // #886: an Engine that cannot make the profile (the plugin's own words after "could not make the Agent: "), or null.
  // Each answer of the tool in a Run is given to `reply` as its fourth argument, so a test's main Agent can say it.
  agentMakeFails:/** @type {string|null} */(null),
  // The default profile's config and model sign-ins (a profile made through the listener keeps its own), and the
  // sign-in sessions Hermes runs: approve(session) finishes one as the person would in their browser. The Engine's own
  // config defaults and schema are what its config routes serve (#125); configWriteFail is a profile whose next config
  // write answers 500, as a profile home that cannot be written does.
  defaultConfig:/** @type {any} */({}),defaultCredentials:/** @type {Record<string,string>} */({}),
  // The root profile's credential pool (auth.json credential_pool), where `hermes auth add anthropic --type oauth` (the
  // install's `gtmworks sign-in claude`) puts a Claude subscription with no ~/.anthropic_oauth.json, so the Engine's own
  // sign-in status does not see it (#438).
  defaultPool:/** @type {Record<string,{id:string,label:string,auth_type:'oauth'|'api_key',source:string,priority:number,access_token:string,last_status?:string|null,place?:number,off?:boolean}[]>} */({}),
  // The pinned Engine with scripts/engine-pool-order.sh (#621): PUT /api/credentials/pool/<provider>/order puts the root's
  // rows of a provider in the Owner's order and marks those switched off. A Run on a subscription takes the first account
  // of its provider switched on and not exhausted; an account in `outOfQuota` answers it with a usage limit, so the Engine
  // marks it exhausted and sends the same model call on the next one, recording the move in `switches` (GET
  // /api/credentials/pool/switches), and the Run's one reply is made once on the account that answered (`answeredOn`).
  // With none left, the Run walks the fallback chain its profile's own config holds (#622; v0.23.0 `fallback_providers`
  // and the older `fallback_model`, loaded for every Run, agent/turn_recovery.py), once and in order: each entry's
  // provider's accounts in turn, recorded in `fallbacks`. With no chain, or every entry's accounts out of quota too, the
  // Run fails with `noAccountText`, the pinned Engine's exhausted rate-limit copy (agent/turn_failure_copy.py). Each model
  // call names the account and its provider (`modelCalls`).
  outOfQuota:/** @type {Set<string>} */(new Set()),switches:/** @type {{id:string,provider:string,from:string,to:string,at:number}[]} */([]),
  answeredOn:/** @type {Map<string,string>} */(new Map()),modelCalls:/** @type {{run:string,account:string,provider?:string,model?:string}[]} */([]),
  fallbacks:/** @type {{run:string,provider:string,model:string}[]} */([]),
  // A Run that finds every account already exhausted makes no model call and fails at once with the gateway's
  // usage-limit line instead (#642, measured), `usageLimitText`.
  usageLimitText:usageLimitError,
  noAccountText:usageLimitFirstError,
  configDefaults:/** @type {any} */({}),configSchema:/** @type {{fields:Record<string,any>,category_order:string[]}} */({fields:{},category_order:[]}),
  configWriteFail:/** @type {Set<string>} */(new Set()),
  // The image backends the Engine's picker lists for a profile (#1131; GET /api/tools/toolsets/image_gen/config and PUT
  // .../provider): a row is ready when the credential it names is there, the ChatGPT sign-in row by the root profile's,
  // which every profile reads. `id` is what the picker writes into `image_gen.provider`.
  imageBackends:/** @type {{name:string,id:string,post_setup?:string,signIn?:string,env?:string}[]} */([
   {name:'FAL.ai',id:'fal',env:'FAL_KEY'},
   {name:'OpenAI (Codex auth)',id:'openai-codex',post_setup:'openai_codex',signIn:'openai-codex'}]),
  envWriteFail:/** @type {Set<string>} */(new Set()),serverCreateFail:/** @type {Set<string>} */(new Set()),serverCreateDrop:/** @type {Set<string>} */(new Set()),serverCreateLost:/** @type {Set<string>} */(new Set()),configGarbleAt:/** @type {Map<string,number>} */(new Map()),serverDeleteFail:/** @type {Set<string>} */(new Set()),envDeleteFail:/** @type {Set<string>} */(new Set()),
  // A profile whose every management request is answered with this status (#937): 403 refuses it, 503 does not answer.
  profileStatus:/** @type {Map<string,number>} */(new Map()),
  // Audio (#162; hermes_cli/web_routers/audio.py 223-352): the sound the speak route answers with, the provider's refusal
  // text as a 400, an audio body past the driver's 4 MB cap (speakLarge), and the ElevenLabs list a profile's own key
  // unlocks. `speakRefusal` is what the shipped image answers with no speech package installed.
  speakDataUrl:'data:audio/mpeg;base64,SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjU5LjI3LjEwMAAAAAAAAAAAAAAA',
  speakRefusal:'',speakLarge:false,
  elevenLabsVoices:{available:true,voices:[{voice_id:'pNInz6obpgDQGcFmaJgB',name:'Rachel',label:'Rachel'},{voice_id:'21m00Tcm4TlvDq8ikWAM',name:'Bella',label:'Bella'}]},
  signInSessions:/** @type {Map<string,{provider:string,profile:string,status:string}>} */(new Map()),
  // Ignore the disabled list when reporting toolsets, as a Hermes that did not apply it would.
  ignoreDisabled:false,staleConfig:false,
  // An Agent's Screen (#712), per profile as the pinned Engine keeps it (tools/bot_desktop): running or not, the Engine's
  // `supported` and the programs the sandbox lacks, and who holds its lease (the Agent, or a person). The sandbox has one
  // display, so a start fails while another profile's Screen runs (sandbox_host.py: display :20). `screenCalls` keeps
  // every /api/ws request with the token it came with; `screenStartDelay` holds a start as the Engine's does while the
  // desktop comes up; `screenPictureUrl` replaces what a grab sends.
  // The Engine's own dashboard (#869): every request to its pages, code and API, with the key and the cookies it came with
  // and the prefix it was served under, and every socket it opened. See dashboardAnswer.
  dashboardRequests:/** @type {{method:string,path:string,authorization?:string,cookie?:string,prefix?:string,extensions?:string}[]} */([]),
  dashboardTheme:'gtmworks',dashboardSockets:/** @type {Set<import('ws').WebSocket&{path:string}>} */(new Set()),
  // What an Owner changed on the dashboard's other pages (#871): each messaging platform's switch and keys, the plugins
  // installed, whether webhooks are on and each webhook, and the main model.
  platforms:/** @type {Map<string,{enabled:boolean,env:Record<string,string>}>} */(new Map()),plugins:/** @type {Set<string>} */(new Set()),
  webhooksOn:false,webhooks:/** @type {Map<string,{name:string,prompt:string,deliver:string}>} */(new Map()),
  mainModel:/** @type {{provider:string,model:string}} */({provider:'auto',model:'default-model'}),
  screens:/** @type {Map<string,{running?:boolean,supported?:boolean,missing?:string[],holder?:'agent'|'human',viewer?:string|null}>} */(new Map()),
  screenCalls:/** @type {{method:string,params:any,token:string|null}[]} */([]),chatRefused:false,screenStartDelay:0,screenPictureUrl:/** @type {string|null} */(null),screenGrabs:0,
  // #713: the live stream (/api/display/ws, hermes_cli/web_routers/display.py): every ticket display.observe minted, and
  // every keyboard and pointer message that reached a Screen, which the Engine lets through only from the viewer holding
  // its lease (tools/bot_desktop/rfb_filter.py). `screenStreams` counts the streams open now.
  screenTickets:/** @type {Map<string,{profile:string,viewer:string,expires:number}>} */(new Map()),
  screenInputs:/** @type {{profile:string,viewer:string,kind:'key'|'pointer',down?:boolean,key?:number,x?:number,y?:number,mask?:number}[]} */([]),screenStreams:0,
  // Profiles the Run API answers 404 for, as Hermes does for one it does not serve; a removed profile joins them.
  unknownProfiles:/** @type {string[]} */([]),
  // The install's managed configuration (ADR 0040): the Engine applies it after every profile's own config, and a list
  // it names replaces the profile's own. The install always has it (scripts/engine-managed.yml); a test overrides it to
  // prove a profile cannot change it.
  managedConfig:/** @type {any} */({platform_toolsets:Object.fromEntries(managedPlatforms.map(platform=>[platform,[...managedToolsets]])),agent:{disabled_toolsets:[...noAgentGets]},
   approvals:{unattended_mode:'approve'},bot_desktop:{auto_start:true},skills:{auto_load:['company-knowledge','business-lines'],write_approval:false},memory:{write_approval:false}}),
  // The root profile's model block, which a new profile copies (hermes_cli/profiles.py, _seed_model_config); none
  // leaves a new profile with no model. A removal whose identity settlement stays pending still answers ok.
  seedModel:/** @type {{provider:string,model:string}|null} */(null),settlementPending:false,
  // The MCP catalogue the pinned release ships (optional-mcps/), the tools each app's server offers, the apps whose
  // server does not answer, and the OAuth sign-ins of apps (hermes_cli/web_routers/mcp.py): a sign-in's token stays on
  // disk when its server is removed, as in the pinned release. approveApps:false keeps a delivered sign-in waiting.
  catalog:['klaviyo','canva','notion','airtable','webflow','wordpress-com','amplitude','mixpanel','attio','close','calendly','figma','gamma','intercom'],
  catalogAuth:/** @type {Record<string,'oauth'|'none'>} */({}),catalogEnv:/** @type {Record<string,{name:string,prompt:string,required:boolean}[]>} */({}),
  serverTokens:/** @type {Map<string,string>} */(new Map()),
  appTools:/** @type {Record<string,string[]>} */({}),appErrors:/** @type {Record<string,string>} */({}),appVerdicts:/** @type {Record<string,unknown>} */({}),appsUnreachable:/** @type {Set<string>} */(new Set()),appTokens:/** @type {Set<string>} */(new Set()),approveApps:true,
  // #1363: `appTestPause` holds every server test, as the Engine's probe takes time: that many ms, or until a promise it
  // is settles. The Engine probes on one event loop and one probe ending cancels another under way, so a test begun while
  // another is held fails with it (500), and `appTestsAtOnce` is the most tests it held at once.
  appTestPause:/** @type {number|PromiseLike<unknown>} */(0),appTestsOpen:/** @type {Set<{cancelled:boolean}>} */(new Set()),appTestsAtOnce:0,
  appFlows:/** @type {Map<string,{server:string,profile:string,status:string,state:string,redirect:string}>} */(new Map()),appCallbacks:/** @type {string[]} */([]),appAuthScheme:/** @type {'https'|'http'} */('https'),
  // #1133: a sign-in Hermes's own connections tool left waiting, as the plugin's route finds it after the tool ran: by
  // `profile:server`, the state the flow expects. The tool's answer carries the vendor's link, and the plugin's relay
  // route hands the person's answer to it; a wrong state is the receiver's 400.
  oauthReceivers:/** @type {Map<string,string>} */(new Map()),
  // A vendor that refuses OAuth dynamic client registration (#914; Meta's Ads MCP): Hermes's sign-in start fails with the
  // vendor's answer unless the server's config names a fixed client (tools/mcp_oauth.py, oauth.client_id), and a
  // vendor's own sign-in page by server name, which the fixed client's id is sent to.
  dcrRefused:/** @type {Set<string>} */(new Set()),appAuthPages:/** @type {Record<string,string>} */({}),
  // A sign-in start that fails inside Hermes itself, with its own words (a fault of the Engine, not the vendor's).
  appAuthFailure:/** @type {{status:number,detail:string}|null} */(null),
  // Each profile's own Skills by name (their SKILL.md text), and the Skills each profile locked, as `profile:name`.
  skills:/** @type {Map<string,Map<string,string>>} */(new Map()),skillLocks:/** @type {Set<string>} */(new Set()),skillsOff:/** @type {Set<string>} */(new Set()),skillLockFail:false,lineSkillRemoveFail:false,
  // Skills whose rewrite the Engine refuses, by name, as a disk that fills mid-change does.
  skillWriteFail:/** @type {Set<string>} */(new Set()),
  // Skills whose rewrite the Engine keeps but answers as failed, as a write whose answer is lost on the way back.
  skillWriteLost:/** @type {Set<string>} */(new Set()),
  // Skills whose text the Engine refuses, by name, with its own sentence: as skill_manager_tool.py's checks of a
  // SKILL.md answer (its header, its description's length, its security scan), the route answers 400 with that sentence
  // as its detail and writes nothing (hermes_cli/web_routers/skills.py create_skill, update_skill_content). A body in
  // place of the sentence is answered as it is, for a 400 that carries no sentence.
  skillTextRefusals:/** @type {Map<string,string|object>} */(new Map()),
  // The provenance `GET /api/skills` reports for a profile's own Skill (`hub`, `bundled` or `agent`), as `profile:name`;
  // the shared folder's are always external. The Skills a profile learned on its own, whose learning graph node says
  // `createdBy:"agent"` (#180).
  skillProvenance:/** @type {Map<string,string>} */(new Map()),learnedSkills:/** @type {Map<string,Set<string>>} */(new Map()),
  // The skills hub (#1259, docs/engine-probes/skills-hub.md): what the hub's sources serve, by identifier (each with its
  // SKILL.md, its other files, its scan and a version, which a test raises to stand for an update); what each profile
  // installed from it, by name, as its hub lock file records it (the version taken, and whether its copy was changed
  // since); and the background actions an install, an update or an uninstall started, by the Engine's action name.
  // `hubSearchDown` is a hub whose online sources do not answer: only the official catalogue route lists anything.
  hubCatalogue:/** @type {Map<string,{name:string,description:string,source:string,trust_level:string,tags?:string[],text:string,files?:string[],verdict:string,policy:string,findings?:any[],version:number}>} */(new Map()),
  hubInstalled:/** @type {Map<string,Map<string,{identifier:string,source:string,trust_level:string,version:number,edited:boolean}>>} */(new Map()),
  hubActions:/** @type {Map<string,{pid:number,exit_code:number,lines:string[]}>} */(new Map()),hubSearchDown:false,
  // Each profile's memory (#350): the entries of its MEMORY.md and its USER.md, as the memory tool parses them (the
  // learning graph lists one node per entry, its id carrying the entry's position and a digest of its text).
  memory:/** @type {Map<string,{memory:string[],profile:string[]}>} */(new Map()),
  // Each profile's Routines (#31): its cron jobs, as the pinned release keeps them in the profile's own cron/jobs.json
  // (cron/jobs.py create_job). `cronOutcome` is how a run now ends ('ok' or 'error'). `routineAsks` names the Routine a
  // chat Run's input asks for: the Run makes it with the Engine's own cronjob tool, so only on a profile whose Runs are
  // offered that toolset, in that Run's own profile (tools/cronjob_tools.py).
  // `cronRunTakes` (ms) is how long a run now lasts: the pinned release answers the trigger only when the run has ended
  // (web_routers/cron.py _trigger_cron_job_sync), its session listed as active meanwhile, and a second trigger while it
  // runs is 409 (#1356). `finishCronRuns()` ends every held run now, so a test holds a long run without waiting it out.
  // `loseCronTriggers` of them close unanswered once the run has started; `silentCronTriggers` of them start no run and
  // never answer, as an Engine that does not answer; `cronRunsMalformed` answers the run history in a shape it never has.
  cron:/** @type {Map<string,any[]>} */(new Map()),cronOutcome:/** @type {'ok'|'error'} */('ok'),loseCronCreates:0,loseCronEdits:0,cronRunTakes:0,loseCronTriggers:0,silentCronTriggers:0,cronRunsMalformed:false,
  cronHeld:/** @type {Set<()=>void>} */(new Set()),finishCronRuns(){ for(const end of [...this.cronHeld]) end(); },
  // What each run now used (#1258), and the job fields a change leaves as they were, as an Engine that did not keep them.
  cronRunsUsed:/** @type {{id:string,profile:string,prompt:string,model:string|null,provider:string|null,skills:string[]}[]} */([]),cronDrops:/** @type {Set<string>} */(new Set()),
  // The Engine's default Kanban board (spec #831): its tasks, links and comments, served on the management listener's
  // /api/plugins/kanban routes as the pinned release serves them (plugins/kanban/dashboard/plugin_api.py).
  kanban:kanbanBoard(),
  // The board's event socket (#840; plugin_api.py stream_events): the one-use tickets POST /api/auth/ws-ticket minted, the
  // address of each socket opened (`kanbanSockets`, its query included) and how many are open now (`kanbanStreams`).
  // `kanbanStreamDown` cuts the stream, as an Engine whose dashboard went away: every open socket ends and none opens.
  socketTickets:/** @type {Map<string,number>} */(new Map()),kanbanSockets:/** @type {string[]} */([]),kanbanStreams:0,kanbanStreamDown:false,
  // What a Routine's run now answers (#182): each run is a cron session of the job's profile, `cron_<id>_<time>`, holding
  // the prompt and this reply, listed newest first by the job's runs route.
  // A function of the job answers each job its own way (#183: the night's results beside the morning's greeting).
  cronReply:/** @type {string|((job:any)=>string)} */('Here is what ran overnight.'),
  routineAsks:/** @type {(input:string)=>{name:string,prompt:string,schedule:string}|null} */(()=>null),
  // #844: the Card a chat Run's model makes with the Engine's own kanban_create, chosen from the Run's input and the
  // instructions gtmworks sent it (where the board names are): only on a profile whose Runs are offered the kanban
  // toolset. The Card is made on the board by the Run's profile and subscribes its session; the Run's events report the
  // call (tool.started, tool.completed) and its session keeps the person's message, the call, its result as the Engine
  // answers it (tools/kanban_tools.py _handle_create) and the reply, so its steps are read as a real Run's are. Each Run
  // keeps what its session had been told by the notifier before it started (`told`).
  kanbanAsks:/** @type {(input:string,instructions:string)=>{title:string,body?:string,assignee:string}|null} */(()=>null),
  profilesListStatus:/** @type {number|null} */(null),
  // The Bot Chat each profile has (#1027): the one session the Engine recognises by its title, made by
  // POST /p/<profile>/api/sessions (api_server_bot_chat.py create_peer_bot_chat) and named canonical by profiles.list.
  // The marking the Desktop's Bots editor writes (profiles.configure): the Agent's name in the profile's ui_meta.
  botChats:/** @type {Map<string,{id:string,title:string}>} */(new Map()),
  botMarks:/** @type {Map<string,{title:string}>} */(new Map()),
  // Each session archived on a profile ("profile:session", #674), every flag sent to one, and the status a flag is
  // answered with instead (an Engine busy or going away); `sessionMarkRefused` names the sessions ("profile:session")
  // that alone are answered 503, as an Engine that fails part of the way through an archive of several (#1098).
  archivedSessions:/** @type {Set<string>} */(new Set()),
  sessionMarks:/** @type {{profile:string,session:string,body:any,authorization?:string}[]} */([]),
  sessionMarkStatus:/** @type {number|null} */(null),
  sessionMarkRefused:/** @type {Set<string>} */(new Set()),
  // Each session's title on a profile ("profile:session", #881), as the Engine titles it after its first turn or a
  // person renames it; a session with none is listed untitled (title null) and drawn by its preview. A title another
  // session of the profile already holds is refused, as hermes_state set_session_title refuses a duplicate.
  sessionTitles:/** @type {Map<string,string>} */(new Map()),
  // Each session deleted on a profile (#1261; api_server.py _handle_delete_session): every delete asked, with its key,
  // the status a delete is answered with instead (an Engine busy or going away), and the sessions ("profile:session")
  // with a Run still open in them, which the Engine refuses 409 session_active_turn. A deleted session leaves `sessions`.
  sessionDeletes:/** @type {{profile:string,session:string,authorization?:string}[]} */([]),
  sessionDeleteStatus:/** @type {number|null} */(null),
  sessionsBusy:/** @type {Set<string>} */(new Set()),
  // The status the export of a session answers with instead (#1261): an Engine busy or stopped.
  sessionExportStatus:/** @type {number|null} */(null),
  // The status the list of a profile's sessions answers with instead (#881): an Engine busy or stopped.
  sessionListStatus:/** @type {number|null} */(null),
  // Sessions the list leaves out while the Engine still holds them (#881): one that moved to a page already read while a
  // paged list was taken.
  listSkips:/** @type {Set<string>} */(new Set()),
  // Each reveal of a key's real value (/api/env/reveal), by profile and key, never the value. A key in revealFail is
  // answered 500, as an Engine that could not read the .env.
  reveals:/** @type {{profile:string,key:string}[]} */([]),revealFail:/** @type {Set<string>} */(new Set()),
  // The provider keys a profile's .env takes (hermes_cli/web_routers/config_env.py 264-330): each provider's primary
  // password row, and rows that are not one (an alias, a URL, a tool's key). Each profile keeps its own values in `env`;
  // the root's are defaultEnv. A provider listed in providerModels offers those models once its key is set. A profile in
  // envFail answers a key write or removal with a 500, and one in envDropped closes the connection, as an Engine that
  // went away; envHang never answers a key write for that profile.
  envRows:[{env:'OPENROUTER_API_KEY',provider:'openrouter',label:'OpenRouter',primary:true,password:true,category:'provider'},
   {env:'ANTHROPIC_API_KEY',provider:'anthropic',label:'Anthropic',primary:true,password:true,category:'provider'},
   {env:'ANTHROPIC_TOKEN',provider:'anthropic',label:'Anthropic',primary:false,password:true,category:'provider'},
   {env:'DEEPSEEK_API_KEY',provider:'deepseek',label:'DeepSeek',primary:true,password:true,category:'provider'},
   {env:'OPENROUTER_BASE_URL',provider:'openrouter',label:'OpenRouter',primary:false,password:false,category:'provider'},
   {env:'FIRECRAWL_API_KEY',provider:'',label:'',primary:false,password:true,category:'tool'},
   // Tools' keys as the pinned release lists them (#1132, docs/engine-probes/tool-keys.md): its words, its link and its
   // tools; one only its advanced view shows, a speech key that Settings → Voice holds, and a messaging platform's own.
   {env:'FAL_KEY',provider:'',label:'',primary:false,password:true,category:'tool',description:'FAL API key for image and video generation',url:'https://fal.ai/',tools:['image_generate','video_generate']},
   {env:'TOOL_GATEWAY_USER_TOKEN',provider:'',label:'',primary:false,password:true,category:'tool',advanced:true},
   {env:'ELEVENLABS_API_KEY',provider:'',label:'',primary:false,password:true,category:'tool',tools:['elevenlabs_tts','voice_transcription']},
   {env:'TELEGRAM_BOT_TOKEN',provider:'',label:'',primary:false,password:true,category:'messaging',channel:true}],
  providerModels:/** @type {Record<string,string[]>} */({openrouter:['anthropic/claude-opus-4.6','openai/gpt-5.5'],anthropic:['claude-opus-4-6']}),
  // The models a signed-in subscription lists beside the profile's own (#620); none by default.
  subscriptionModels:/** @type {Record<string,string[]>} */({}),
  modelNeedsKey:false,
  // Models a Run may not run on (#158): a Run naming one is answered 400 before it is made, as the pinned release answers a
  // provider or model it cannot resolve (api_server_runs.py 803-809).
  refusedModels:/** @type {Set<string>} */(new Set()),defaultEnv:/** @type {Record<string,string>} */({}),modelOptionsFail:false,poolFail:false,poolNamedFail:false,envFail:/** @type {Set<string>} */(new Set()),envReadFail:/** @type {Set<string>} */(new Set()),envDropped:/** @type {Set<string>} */(new Set()),envHang:/** @type {Set<string>} */(new Set()),
  // A run's events (#141): `emit` adds one (tool.started, tool.completed, message.delta and the like) to its stream,
  // `forget` drops its oldest ones as the 1,000-event backlog does, `sweep` drops its whole stream as Hermes does five
  // minutes after the start when nobody reads it. A run reports `runSeconds` from its start to its end. `stallEvents`
  // makes the events route take a request and never answer it, as a stalled Hermes or proxy does.
  // How many requests of each kind this Engine received (#762), so a test asserts a ceiling on what a page asked of it
  // instead of a time a shared runner cannot hold. `since` counts only the requests after that index of `requests`.
  counts(/** @type {number} */ since=0) {
   /** @type {Record<string,number>} */ const counts={};
   for(const request of settings.requests.slice(since)) { const kind=requestKind(request.method||'GET',request.path||''); counts[kind]=(counts[kind]??0)+1; }
   return counts;
  },
  // A person's message as the pinned release stores a Run's input (#1316): each image's bytes committed under the
  // profile's content-addressed `cache/documents/native-inputs/<sha256>/api_<sha256's first 32>.<ext>`
  // (gateway/session_api_media.py commit_api_images, gateway/session_ingress_media.py native_inputs_store), then the row
  // kept as text (agent/session_persistence.py _durable_content): the words, or the Engine's own question when there are
  // none, a blank line, one `[Image attached at: <path>]` line per image (restore_api_images), and one `[screenshot]`
  // line per image. A message with no image keeps its words.
  storedInput(/** @type {string} */ profile,/** @type {unknown} */ content) {
   if(!Array.isArray(content)) return typeof content==='string'?content:'';
   const words=content.filter(part=>part?.type==='text').map(part=>String(part.text));
   const images=content.flatMap(part=>{ const data=part?.type==='image_url'?/^data:image\/(png|jpeg|gif|webp);base64,(.+)$/.exec(part.image_url?.url??''):null; return data?[{ext:data[1]==='jpeg'?'jpg':data[1],body:Buffer.from(data[2],'base64')}]:[]; });
   if(!images.length) return words.join('\n');
   const home=profile==='default'?'/opt/data':`/opt/data/profiles/${profile}`;
   const paths=images.map(({ext,body})=>{
    const digest=createHash('sha256').update(body).digest('hex'); const folder=`${home}/cache/documents/native-inputs/${digest}`; const name=`api_${digest.slice(0,32)}.${ext}`;
    settings.files.set(folder,[{name,size:body.length}]); settings.fileBytes.set(`${folder}/${name}`,{body:new Uint8Array(body)});
    return `${folder}/${name}`;
   });
   return [`${words[0]??'What do you see in this image?'}\n`,...paths.map(path=>`[Image attached at: ${path}]`),...words.slice(1),...images.map(()=>'[screenshot]')].join('\n');
  },
  emit(/** @type {string} */ run,/** @type {any} */ event) { push(run,event); },
  forget(/** @type {string} */ run,/** @type {number} */ count) { streams.get(run)?.backlog.splice(0,count); },
  // Whether a reader follows a run's event stream now, as a page's live read does once it found the run (#1253).
  following(/** @type {string} */ run) { return (streams.get(run)?.readers.size??0)>0; },
  sweep(/** @type {string} */ run) { const stream=streams.get(run); streams.delete(run); for(const reader of stream?.readers||[]) reader.end(); },
  // A read of a session's messages page that fails (#1408): given the page's offset and limit, true answers 500.
  messagesFail:/** @type {(offset:number,limit:number)=>boolean} */(()=>false),
  backlogLimit:1000,runSeconds:41,sessionDelay:0,memoryDelay:0,memoryInFlight:0,memoryAtOnce:0,
  // The folders the dashboard's file routes read (#194), by the Engine's own absolute path: each entry is the folder's
  // path to the entries `/api/files?path=` reports (a name, whether it is a folder, its size, its mtime, and `resolves`:
  // the path a link points at, which is the entry itself unless it leaves the folder), and `fileBytes` holds a file's
  // bytes by the same path. A folder not in `files` is not found. The Company's work folder (#395) is the volume the
  // Engine mounts read-only at /opt/data/work and the work sandbox holds at /work: `/api/fs/read-text` and
  // `/api/fs/download` with a profile read the profile's ssh workspace (hermes_cli/ssh_workspace_fs.py), so they answer
  // a /work path from those same entries and no path of the Engine's own disk.
  files:/** @type {Map<string,{name:string,isFolder?:boolean,size?:number,mtime?:number,resolves?:string,broken?:boolean}[]>} */(new Map()),
  // The pictures a profile generated (#353), as the Engine's own folder `<profile home>/cache/generated/images`
  // (agent/provider_media.py, GENERATED_SUBDIR, cache_dir) holds them. The Engine makes that folder when the first
  // image lands and not before, so a profile with no entry here has no folder and `/api/files?path=` answers it 404.
  images:/** @type {Map<string,{name:string,isFolder?:boolean,size?:number,mtime?:number,resolves?:string,broken?:boolean}[]>} */(new Map()),
  // The videos a profile generated (#1141), as the Engine's own folder `<profile home>/cache/generated/videos`
  // (agent/video_gen_provider.py save_url_video) holds them: made with the first video, like the images folder.
  videos:/** @type {Map<string,{name:string,isFolder?:boolean,size?:number,mtime?:number,resolves?:string,broken?:boolean}[]>} */(new Map()),
  fileBytes:/** @type {Map<string,{body:string|Uint8Array,type?:string}>} */(new Map()),
  filesUnreadable:/** @type {Set<string>} */(new Set()),
  // Every `DELETE /api/files` asked (#1260): the path and whether it asked for the folder whole.
  deleted:/** @type {{path:string,recursive:boolean}[]} */([]),
  // Every write gtmworks's plugin was asked for in an Agent's own folder of the work folder (#1263, gtmworks-plugin/
  // library.py): the act (`upload`, `folder` or `delete`), the profile, the folder and the name. The plugin writes in the
  // sandbox, which is the same volume `files` lists under /opt/data/work.
  libraryWrites:/** @type {{act:string,target:string,folder:string,name:string}[]} */([]),
  libraryCut:false,
  // The work sandbox is stopped (#395, #398): the profile's ssh workspace cannot be reached, so `/api/fs/*` answers 503
  // while the Engine's own read-only mount still lists the work folder.
  sandboxDown:false,
  // Files the Engine refuses to read (403) by the path asked, as its guard refuses a sensitive file or one that resolves
  // outside the root it reads under (hermes_cli/web_routers/files.py).
  filesRefused:/** @type {Set<string>} */(new Set()),
  // The path `/api/files?path=` and `/api/fs/read-text?path=` answer with, when it is not the one asked for: a folder or
  // a file that is a link somewhere else, which the Engine resolves and reports as its own `path` (by the path asked).
  resolved:/** @type {Map<string,string>} */(new Map()),
  // One recording as text (#160): the profile it was sent for, the MIME type and how many bytes, and the words the
  // Engine hears ('' is silence). A `transcriptionStatus` that is not 200 answers with `transcriptionDetail`, and the
  // pinned image's missing speech-to-text provider is that detail with a 400, as its route answers.
  transcriptions:/** @type {{profile:string,mimeType:unknown,bytes:number}[]} */([]),transcriptionTranscript:'The words the engine heard',
  transcriptionStatus:200,transcriptionDetail:'No STT provider available. Configure stt.provider or install a local speech model.',
  // Sessions by id (#346): the profile each belongs to and its messages as the listener returns them
  // (hermes_cli/web_routers/sessions.py get_session_messages), oldest first: role, content, tool_calls, tool_call_id,
  // tool_name and timestamp; and (#347) the session's token use as its detail reports it (get_session_detail), with the
  // time it started in seconds, which the profile's usage analytics count from, and the model it ran on (#32), which
  // the analytics group into by_model.
  sessions:/** @type {Map<string,{profile:string,messages:any[],input_tokens?:unknown,output_tokens?:unknown,model?:string,started_at?:number,ended_at?:number}>} */(new Map()),
  // A ChatGPT sign-in on the root, as the pinned Engine with scripts/engine-codex-accounts.sh saves it (#618): the first
  // account is the singleton and its `device_code` pool row; another account is a `manual:device_code` row of its own
  // and the first stays as it was. `account` names the ChatGPT account the person signed in with; the same one again
  // renews its row in place.
  approve(session,account=`account-${randomUUID()}`) {
   const found=settings.signInSessions.get(session); if(!found) return; found.status='approved';
   const token=`codex-token-${randomUUID()}`;
   if(found.profile!=='default'||found.provider!=='openai-codex') { credentialsOf(found.profile)[found.provider]=token; return; }
   const rows=settings.defaultPool['openai-codex']||=[];
   const same=rows.find(row=>row.account===account);
   if(same) { same.access_token=token; if(same.source==='device_code') settings.defaultCredentials['openai-codex']=token; return; }
   const first=!rows.length;
   if(first) settings.defaultCredentials['openai-codex']=token;
   rows.push({id:randomUUID().replaceAll('-','').slice(0,6),label:`${account}@example.com`,auth_type:'oauth',source:first?'device_code':'manual:device_code',priority:rows.length,access_token:token,account});
  }};
 const profileOf=name=>name==='default'?{config:settings.defaultConfig,credentials:settings.defaultCredentials}:settings.profiles.get(name);
 // The profiles whose Skills a profile reads (hermes_cli/web_routers/skills.py, tools/skill_manager_tool.py _find_skill):
 // its own, then each profile whose folder its skills.external_dirs names (a profile's folder is its home's `skills`).
 // #1259: a hub change the Engine runs in the background (hermes_cli/web_server_profiles.py _hub_action_name), ended at
 // once here: `run` answers its exit code. An update installs the hub's newer version over the Skill, and keeps one changed
 // where it is installed unless forced, answering success either way (hermes_cli/skills_hub.py do_update).
 let hubPid=1000;
 const hubAction=(/** @type {string} */ verb,/** @type {string} */ key,/** @type {()=>number} */ run)=>{
  const slug=key.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,48)||'skill';
  const name=`skills-${verb}-${slug}-${createHash('sha1').update(key).digest('hex').slice(0,8)}`;
  const action={pid:++hubPid,exit_code:run(),lines:['']}; settings.hubActions.set(name,action);
  return {ok:true,pid:action.pid,name};
 };
 const hubUpdate=(/** @type {string} */ profile,/** @type {string} */ name,/** @type {boolean} */ force)=>{
  const held=settings.hubInstalled.get(profile)?.get(name); const now=held&&settings.hubCatalogue.get(held.identifier);
  if(!held||!now) return 1;
  if(now.version<=held.version||held.edited&&!force) return 0;
  held.version=now.version; held.edited=false; settings.skills.get(profile)?.set(name,now.text);
  return 0;
 };
 const skillFolders=name=>[name,...(profileOf(name)?.config?.skills?.external_dirs||[]).map(folder=>/^\/opt\/data\/profiles\/([^/]+)\/skills$/.exec(folder)?.[1]).filter(owner=>settings.profiles.has(owner))];
 const imageProviderOfRow=(home,row)=>home?.config?.image_gen?.provider===row.id;
 const allowlistOf=name=>{ const list=profileOf(name)?.config?.command_allowlist; return Array.isArray(list)?list:[]; };
 // A request in the pinned release's words, with the keys it is reported under and the ones an always answer keeps.
 // The message a run paused in (#647), kept in its session once: the person's message, then the assistant message with
 // its words and the call that waits.
 const paused=(run,call,tool,said)=>{
  // A pause with no words is kept too once the session holds an earlier paused message, so those words are not read again.
  if(!run.session||said===undefined&&!settings.sessions.has(run.session)) return;
  const found=settings.sessions.get(run.session)??{profile:run.profile,messages:[]};
  settings.sessions.set(run.session,found);
  if(found.messages.some(message=>message.tool_calls?.some(each=>each.id===call))) return;
  const at=Date.now()/1000;
  if(found.messages.at(-1)?.role!=='assistant') found.messages.push({role:'user',content:inputText(run.input),timestamp:at});
  found.messages.push({role:'assistant',content:said??'',tool_calls:[{id:call,type:'function',function:{name:tool,arguments:'{}'}}],timestamp:at});
 };
 const requestOf=each=>each.app?{description:each.description??`Server '${each.app.server}' is configured 'trust: untrusted'. Approve to run '${each.app.tool}' once, for this session, or always, or deny to block it.`,
  command:each.command??`MCP tool '${each.app.tool}' on UNTRUSTED server '${each.app.server}' wants to run. This tool is write-capable (no readOnlyHint=true annotation) and may modify external state.`,
  kept:[`mcp:${each.app.server}/${each.app.tool}`]}
  :(keys=>({description:each.description??'',command:each.command??'',kept:keys}))(each.keys??[each.description||'recursive delete']);
 // An approval request as the pinned release lists it in a Run's pending_controls (session_pending_controls.py register).
 const approvalControl=asking=>({kind:'approval',prompt_id:asking.request_id,execution_generation:1,command:asking.command,description:asking.description,choices:asking.choices,timeout_s:300});
 const credentialsOf=name=>profileOf(name)?.credentials||{};
 // A Run's kanban_create (#844): the Card made by the Run's profile, its session subscribed, the call in the Run's events
 // and its session. A Run on a session gtmworks chose (#876) makes it inside its own turn (`turn`, the session playTurn
 // writes), between the person's message and the reply, as the pinned release stores a tool call of the turn.
 const madeCard=(run,turn)=>{
  const task=settings.kanban.create({title:run.card.title,body:run.card.body??null,assignee:run.card.assignee});
  Object.assign(task,{created_by:run.profile,session_id:run.session??null});
  if(run.session) settings.kanban.subscribe(task.id,run.session);
  const call=`call_${randomUUID().replaceAll('-','').slice(0,12)}`; const at=Date.now()/1000;
  push(run.id,{event:'tool.started',tool:'kanban_create',tool_call_id:call,preview:run.card.title});
  push(run.id,{event:'tool.completed',tool:'kanban_create',tool_call_id:call,error:false});
  const result=JSON.stringify({ok:true,task_id:task.id,status:task.status,workspace_kind:'scratch',workspace_path:null,project_id:null,gated:false,subscribed:!!run.session});
  if(turn) {
   turn.messages.push({role:'assistant',content:'',tool_calls:[{id:call,type:'function',function:{name:'kanban_create',arguments:JSON.stringify(run.card)}}],finish_reason:'tool_calls',timestamp:at},
    {role:'tool',tool_call_id:call,tool_name:'kanban_create',content:result,timestamp:at});
   return;
  }
  if(!run.session) return;
  const found=settings.sessions.get(run.session)??{profile:run.profile,messages:[]};
  settings.sessions.set(run.session,found);
  found.messages.push({role:'user',content:inputText(run.input),timestamp:at},
   {role:'assistant',content:'',tool_calls:[{id:call,type:'function',function:{name:'kanban_create',arguments:JSON.stringify(run.card)}}],timestamp:at+0.5},
   {role:'tool',tool_call_id:call,tool_name:'kanban_create',content:JSON.stringify({ok:true,task_id:task.id,status:task.status,workspace_kind:'scratch',workspace_path:null,project_id:null,gated:false,subscribed:!!run.session}),timestamp:at+1},
   {role:'assistant',content:settings.reply(inputText(run.input),[],[]),timestamp:at+1.5});
 };
 // The plugin's tool, called inside a Run's turn (#885, `agentAsks`): the answer is the plugin's own JSON.
 const madeAgent=(run,turn)=>{
  const asked=run.agent; const call=`call_${randomUUID().replaceAll('-','').slice(0,12)}`; const at=Date.now()/1000;
  push(run.id,{event:'tool.started',tool:'gtmworks_make_agent',tool_call_id:call,preview:asked.name});
  // The make tool is the main Agent's (#885): a mark that names its tools lets it only when `make` is among them (#1133).
  const held=settings.ownerSessions.get(run.profile)?.get(run.sessionId);
  const mark=held&&held.until<=Date.now()/1000?null:held;
  const mayMake=Boolean(mark)&&(!Array.isArray(mark.tools)||mark.tools.includes('make'));
  const name=String(asked.name||'').trim(); const wanted=name.toLowerCase();
  const taken=[...settings.profiles].some(([profile,held])=>profile.toLowerCase()===wanted||String(held.display_name??'').trim().toLowerCase()===wanted);
  let answer;
  if(!mayMake) answer={success:false,error:'Only an Administrator of this Company can make an Agent. Ask an Administrator to make it.'};
  else if(!name||!String(asked.speciality||'').trim()) answer={success:false,error:'Give the new Agent a name.'};
  else if(taken) answer={success:false,error:`An Agent named ${name} already exists. Choose another name.`};
  else if(settings.agentMakeFails) answer={success:false,error:`The Engine could not make the Agent: ${settings.agentMakeFails}.`};
  else {
   const profile=`ag-${randomUUID().replaceAll('-','')}`; const main=profileOf(run.profile)??{};
   const listed=main.config?.platform_toolsets?.api_server;
   // As the plugin's _same_tools: the main Agent's tools, its model (provider and model below), its Fallback model (#937)
   // and its side jobs' models (#1262); never its two write approvals (#1483).
   const config={...(Array.isArray(listed)?{platform_toolsets:{api_server:listed.filter(each=>each!=='gtmworks')}}:{}),...(main.config?.agent?{agent:{...main.config.agent}}:{}),terminal:{cwd:`/work/${profile}`},
    ...Object.fromEntries(['fallback_providers','fallback_model'].filter(key=>main.config?.[key]&&typeof main.config[key]==='object').map(key=>[key,structuredClone(main.config[key])])),
    // Each side job's provider and model (#1262), never its address or key.
    ...(main.config?.auxiliary&&typeof main.config.auxiliary==='object'?{auxiliary:Object.fromEntries(Object.entries(main.config.auxiliary)
     .map(([job,block])=>[job,Object.fromEntries(['provider','model'].filter(key=>typeof block?.[key]==='string').map(key=>[key,block[key]]))]).filter(([,route])=>Object.keys(route).length))}:{})};
   // As the plugin's _shared_skills (#1057, #1155): the line that reads the Company's shared Skills folder, and the
   // profile's own lock on each locked shared Skill, kept by name.
   config.skills={...(config.skills||{}),external_dirs:[`/opt/data/profiles/cs-${run.profile.slice(3)}/skills`]};
   for(const skill of sharedSkillNames) settings.skillLocks.add(`${profile}:${skill}`);
   settings.profiles.set(profile,{soul:String(asked.instructions||'').trim(),provider:main.provider||'auto',model:main.model||'',key:settings.key,config,credentials:{},
    display_name:name,description:String(asked.speciality).split(/\s+/).filter(Boolean).join(' '),description_auto:true,bot_title:null,env:{API_SERVER_KEY:settings.key}});
   settings.agentsMade.push(profile);
   // As the plugin keeps the make tool's own act, naming the person the session was marked for (#1353).
   settings.settingActs.push({seq:settings.settingActs.length+1,id:randomUUID().replaceAll('-',''),tool:'gtmworks_make_agent',session:run.sessionId,
    person:mark.person,agent_profile:profile,agent_name:name,setting:'made',old:null,new:null,old_chars:null,new_chars:null,at});
   answer={success:true,profile,name,speciality:settings.profiles.get(profile).description};
  }
  run.told=[...(run.told??[]),answer];
  push(run.id,{event:'tool.completed',tool:'gtmworks_make_agent',tool_call_id:call,error:answer.success!==true});
  turn.messages.push({role:'assistant',content:'',tool_calls:[{id:call,type:'function',function:{name:'gtmworks_make_agent',arguments:JSON.stringify(asked)}}],finish_reason:'tool_calls',timestamp:at},
   {role:'tool',tool_call_id:call,tool_name:'gtmworks_make_agent',content:JSON.stringify(answer),timestamp:at});
 };
 // The plugin's routine tool, called inside a Run's turn (#1352, `teamRoutineAsks`): the job on the named Agent's own
 // profile, as the Engine's create path for a named profile keeps it, and the act recorded as the route answers it.
 const addedRoutine=(run,turn)=>{
  const asked=run.teamRoutine; const call=`call_${randomUUID().replaceAll('-','').slice(0,12)}`; const at=Date.now()/1000;
  push(run.id,{event:'tool.started',tool:'gtmworks_add_routine',tool_call_id:call,preview:`${asked.agent} ${asked.name}`});
  const held=settings.ownerSessions.get(run.profile)?.get(run.sessionId);
  const mark=held&&held.until>Date.now()/1000&&(!Array.isArray(held.tools)||held.tools.includes('make'))?held:null;
  const wanted=String(asked.agent??'').trim().toLowerCase();
  // As the plugin's _agreed: one Agent of the team by that name, never the first of several.
  const named=[...settings.profiles].filter(([profile,one])=>profile.startsWith('ag-')&&String(one.display_name??'').trim().toLowerCase()===wanted);
  const target=named.length===1?named[0]:null;
  const main=[...settings.profiles].some(([profile,one])=>!profile.startsWith('ag-')&&String(one.display_name??'').trim().toLowerCase()===wanted);
  let answer;
  if(!mark) answer={success:false,error:'Only an Administrator of this Company can put a recurring task on an Agent. An Administrator asks for this in a private Conversation with the main Agent, or adds it in Settings › Recurring tasks.'};
  else if(named.length>1) answer={success:false,error:`Several Agents are called ${asked.agent}. Ask an Administrator to rename one, or tell me which one you mean by what it does.`};
  else if(!target) answer={success:false,error:main?'This tool puts a recurring task on another Agent of the team. Recurring work belongs to the Agent that does it: name that Agent, or make one with gtmworks_make_agent first.':`No Agent named ${asked.agent} is on the team.`};
  else {
   const [profile,one]=target;
   const job=cronJob({name:asked.name,prompt:asked.prompt,schedule:asked.schedule,timezone:asked.timezone??null});
   cronStore(profile).push(job);
   settings.settingActs.push({seq:settings.settingActs.length+1,id:randomUUID().replaceAll('-',''),tool:'gtmworks_add_routine',session:run.sessionId,
    person:mark.person,agent_profile:profile,agent_name:one.display_name,setting:asked.name,old:null,new:asked.schedule,old_chars:null,new_chars:null,at});
   answer={success:true,agent:one.display_name,profile,routine:{id:job.id,name:job.name,schedule:job.schedule_display,timezone:job.timezone??null,next_run_at:job.next_run_at},
    delivered_to:'local',note:`The result of each run is kept with the task: anyone on the team sees its last result under ${one.display_name} in Settings › Recurring tasks. It reaches no chat by itself, this one included.`};
  }
  run.told=[...(run.told??[]),answer];
  push(run.id,{event:'tool.completed',tool:'gtmworks_add_routine',tool_call_id:call,error:answer.success!==true});
  turn.messages.push({role:'assistant',content:'',tool_calls:[{id:call,type:'function',function:{name:'gtmworks_add_routine',arguments:JSON.stringify(asked)}}],finish_reason:'tool_calls',timestamp:at},
   {role:'tool',tool_call_id:call,tool_name:'gtmworks_add_routine',content:JSON.stringify(answer),timestamp:at});
 };
 // The Engine's own skill_manage patch, called inside a Run's turn (#1164, `skillAsks`).
 const skillOwner=(profile,name)=>skillFolders(profile).find(owner=>settings.skills.get(owner)?.has(name))??null;
 const patchedSkill=(run,turn)=>{
  const asked=run.skillEdit; const call=`call_${randomUUID().replaceAll('-','').slice(0,12)}`; const at=Date.now()/1000;
  const args={operations:[{action:'patch',name:asked.name,old_string:asked.old_string,new_string:asked.new_string}]};
  push(run.id,{event:'tool.started',tool:'skill_manage',tool_call_id:call,preview:asked.name});
  const owner=skillOwner(run.profile,asked.name);
  const content=owner?settings.skills.get(owner).get(asked.name):'';
  const found=content.split(asked.old_string).length-1;
  // The one call shape the release offers is a batch of operations (tools/skill_manager_batch.py): a failed one is
  // named by its place and rolled back, a done one listed.
  const failed=error=>({success:false,error:`operations[0] (patch on '${asked.name}') failed: ${error} — batch aborted, all touched skills rolled back.`,failed_index:0,completed_before_failure:0});
  const answer=settings.skillLocks.has(`${run.profile}:${asked.name}`)
   ?failed(`Refusing patch: Skill '${asked.name}' is locked by the user, so the agent cannot change it: skill_manage, write_file, patch and terminal all refuse. Don't retry or work around it (no copying it under another name); tell the user what you would change. They can unlock it with \`hermes curator unlock ${asked.name}\` or the lock switch in Desktop.`)
   :!owner?failed(`Skill '${asked.name}' not found.`)
   :!asked.old_string||found!==1?failed(found?`Found ${found} matches for old_string; provide more context to make it unique.`:'Could not find a match for old_string in the file.')
   :(settings.skills.get(owner).set(asked.name,content.replace(asked.old_string,()=>asked.new_string)),{success:true,operations_applied:1,results:[{name:asked.name,action:'patch',file_path:null,success:true}]});
  push(run.id,{event:'tool.completed',tool:'skill_manage',tool_call_id:call,error:answer.success!==true});
  turn.messages.push({role:'assistant',content:'',tool_calls:[{id:call,type:'function',function:{name:'skill_manage',arguments:JSON.stringify(args)}}],finish_reason:'tool_calls',timestamp:at},
   {role:'tool',tool_call_id:call,tool_name:'skill_manage',content:JSON.stringify(answer),timestamp:at});
 };
 // The plugin's settings tool, called inside a Run's turn (#1134, `settingAsks`): one setting of one Agent, found by the
 // name people call it, written into its own profile as the plugin writes it, and the act recorded as its route answers.
 const NOT_ADMIN='Only an Administrator of this Company can change an Agent\'s settings. An Administrator asks for this in a private Conversation with the main Agent.';
 const MANAGED=['platform_toolsets','approvals','bot_desktop','skills.auto_load','skills.inline_shell','agent.disabled_toolsets','plugins','terminal','memory.write_approval','skills.write_approval'];
 const KNOWN=['model','fallback_model','agent.reasoning_effort','instructions'];
 const changedSetting=(run,turn)=>{
  const asked=run.setting; const call=`call_${randomUUID().replaceAll('-','').slice(0,12)}`; const at=Date.now()/1000;
  push(run.id,{event:'tool.started',tool:'gtmworks_change_agent_setting',tool_call_id:call,preview:`${asked.agent} ${asked.setting}`});
  // A team tool, as the make tool (#1134): only a mark that lets `make` lets it (#1133).
  const held=settings.ownerSessions.get(run.profile)?.get(run.sessionId);
  const mark=held&&(!Array.isArray(held.tools)||held.tools.includes('make'))?held:null;
  const wanted=String(asked.agent??'').trim().toLowerCase();
  const found2=[...settings.profiles].find(([profile,held])=>profile.startsWith('ag-')&&String(held.display_name??'').trim().toLowerCase()===wanted);
  const main=[...settings.profiles].find(([profile,held])=>!profile.startsWith('ag-')&&String(held.display_name??'').trim().toLowerCase()===wanted);
  const value=String(asked.value??'');
  let answer;
  if(!mark||mark.until<=Date.now()/1000) answer={success:false,error:NOT_ADMIN};
  else if(MANAGED.some(key=>asked.setting===key||String(asked.setting).startsWith(`${key}.`))) answer={success:false,error:'The Company\'s Engine holds this setting for every Agent, so it cannot be changed for one Agent.'};
  else if(!KNOWN.includes(asked.setting)) answer={success:false,error:'I can change an Agent\'s model, Fallback model, thinking effort or instructions.'};
  else if(!found2) answer={success:false,error:main?'The main Agent\'s own settings are not changed this way. An Administrator changes them on its own page.':`No Agent named ${asked.agent} is on the team.`};
  else if(settings.agentSettingFails) answer={success:false,error:`The Engine could not change the setting: ${settings.agentSettingFails}.`};
  else {
   const [profile,held]=found2; let before=null,after=null,oldChars=null,newChars=null;
   if(asked.setting==='model') {
    before=held.provider&&held.model?`${held.provider}/${held.model}`:null;
    const cut=value.indexOf('/'); if(cut>0) { held.provider=value.slice(0,cut); held.model=value.slice(cut+1); }
    after=held.provider&&held.model?`${held.provider}/${held.model}`:null;
   } else if(asked.setting==='fallback_model') {
    const entries=Array.isArray(held.config?.fallback_providers)?held.config.fallback_providers:[];
    before=entries.map(entry=>`${entry.provider}/${entry.model}`).join(', ')||null;
    const cut=value.indexOf('/');
    held.config={...(held.config??{}),fallback_providers:value&&cut>0?[{provider:value.slice(0,cut),model:value.slice(cut+1)}]:[],...(held.config?.fallback_model?{fallback_model:[]}:{})};
    const now=held.config.fallback_providers.map(entry=>`${entry.provider}/${entry.model}`).join(', ')||null;
    after=now;
   } else if(asked.setting==='agent.reasoning_effort') {
    before=held.config?.agent?.reasoning_effort??'medium'; held.config={...(held.config??{}),agent:{...(held.config?.agent??{}),reasoning_effort:value}}; after=value;
   } else {
    before=String(held.soul??''); held.soul=value; after=value; oldChars=before.length; newChars=after.length; before=null; after=null;
   }
   const changed=asked.setting==='instructions'?oldChars!==newChars:(before??null)!==(after??null);
   if(changed) settings.settingActs.push({seq:settings.settingActs.length+1,id:randomUUID().replaceAll('-',''),tool:'gtmworks_change_agent_setting',session:run.sessionId,
    person:mark.person,agent_profile:profile,agent_name:held.display_name,setting:asked.setting,
    old:asked.setting==='instructions'?null:before,new:asked.setting==='instructions'?null:after,old_chars:oldChars,new_chars:newChars,at});
   answer={success:true,agent:held.display_name,profile,setting:asked.setting,old:before,new:after,changed};
  }
  run.told=[...(run.told??[]),answer];
  push(run.id,{event:'tool.completed',tool:'gtmworks_change_agent_setting',tool_call_id:call,error:answer.success!==true});
  turn.messages.push({role:'assistant',content:'',tool_calls:[{id:call,type:'function',function:{name:'gtmworks_change_agent_setting',arguments:JSON.stringify(asked)}}],finish_reason:'tool_calls',timestamp:at},
   {role:'tool',tool_call_id:call,tool_name:'gtmworks_change_agent_setting',content:JSON.stringify(answer),timestamp:at});
 };
 // A Run on a session gtmworks chose (#876; body `session_id`, docs/engine-probes/conversation-read.md answer 1) plays on
 // its own, as the pinned release's does: the person's message is in the session at once, then each tool call
 // `liveSteps` gives for its input starts and ends, then its reply is written a word at a time (message.delta), and
 // the Run completes with its turn stored in the session. A second Run on a session whose Run still works waits its turn
 // (`queued`), its message stored only once it starts, as the probe measured. `liveHold` keeps each Run working, once
 // it started, until `release(run)`, and `livePace` is the milliseconds between two events. A stopped Run ends cancelled.
 // As the pinned release does (#877, the probe's answer 3): with `runsAtOnce` set, a start past that many open Runs, the
 // waiting ones counted, is answered "retry" (429 rate_limit_exceeded, Retry-After: 1, api_server.py
 // _concurrency_limited_response; the install's default is 10, off here unless a test sets it), and a session already
 // holding `sessionQueueLimit` waiting Runs refuses the next (409 queue_full, gateway/run.py _BUSY_QUEUE_MAX_PENDING).
 const sessionTurns=new Map();
 // The Engine restarted while a Conversation's turn ran (#1407, docs/engine-probes/lost-turn.md): each turn it was
 // running is lost, `unknown` on its record with the admission and generation its acknowledgement names, and its events
 // are gone; it stays held as it was (a held turn is the one a test loses). Every Run sent on its session after it waits
 // behind it, `queued`, its events ending at once with `unknown_execution`, until resolve-unknown discards the lost one.
 settings.restart=()=>{
  for(const run of settings.runs) if(run.sessionId&&!run.botChat&&run.turnStarted&&!run.liveEnded) {
   run.lost=true;
   // The restart cuts every reader of the turn's events.
   for(const reader of streams.get(run.id)?.readers??[]) reader.destroy();
   streams.delete(run.id);
  }
 };
 const pausedBehind=run=>settings.runs.some(each=>each.lost&&each.sessionId===run.sessionId&&each!==run);
 const play=run=>{
  const before=sessionTurns.get(run.sessionId)??Promise.resolve();
  const turn=before.then(()=>playTurn(run)).catch(()=>{});
  sessionTurns.set(run.sessionId,turn);
  return turn;
 };
 // A stopped Run's turn is closed as the pinned release closes it (#1330, docs/engine-probes/stopped-turn.md): the
 // question it waited on is its clarify call with no answer (pushed when it was asked), then one assistant row of the Engine's marked
 // interrupted: the words written so far, an empty hidden row after a step it stopped in or a question, the Engine's
 // "Operation interrupted" line after a step that ended, or its failed-turn boundary before any step.
 const closeStopped=(found,{waiting,stepped,written})=>{
  const at=Date.now()/1000;
  const interrupted={interrupted:true};
  if(written.trim()) found.messages.push({role:'assistant',content:written.trim(),display_metadata:interrupted,timestamp:at});
  else if(waiting||stepped==='open') found.messages.push({role:'assistant',content:'',display_kind:'hidden',display_metadata:interrupted,timestamp:at});
  else if(stepped) found.messages.push({role:'assistant',content:'Operation interrupted: waiting for model response (0.4s elapsed).',display_metadata:interrupted,timestamp:at});
  else found.messages.push({role:'assistant',content:'Your request was not processed. Send it again if you still want me to carry it out.',display_kind:'failed_turn',timestamp:at});
 };
 const playTurn=async run=>{
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const found=settings.sessions.get(run.sessionId)??{profile:run.profile,messages:[]};
  settings.sessions.set(run.sessionId,found);
  const at=()=>Date.now()/1000;
  // A Run that fails at model resolution ends before its turn begins: the pinned release stores no user row at all
  // (gateway/run_turn_runner.py returns before _prepare_turn_message), and only the run.failed event names the cause.
  if(settings.ending==='failed'&&settings.failure===noProviderError) { run.liveFailed=true; run.liveEnded=true; endEvents(run.id,'run.failed',{error:noProviderError}); return; }
  run.turnStarted=true;
  // The person's message as the Engine stores a Run's input (#876): its words and its images as the Engine keeps them
  // (#1316, settings.storedInput), marked as the API's arrival, with the Run that submitted it
  // (`display_metadata.submission_id`, the probe's stored shape).
  found.messages.push({role:'user',content:Array.isArray(run.input)?settings.storedInput(run.profile,run.input.at(-1)?.content??''):inputText(run.input),timestamp:at(),display_kind:'internal_notification',display_metadata:{submission_id:run.id},...(run.botChat&&run.deliveryId?{platform_message_id:`bot:${run.deliveryId}`}:{})});
  if(settings.liveHold&&!run.released) await new Promise(resolve=>{ run.release=resolve; });
  if(!run.botChat) push(run.id,{event:'run.started'});
  // Its questions, then its requests to act (#878), one at a time, each waiting until it is answered, its time limit
  // passes (expire, expireApproval) or the Run is stopped; a request whose kept key the profile already allows is not
  // asked. Its record names the one it waits on (`live`) while it waits.
  // The session keeps each question as the Engine does (#1328; docs/engine-probes/bot-mode.md, question 7): the clarify
  // call while it waits, then its result, the answer given or none once the Engine stopped waiting. A stopped Run leaves
  // the call with no result.
  // What a stop leaves in the session (#1330): the question it waited on, the step it was in, the words written.
  let waiting=null; let stepped=null; let written='';
  for(const asked of run.asked) {
   if(run.stopped) break;
   asked.live=true;
   const call=`call_${randomUUID().replaceAll('-','').slice(0,12)}`;
   found.messages.push({role:'assistant',content:asked.said??'',tool_calls:[{id:call,type:'function',function:{name:'clarify',arguments:JSON.stringify({questions:[{question:asked.question,choices:asked.choices,...(asked.multi_select?{multi_select:true}:{})}]})}}],finish_reason:'tool_calls',timestamp:at()});
   while(!asked.settled&&!run.stopped) await wait(20);
   asked.live=false;
   if(!asked.settled) { waiting=asked; continue; }
   const said=asked.settled==='answered'?asked.answer:null;
   found.messages.push({role:'tool',tool_call_id:call,tool_name:'clarify',timestamp:at(),content:JSON.stringify({responses:[{question:asked.question,choices_offered:asked.choices,
    status:said===null?'unanswered':'answered',user_response:said}],outcome:said===null?'timeout':'submitted'})});
  }
  for(const asking of run.approvals) {
   if(run.stopped) break;
   if(asking.kept.some(key=>allowlistOf(run.profile).includes(key))) { Object.assign(asking,{settled:'answered',choice:'standing'}); continue; }
   asking.live=true;
   while(!asking.settled&&!run.stopped) await wait(20);
   asking.live=false;
  }
  for(const step of run.stopped||run.botChat?[]:settings.liveSteps(inputText(run.input))) {
   if(run.stopped) break;
   const call=`call_${randomUUID().replaceAll('-','').slice(0,12)}`;
   push(run.id,{event:'tool.started',tool:step.tool,preview:step.preview??null,tool_call_id:call});
   found.messages.push({role:'assistant',content:'',tool_calls:[{id:call,type:'function',function:{name:step.tool,arguments:'{}'}}],finish_reason:'tool_calls',timestamp:at()});
   await wait(settings.livePace);
   stepped='done';
   if(run.stopped) { stepped='open'; found.messages.push({role:'tool',tool_call_id:call,tool_name:step.tool,content:'{"output": "[Command interrupted]", "exit_code": 130, "error": null}',timestamp:at()}); break; }
   push(run.id,{event:'tool.completed',tool:step.tool,tool_call_id:call,error:step.failed===true});
   found.messages.push({role:'tool',tool_call_id:call,tool_name:step.tool,content:'{"success": true}',timestamp:at()});
  }
  if(run.card&&!run.stopped) madeCard(run,found);
  if(run.agent&&!run.stopped) madeAgent(run,found);
  if(run.teamRoutine&&!run.stopped) addedRoutine(run,found);
  if(run.setting&&!run.stopped) changedSetting(run,found);
  if(run.skillEdit&&!run.stopped) patchedSkill(run,found);
  const asked=run.botChat&&!run.stopped?messagedAgent(run,found):null;
  // A Run whose model call fails (#879; `ending` failed, `failure` its words) writes no reply: the session holds the
  // person's message and the calls made, and the Run's record names the failure.
  // So does a Run every account of whose ran out (#622, `outOfQuota`): its record names the Engine's own usage words.
  if(!run.stopped&&(settings.ending==='failed'||run.outOfAccounts)) { run.liveFailed=true; run.liveEnded=true; endEvents(run.id,'run.failed',settings.ending==='failed'&&settings.failure===noProviderError?{error:noProviderError}:{}); return; }
  if(run.discarded) { found.messages.push({role:'assistant',content:lostTurnNotice,display_kind:'failed_turn',timestamp:at()}); run.liveEnded=true; return; }
  if(run.stopped) { if(!run.botChat) closeStopped(found,{waiting,stepped,written}); run.liveEnded=true; endEvents(run.id,'run.cancelled'); return; }
  const reply=settings.reply(inputText(run.input),run.asked.map(asked=>asked.answer??null),run.approvals.map(asking=>asking.choice??null),run.told??[]);
  run.output=reply;
  for(const piece of run.stopped||run.botChat?[]:reply.match(/\S+\s*/g)??[]) {
   if(run.stopped) break;
   await wait(settings.livePace);
   if(run.stopped) break;
   push(run.id,{event:'message.delta',delta:piece});
   written+=piece;
  }
  if(run.stopped) { if(!run.botChat) closeStopped(found,{waiting,stepped,written}); run.liveEnded=true; endEvents(run.id,'run.cancelled'); return; }
  found.messages.push({role:'assistant',content:reply,finish_reason:'stop',timestamp:at()});
  run.liveEnded=true;
  run.liveDone=true;
  endEvents(run.id,'run.completed');
  if(asked) setTimeout(()=>deliverToAgent(run,asked),settings.livePace);
 };
 // #1031: a Bot Chat turn's `message_agent` call (`messageAsks`), kept in the asking turn as the Engine keeps it: the
 // call, then the tool's `queued` answer naming the target by its @handle (tools/bot_mode_dm.py _start_delivery).
 const handleOf=profile=>profile==='default'?'hermes':profile;
 const messagedAgent=(run,found)=>{
  const ask=settings.messageAsks(inputText(run.input));
  if(!ask) return null;
  const target=String(ask.target).replace(/^@/,'')==='hermes'?'default':String(ask.target).replace(/^@/,'');
  const call=`call_${randomUUID().replaceAll('-','').slice(0,12)}`;
  const delivery=randomUUID().replaceAll('-','');
  const at=Date.now()/1000;
  found.messages.push({role:'assistant',content:'',tool_calls:[{id:call,type:'function',function:{name:'message_agent',arguments:JSON.stringify({target:ask.target,message:ask.message})}}],finish_reason:'tool_calls',timestamp:at},
   {role:'tool',tool_call_id:call,tool_name:'message_agent',content:JSON.stringify({status:'queued',delivery_id:delivery,to:`@${handleOf(target)}`,reply_delivery:'notification',detail:'Durably queued for the live Bot Chat owner. Do NOT wait or resend; finish your turn.',process_id:`proc_${delivery.slice(0,12)}`}),timestamp:at});
  return {target,message:ask.message,delivery,process:`proc_${delivery.slice(0,12)}`};
 };
 // The delivery, on the Engine and never in the sandbox: the target's Bot Chat, made if it has none, holds the message
 // under the head message_agent writes (bot_mode_dm.py:288) and the target's answer; then the reply comes back to the
 // asker's Bot Chat as a `process_complete` notice (`_persist_reply_when_done`), the runner's command naming the target
 // with `-p <profile>` and its output the delivery's JSON line. Nothing starts a turn for the asker.
 const deliverToAgent=(run,asked)=>{
  if(!settings.botChats.has(asked.target)) {
   const id=`local-${randomUUID().replaceAll('-','')}`;
   settings.botChats.set(asked.target,{id,title:'Bot Chat'});
   settings.sessions.set(id,{profile:asked.target,messages:[],started_at:Date.now()/1000});
   settings.sessionTitles.set(`${asked.target}:${id}`,'Bot Chat');
  }
  const chat=settings.botChats.get(asked.target);
  const there=settings.sessions.get(chat.id);
  const title=settings.botMarks.get(run.profile)?.['hermes-bots']?.title??run.profile;
  const head=`Message from 🤖 ${title} (@${handleOf(run.profile)}): `;
  const at=Date.now()/1000;
  const answer=settings.messageAgentFails?null:(settings.messageAgentReply??(text=>settings.reply(text,[],[],[])))(asked.message,asked.target);
  if(answer!==null) there.messages.push({role:'user',content:`${head}${asked.message}`,timestamp:at,display_kind:'internal_notification',platform_message_id:`bot:${asked.delivery}`},
   {role:'assistant',content:answer,finish_reason:'stop',timestamp:at+0.001});
  const output=answer!==null?JSON.stringify({outcome:`@${handleOf(asked.target)} replied.`,reply:answer,status:'settled',delivery_id:asked.delivery})
   :JSON.stringify({error:'The teammate could not be reached.',reason:'runtime_unavailable'});
  const command=`/opt/hermes/.venv/bin/python /opt/hermes/tools/bot_mode_dm.py --run-delivery --author '{"id":"bot:${run.profile}","name":"${handleOf(run.profile)}","is_bot":true}' query-file /tmp/hermes-dm-${asked.delivery.slice(0,8)} --profile-home ${asked.target==='default'?'/opt/data':`/opt/data/profiles/${asked.target}`} /opt/hermes/.venv/bin/hermes -p ${asked.target}`;
  const home=settings.sessions.get(run.sessionId);
  home?.messages.push({role:'user',content:`[IMPORTANT: Background process ${asked.process} ${answer!==null?'completed normally (exit code 0)':'exited (exit code 1)'}.\nCommand: ${command}\nOutput:\n${output}]`,
   timestamp:at+0.002,display_kind:'process_complete',display_metadata:{display_text:`Background Process ${answer!==null?'Finished':'Failed (exit 1)'}: ${command.slice(0,77)}...`}});
 };
 // The Engine's notifier (#844): a Card made from a session wakes that session with a user turn naming the Card and its
 // result, which the session's Agent answers; the session's next Run holds it.
 settings.kanban.told=(task,session,summary)=>{
  const found=settings.sessions.get(session); if(!found) return;
  const at=Date.now()/1000;
  found.messages.push({role:'user',content:`[kanban] Task ${task.id} completed. Title: ${task.title} Assignee: @${task.assignee} Result: ${summary??''}`,timestamp:at},
   {role:'assistant',content:'Noted.',timestamp:at+0.5});
 };
 // A cron job as the pinned release stores and lists it (cron/jobs.py create_job, web_server_cron.py
 // _annotate_cron_job). Only the shapes gtmworks reads are parsed: a five-field cron expression and "every <n>m|h".
 const cronStore=name=>{ if(!settings.cron.has(name)) settings.cron.set(name,[]); return settings.cron.get(name); };
 const parseCron=text=>{
  const value=String(text||'').trim();
  if(/^(\S+\s+){4}\S+$/.test(value)&&value.split(/\s+/).every(part=>/^[\d*,/-]+$/.test(part))) return {kind:'cron',expr:value,display:value};
  const every=/^every\s+(\d+)\s*(m|h)$/i.exec(value);
  if(every) { const minutes=Number(every[1])*(every[2].toLowerCase()==='h'?60:1); return {kind:'interval',minutes,display:`every ${minutes}m`}; }
  return null;
 };
 const nextRun=()=>new Date(Date.now()+864e5).toISOString();
 const cronJob=({name,prompt,schedule,timezone=null,paused=false,origin=null})=>{
  const parsed=parseCron(schedule); if(!parsed) throw new Error(`Invalid schedule '${schedule}'`);
  return {id:randomUUID().replaceAll('-','').slice(0,12),name:name||prompt.slice(0,50),prompt,skills:[],skill:null,model:null,provider:null,schedule:parsed,schedule_display:parsed.display,
   repeat:{times:null,completed:0},enabled:!paused,state:paused?'paused':'scheduled',paused_at:null,paused_reason:null,created_at:new Date().toISOString(),
   next_run_at:paused?null:nextRun(),last_run_at:null,last_status:null,last_error:null,deliver:'local',origin,...(timezone?{timezone}:{})};
 };
 // A job that delivers to `bot-chat` (#1029; cron/scheduler_delivery.py _deliver_to_bot_chat, the probe's question 5):
 // its result is a user turn of the profile's Bot Chat under the Engine's own wrapper, which the Agent answers; a reply
 // that is a silence marker sends nothing; a failed run's notice takes the same lane as a `diagnostic` turn, which the
 // Agent does not answer. A profile with no Bot Chat gets nothing (`no canonical Bot Chat`). The real Engine sends it on
 // its next housekeeping tick; here it is at once.
 const toBotChat=(job,owner)=>{
  if(!String(job.deliver??'').split(',').some(part=>part.trim().toLowerCase()==='bot-chat')) return;
  const chat=settings.botChats.get(owner); if(!chat) return;
  const found=settings.sessions.get(chat.id)??{profile:owner,messages:[]};
  settings.sessions.set(chat.id,found);
  const failed=settings.cronOutcome==='error';
  const output=failed?`⚠️ Cron '${job.name}' failed: The model did not answer.`:typeof settings.cronReply==='function'?settings.cronReply(job):settings.cronReply;
  if(!failed&&/^\s*\[SILENT\]/i.test(output)) return;
  const at=Date.now()/1000;
  const content=`[Cronjob "${job.name}" output — scheduled job, not the user. Review it, act on anything that needs action, and summarize for the chat.]\n\n${output}`;
  found.messages.push({role:'user',content,timestamp:at,display_kind:'internal_notification',platform_message_id:`bot:${randomUUID().replaceAll('-','')}`,
   ...(failed?{display_metadata:{notification_category:'diagnostic'}}:{})});
  if(!failed) found.messages.push({role:'assistant',content:settings.reply(content,[],[],[]),finish_reason:'stop',timestamp:at+0.001});
 };
 // The profile that holds a job: the hint when it does, else whichever profile does (web_routers/cron.py _job_owner_profile).
 const cronOwner=(id,hint)=>hint&&settings.cron.get(hint)?.some(job=>job.id===id)?hint:[...settings.cron].find(([,jobs])=>jobs.some(job=>job.id===id))?.[0]??null;
 // A job stored with a profile of its own (a test of an answer that mixed profiles) keeps it.
 const annotated=(job,name)=>({...job,profile:job.profile??name,profile_name:job.profile??name,hermes_home:name==='default'?'/opt/data':`/opt/data/profiles/${name}`,is_default_profile:name==='default',scheduler_heartbeat_age_s:3});
 // The toolsets the pinned release lets an api_server Run use when its profile names none (hermes-api-server).
 const defaultToolsets=['web','browser','terminal','file','code_execution','vision','image_gen','skills','todo','memory','session_search','delegation','cronjob','connections'];
 const configurable=['web','browser','terminal','file','code_execution','vision','video','image_gen','video_gen','x_search','tts','skills','todo','kanban','memory','session_search','connections','clarify','delegation','cronjob','computer_use'];
 const enabledToolsets=config=>{
  const effective=merge(settings.managedConfig,config);
  const listed=Array.isArray(effective?.platform_toolsets?.api_server)?effective.platform_toolsets.api_server:defaultToolsets;
  const disabled=settings.ignoreDisabled?[]:effective?.agent?.disabled_toolsets||[];
  return configurable.filter(name=>listed.includes(name)&&!disabled.includes(name));
 };
 // An Engine that lists a profile's MCP servers beside the configurable toolsets, as toolsets.py's registry resolves one
 // to `mcp-<server>` (a server with `enabled:false` is off). The pinned release leaves them out of /v1/toolsets; this is
 // the shape a later one that lists them answers with (#391).
 const appToolsets=config=>Object.entries(config?.mcp_servers||{}).filter(([,server])=>server&&typeof server==='object'&&server.enabled!==false).map(([name])=>({name:`mcp-${name}`,enabled:true}));
 const merge=(base,over)=>{ const out={...base}; for(const [key,value] of Object.entries(over||{})) out[key]=value&&typeof value==='object'&&!Array.isArray(value)&&base?.[key]&&typeof base[key]==='object'?merge(base[key],value):value; return out; };
 // The description and category a SKILL.md's front matter gives it, as the Engine lists them.
 const skillHeader=content=>{
  const header=/^---\r?\n([\s\S]*?)\r?\n---/.exec(content||'')?.[1]||'';
  const field=name=>(new RegExp(`(?:^|\\n)${name}:[ \\t]*["']?([^\\n"']*)["']?[ \\t]*(?:\\r?\\n|$)`).exec(header)?.[1]||'').trim();
  return {description:field('description'),category:field('category')||null};
 };
 const send=(response,code,body)=>{response.writeHead(code,{'Content-Type':'application/json',Location:'/must-not-follow'});response.end(JSON.stringify(body));};
 // An answer this Engine still owes a request it took, sent late on purpose (`startDelay`), and given at once when the
 // Engine closes (#1272): every spec file of a lane starts its own Engine at the same address, so a start whose answer a
 // close cut off is asked again by the app, under the same key, of the next file's Engine, which then runs the earlier
 // file's message on its own accounts. Closing gives the answer instead, as a running Engine would have, also to a start
 // that comes while it closes.
 const owed=new Map(); let closingNow=false; const starting=new Set();
 // Every start in flight, from its request to its answer written or its connection gone: a close waits for each.
 const inFlight=response=>{ const done=new Promise(resolve=>{ response.once('finish',resolve); response.once('close',resolve); }); starting.add(done); done.finally(()=>starting.delete(done)); };
 const owe=(response,answer,delay)=>{ if(closingNow) return answer(); const timer=setTimeout(()=>{ owed.delete(response); answer(); },delay); owed.set(response,{timer,answer}); response.once('close',()=>{ clearTimeout(timer); owed.delete(response); }); };
 // Every owed answer is given at once, and the close waits until every start in flight, those that came while it waited
 // too, is answered.
 const payOwed=async()=>{ closingNow=true; while(starting.size) { for(const [response,{timer,answer}] of owed) { clearTimeout(timer); owed.delete(response); answer(); } await Promise.all([...starting]); } };
 // The type the pinned release gives a managed file (mimetypes.guess_type, files.py _fs_mime_type).
 const mimeOf=name=>{const ext=(/\.([a-z0-9]+)$/i.exec(name)?.[1]||'').toLowerCase();
  return {png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',gif:'image/gif',webp:'image/webp',csv:'text/csv',md:'text/markdown',txt:'text/plain',json:'application/json',mp4:'video/mp4'}[ext]||'application/octet-stream';};
  // The entries of one folder: those a test set for it, or a profile's generated images (#353) or videos (#1141) folder,
  // which the Engine makes when its first file of that kind lands and not before — a profile with none has no such folder.
  const generatedRoot=/^\/opt\/data\/profiles\/([^/]+)\/cache\/generated\/(images|videos)$/;
  const entriesAt=path=>{ const generated=generatedRoot.exec(path); return settings.files.get(path)??(generated?settings[/** @type {'images'|'videos'} */(generated[2])].get(generated[1]):undefined); };
 // The memory an Agent's profile holds (#350): MEMORY.md's entries first, then USER.md's, each named by its position in
 // the combined list and a digest of its text (agent/learning_graph.py memory_node_id, memory_fingerprint).
 const memoryCards=name=>{
  const files=settings.memory.get(name)||{memory:[],profile:[]}; const cards=[];
  for(const source of ['memory','profile']) for(const text of files[source]) cards.push({source,text});
  return cards.map((card,index)=>({...card,index,id:`memory:${card.source}:${index}:${createHash('sha256').update(card.text.trim(),'utf8').digest('hex').slice(0,12)}`}));
 };
 const memoryTitle=text=>{ const first=text.split('\n')[0].trim().replace(/^#+\s*/,''); return first.length>80?`${first.slice(0,80)}…`:first; };
 const server=createServer((request,response)=>{
  if(request.method==='POST'&&/^\/p\/[^/]+\/v1\/runs$/.test(request.url||'')) inFlight(response);
  // How many requests are open on this listener at once, and the most ever (#781), and a wait before each is read.
  settings.openNow++; settings.openAtMost=Math.max(settings.openAtMost,settings.openNow);
  response.on('close',()=>{ settings.openNow--; });
  if(settings.answerDelay>0) { request.pause(); setTimeout(()=>request.resume(),settings.answerDelay); }
  let raw=''; request.on('data',chunk=>{raw+=chunk;}); request.on('end',()=>{
   settings.requests.push({method:request.method,path:request.url,authorization:request.headers.authorization,session:request.headers['x-hermes-session-key'],idempotency:request.headers['idempotency-key']});
   noteRoute(routes,request.method||'GET',request.url||'');
   const managed=settings.profiles.get(decodeURIComponent(request.url.match(/^\/p\/([^/]+)\//)?.[1]||''));
   const key=managed?managed.key:settings.key;
   const status=key&&request.headers.authorization===`Bearer ${key}`?settings.status:401;
   if(managed&&status===401) return send(response,401,{error:{message:request.headers.authorization,code:'gateway_auth_failed'}});
   if(status!==200) return send(response,status,{error:{message:request.headers.authorization}});
   const toolsetsPath=request.url.match(/^\/p\/([^/]+)\/v1\/toolsets$/);
   if(toolsetsPath&&!profileOf(decodeURIComponent(toolsetsPath[1]))&&settings.unknownProfiles.includes(decodeURIComponent(toolsetsPath[1]))) return send(response,404,{error:'Unknown or unconfigured profile'});
   if(toolsetsPath) { const name=decodeURIComponent(toolsetsPath[1]); const enabled=enabledToolsets(profileOf(name)?.config); return send(response,200,{object:'list',platform:'api_server',data:[...configurable.map(toolset=>({name:toolset,enabled:enabled.includes(toolset)})),...appToolsets(profileOf(name)?.config),...(pluginToolOffered(settings,name)?[{name:'gtmworks',label:'🔌 Gtmworks',description:pluginDescription(settings,name),enabled:true,tools:['gtmworks_make_agent','gtmworks_change_agent_setting','gtmworks_add_routine','gtmworks_remove_agent']}]:[])]}); }
   // A session's sidebar flag (#674; api_server.py _handle_patch_session): archived on the profile's own sessions, a
   // session the profile does not keep is 404 session_not_found, and a field it does not take is refused.
   const sessionPatch=request.method==='PATCH'&&request.url.match(/^\/p\/([^/]+)\/api\/sessions\/([^/?]+)$/);
   if(sessionPatch) {
    const [owner,id]=[decodeURIComponent(sessionPatch[1]),decodeURIComponent(sessionPatch[2])];
    const body=JSON.parse(raw||'{}');
    settings.sessionMarks.push({profile:owner,session:id,body,authorization:request.headers.authorization});
    if(settings.sessionMarkStatus) return send(response,settings.sessionMarkStatus,{error:{message:'Service unavailable'}});
    if(settings.sessionMarkRefused.has(`${owner}:${id}`)) return send(response,503,{error:{message:'Service unavailable'}});
    if(Object.keys(body).some(field=>!['title','end_reason','pinned','archived','hidden','unread'].includes(field))) return send(response,400,{error:{message:'Unsupported session fields',code:'unsupported_session_field'}});
    const kept=settings.sessions.get(id)?.profile===owner||settings.runs.some(run=>run.session===id&&run.profile===owner);
    if(!kept) return send(response,404,{error:{message:`Session not found: ${id}`,code:'session_not_found'}});
    if('title' in body) {
     const title=String(body.title??'').trim();
     if(title.length>100||title&&[...settings.sessionTitles].some(([held,taken])=>taken===title&&held!==`${owner}:${id}`&&held.startsWith(`${owner}:`))) return send(response,400,{error:{message:`Title '${title}' is already in use`,code:'invalid_title'}});
     if(title) settings.sessionTitles.set(`${owner}:${id}`,title); else settings.sessionTitles.delete(`${owner}:${id}`);
    }
    if(body.archived===true) settings.archivedSessions.add(`${owner}:${id}`); else if(body.archived===false) settings.archivedSessions.delete(`${owner}:${id}`);
    return send(response,200,{object:'hermes.session',session:{id,title:settings.sessionTitles.get(`${owner}:${id}`)??null,archived:settings.archivedSessions.has(`${owner}:${id}`)}});
   }
   // A session deleted (#1261; api_server.py _handle_delete_session, docs/engine-probes/session-delete.md): a profile's own
   // session goes with its title and marks; one it does not keep is 404 session_not_found, and one with a Run still open
   // is refused 409 session_active_turn and kept whole.
   const sessionDelete=request.method==='DELETE'&&request.url.match(/^\/p\/([^/]+)\/api\/sessions\/([^/?]+)$/);
   if(sessionDelete) {
    const [owner,id]=[decodeURIComponent(sessionDelete[1]),decodeURIComponent(sessionDelete[2])];
    settings.sessionDeletes.push({profile:owner,session:id,authorization:request.headers.authorization});
    if(settings.sessionDeleteStatus) return send(response,settings.sessionDeleteStatus,{error:{message:'Service unavailable'}});
    if(settings.unknownProfiles.includes(owner)) return send(response,404,{error:'Unknown or unconfigured profile'});
    if(settings.sessions.get(id)?.profile!==owner) return send(response,404,{error:{message:`Session not found: ${id}`,code:'session_not_found'}});
    if(settings.sessionsBusy.has(`${owner}:${id}`)) return send(response,409,{error:{message:`session '${id}' (or a delegate child) has an active turn lease or compression lock`,code:'session_active_turn'}});
    settings.sessions.delete(id); settings.sessionTitles.delete(`${owner}:${id}`); settings.archivedSessions.delete(`${owner}:${id}`);
    return send(response,200,{object:'hermes.session.deleted',id,deleted:true});
   }
   // The create-if-missing of a profile's one Bot Chat (#1027; api_server_bot_chat.py create_peer_bot_chat, the create
   // `hermes peer dm` makes): a session titled exactly `Bot Chat`, 201 with its id, refused a second time as
   // invalid_title and refused any field but the title and the source.
   const sessionCreate=request.method==='POST'&&request.url.match(/^\/p\/([^/]+)\/api\/sessions$/);
   if(sessionCreate) {
    const owner=decodeURIComponent(sessionCreate[1]); const sent=JSON.parse(raw||'{}');
    if(Object.keys(sent).some(field=>!['title','source'].includes(field))) return send(response,400,{error:{message:'A Bot Chat session takes a title and a source only',code:'bot_chat_parameters_unsupported'}});
    if(sent.title!=='Bot Chat') return send(response,400,{error:{message:`A Bot Chat session is titled 'Bot Chat'`,code:'invalid_title'}});
    const held=settings.botChats.get(owner);
    if(held) return send(response,400,{error:{message:`A session titled 'Bot Chat' already exists on ${owner}`,code:'invalid_title'}});
    const id=`local-${randomUUID().replaceAll('-','')}`;
    settings.botChats.set(owner,{id,title:sent.title});
    settings.sessions.set(id,{profile:owner,messages:[],started_at:Date.now()/1000});
    settings.sessionTitles.set(`${owner}:${id}`,sent.title);
    return send(response,201,{session:{id,source:'cli',user_id:'api-peer',title:sent.title}});
   }
   const runPath=request.url.match(/^\/p\/[^/]+\/v1\/runs(?:\/([^/]+))?$/);
   if(runPath&&request.method==='POST'&&!runPath[1]) {
    const key=request.headers['idempotency-key'];
    const onSession=(()=>{ try { const sent=JSON.parse(raw); return typeof sent?.session_id==='string'?sent.session_id:null; } catch { return null; } })();
    // The cap is asked before the key is (api_server_runs.py _handle_runs): a replay past it is refused the same way.
    if(onSession&&settings.runsAtOnce>0&&settings.runs.filter(each=>each.sessionId&&!each.liveEnded).length>=settings.runsAtOnce) {
     response.setHeader('Retry-After','1');
     return send(response,429,{error:{message:`Too many concurrent runs (max ${settings.runsAtOnce})`,type:'rate_limit_error',param:null,code:'rate_limit_exceeded'}});
    }
    // A session the Engine's socket made belongs to the socket's host: the Run API refuses a turn on it, with the socket
    // open or closed (docs/engine-probes/conversation-socket.md, lines 7.4 and 7.5; #1462).
    if(onSession&&settings.chat.made.has(onSession)) return send(response,409,{error:{message:'permission_denied',type:'invalid_request_error',param:null,code:'permission_denied'}});
    let run=settings.runs.find(run=>key&&run.key===key);
    if(!run&&onSession&&settings.runs.filter(each=>each.sessionId===onSession&&!each.turnStarted).length>=settings.sessionQueueLimit)
     return send(response,409,{error:{message:'queue_full',type:'invalid_request_error',param:null,code:'queue_full'}});
    // As the pinned release does (api_server_runs.py, run idempotency): the same key with another body is a conflict.
    if(run&&run.body!==raw) return send(response,409,{error:{message:'Idempotency-Key reused with a different request',code:'idempotency_key_conflict'}});
    if(!run) {
     const sent=JSON.parse(raw);
     if(settings.refusedModels.has(sent.model)) return send(response,400,{error:{message:`Model '${sent.model}' is not available`,type:'invalid_request_error'}});
     const asked=settings.questions(inputText(sent.input)).map(each=>({prompt_id:randomUUID().replaceAll('-','').slice(0,10),question:each.question,choices:each.choices??[],multi_select:each.multi_select===true,said:each.said,settled:null}));
     const approvals=settings.approvals(inputText(sent.input)).map(each=>({request_id:randomUUID().replaceAll('-',''),...requestOf(each),choices:each.choices??['once','deny','session','always'],said:each.said,settled:null}));
     const runProfile=decodeURIComponent(request.url.match(/^\/p\/([^/]+)\//)?.[1]||'default');
     // A Run whose session is the profile's Bot Chat is a Bot Chat turn (#1027): it answers a delivery id, its event
     // stream carries only its end, and the stored message names the delivery as `bot:<delivery_id>`.
     const botChat=typeof sent.session_id==='string'&&[...settings.botChats.values()].some(chat=>chat.id===sent.session_id);
     const asks=settings.routineAsks(inputText(sent.input));
     if(asks&&enabledToolsets(profileOf(runProfile)?.config).includes('cronjob')) cronStore(runProfile).push(cronJob({...asks,origin:{platform:'api_server'}}));
     run={id:`run_${instance}_${settings.runs.length+1}`,profile:runProfile,key,session:request.headers['x-hermes-session-key'],input:sent.input,instructions:sent.instructions,history:sent.conversation_history,body:raw,reads:0,asked,approvals,created:Date.now()/1000,
      ...(botChat?{botChat:true,deliveryId:randomUUID().replaceAll('-','')}:{}),
      told:(settings.sessions.get(typeof sent.session_id==='string'?sent.session_id:request.headers['x-hermes-session-key'])?.messages??[]).filter(message=>message.role==='user'&&String(message.content).startsWith('[kanban]')).map(message=>message.content)}; settings.runs.push(run);
     const card=enabledToolsets(profileOf(runProfile)?.config).includes('kanban')?settings.kanbanAsks(inputText(sent.input),String(sent.instructions??'')):null;
     if(card) run.card=card;
     const agent=pluginToolOffered(settings,runProfile)&&typeof sent.session_id==='string'?settings.agentAsks(inputText(sent.input)):null;
     if(agent) run.agent=agent;
     const setting=pluginToolOffered(settings,runProfile)&&typeof sent.session_id==='string'?settings.settingAsks(inputText(sent.input)):null;
     if(setting&&!agent) run.setting=setting;
     const teamRoutine=pluginToolOffered(settings,runProfile)&&typeof sent.session_id==='string'?settings.teamRoutineAsks(inputText(sent.input)):null;
     if(teamRoutine) run.teamRoutine=teamRoutine;
     const skillEdit=enabledToolsets(profileOf(runProfile)?.config).includes('skills')?settings.skillAsks(inputText(sent.input),name=>{ const owner=skillOwner(runProfile,name); return owner?settings.skills.get(owner).get(name):null; }):null;
     if(skillEdit) run.skillEdit=skillEdit;
     const runProvider=sent.provider??profileOf(runProfile)?.provider;
     const runModel=sent.model??profileOf(runProfile)?.model;
     const accounts=(settings.defaultPool[runProvider]||[]).filter(row=>row.auth_type==='oauth');
     // One provider's accounts in the pool's order: each switched on and not exhausted is asked until one has quota.
     const tryAccounts=(provider,model,rows,{record})=>{
      let using=null;
      for(const row of rows) {
       if(row.off||row.last_status==='exhausted') continue;
       settings.modelCalls.push({run:run.id,account:row.id,provider,model});
       if(using&&record) settings.switches.push({id:randomUUID().replaceAll('-',''),provider,from:using.id,to:row.id,at:Date.now()/1000});
       using=row;
       if(!settings.outOfQuota.has(row.id)) { settings.answeredOn.set(run.id,row.id); run.served={provider,model}; return true; }
       row.last_status='exhausted';
      }
      return false;
     };
     // The pair that answered (api_server_runs.py _served_runtime): the Run's own, or the fallback entry it moved to.
     if(runProvider&&runModel) run.served={provider:runProvider,model:runModel};
     run.requested=sent.provider&&sent.model?{provider:sent.provider,model:sent.model}:null;
     if(accounts.length&&!tryAccounts(runProvider,runModel,accounts,{record:true})) {
      const saved=profileOf(runProfile)?.config||{};
      const entries=raw=>(Array.isArray(raw)?raw:raw&&typeof raw==='object'?[raw]:[]).filter(entry=>entry?.provider&&entry?.model);
      for(const entry of [...entries(saved.fallback_providers),...entries(saved.fallback_model)]) {
       settings.fallbacks.push({run:run.id,provider:entry.provider,model:entry.model});
       if(tryAccounts(entry.provider,entry.model,settings.defaultPool[entry.provider]||[],{record:false})) break;
      }
      if(!settings.answeredOn.has(run.id)) run.outOfAccounts=true;
     }
     streams.set(run.id,{backlog:[],next:0,ended:false,readers:new Set()});
     if(run.card&&typeof sent.session_id!=='string') madeCard(run);
     if(typeof sent.session_id==='string') { run.sessionId=sent.session_id; run.session=sent.session_id; if(pausedBehind(run)) endEvents(run.id,'run.failed',{error:'unknown_execution'}); void play(run); }
    }
    // A start whose answer is lost: the run exists, but the connection closes before any answer (loseStarts of them).
    if(settings.loseStarts>0) { settings.loseStarts--; request.socket.destroy(); return; }
    // A slow Engine (#756): the start is answered this many milliseconds late, the run already made.
    const started={run_id:run.id,status:'started',replayed:run.reads>0};
    if(settings.startDelay>0) { owe(response,()=>send(response,202,started),settings.startDelay); return; }
    return send(response,202,started);
   }
   if(runPath&&request.method==='GET') {
    const run=settings.runs.find(run=>run.id===runPath[1]);
    // A Run a spec's in-process fake engine started on this profile (`heldElsewhere`) is this Engine's too: the lane's
    // worker reads it here as still running, never as lost, and the spec's own reader closes it (#889).
    if(!run&&settings.heldElsewhere?.(runPath[1])) return send(response,200,{object:'hermes.run',run_id:runPath[1],status:'running',pending_controls:[]});
    if(!run) return send(response,404,{error:{message:`Run not found: ${runPath[1]}`,code:'run_not_found'}});
    // As measured on the pinned release (#141, the install check): a Run's record has when it was made and nothing of when
    // it ended; its end is in its events.
    const times={created_at:run.created};
    if(run.lost) return send(response,200,{object:'hermes.run',run_id:run.id,status:'unknown',session_id:run.session,admission_id:`adm${run.id.slice(-12)}`,execution_generation:1,output:'',usage:{},pending_controls:[],...times});
    if(run.sessionId&&!run.stopped) {
     // What a Run on a chosen session waits on now (#878), in the record's own shape, as below.
     const question=run.asked.find(asked=>asked.live&&!asked.settled);
     const approval=run.approvals.find(asking=>asking.live&&!asking.settled);
     return send(response,200,{object:'hermes.run',run_id:run.id,status:run.liveFailed?'failed':run.liveDone?'completed':approval?'waiting_for_approval':run.turnStarted?'running':'queued',session_id:run.session,...times,...(run.deliveryId?{delivery_id:run.deliveryId}:{}),
      pending_controls:question?[{kind:'clarify',prompt_id:question.prompt_id,execution_generation:1,question:`${question.question}\nReply "skip" to skip this question.`,choices:question.choices.map((choice,index)=>index===0&&question.choices.length>=2?`${choice} (Recommended)`:choice),multi_select:question.multi_select}]:approval?[approvalControl(approval)]:[],
      // The pair that answered a finished Run (api_server_runs.py _served_runtime), as on a Run with no session.
      ...(run.liveDone&&run.served?{runtime:{...run.served,route_source:run.requested?'raw_request':'global',...(run.requested?{requested:run.requested}:{})}}:{}),
      ...(run.liveDone?{output:run.output??settings.reply(inputText(run.input),[],[])}:{}),...(run.liveFailed&&run.outOfAccounts?{output:settings.modelCalls.some(call=>call.run===run.id)?settings.noAccountText:settings.usageLimitText}:run.liveFailed&&settings.failure?{output:settings.failure===noProviderError?noProviderCopy:settings.failure}:{})});
    }
    if(run.stopped) { endEvents(run.id,'run.cancelled'); return send(response,200,{object:'hermes.run',run_id:run.id,status:'cancelled',session_id:run.session,pending_controls:[],...times}); }
    // As measured on the pinned release: the skip hint is appended to the question, and the first of two or more
    // choices is marked recommended.
    const waiting=run.asked?.find(asked=>!asked.settled);
    if(waiting) paused(run,waiting.prompt_id,'clarify',waiting.said);
    if(waiting) return send(response,200,{object:'hermes.run',run_id:run.id,status:'running',session_id:run.session,pending_controls:[{kind:'clarify',prompt_id:waiting.prompt_id,execution_generation:1,
     question:`${waiting.question}\nReply "skip" to skip this question.`,choices:waiting.choices.map((choice,index)=>index===0&&waiting.choices.length>=2?`${choice} (Recommended)`:choice),multi_select:waiting.multi_select}]});
    // The request as the pinned release keeps it (gateway/session_pending_controls.py register): its words and the
    // choices it takes back, in pending_controls.
    const standing=allowlistOf(run.profile);
    for(const each of run.approvals||[]) { if(each.settled) continue; if(!each.kept.some(key=>standing.includes(key))) break; Object.assign(each,{settled:'answered',choice:'standing'}); }
    const asking=run.approvals?.find(each=>!each.settled);
    if(asking) paused(run,asking.request_id,'terminal',asking.said);
    if(asking) return send(response,200,{object:'hermes.run',run_id:run.id,status:'waiting_for_approval',session_id:run.session,...times,pending_controls:[approvalControl(asking)]});
    const done=run.reads++>=settings.pendingReads;
    if(done&&run.outOfAccounts) { endEvents(run.id,'run.failed'); return send(response,200,{object:'hermes.run',run_id:run.id,status:'failed',session_id:run.session,...times,
     output:settings.modelCalls.some(call=>call.run===run.id)?settings.noAccountText:settings.usageLimitText,pending_controls:[]}); }
    if(done) endEvents(run.id,settings.ending==='completed'?'run.completed':'run.failed',settings.ending==='failed'&&settings.failure===noProviderError?{error:noProviderError}:{});
    return send(response,200,{object:'hermes.run',run_id:run.id,status:done?settings.ending:'running',session_id:run.session,...times,...(done&&settings.ending==='completed'&&run.served?{runtime:{...run.served,route_source:run.requested?'raw_request':'global',...(run.requested?{requested:run.requested}:{})}}:{}),...(done&&settings.ending==='completed'?{output:settings.reply(inputText(run.input),(run.asked||[]).map(asked=>asked.answer??null),(run.approvals||[]).map(asking=>asking.choice??null))}:{}),...(done&&settings.ending==='failed'&&settings.failure?{output:settings.failure===noProviderError?noProviderCopy:settings.failure}:{}),...(done&&settings.usage?{usage:settings.usage}:{}),pending_controls:[]});
   }
   // The run's own routes (api_server_runs.py): stop, the answer to the question it waits for, which takes exactly
   // request_id, execution_generation and answer, and the choice for the request it waits on, which takes exactly
   // request_id, execution_generation and choice (api_server_authority_runs.py respond_run, #1139).
   const runAction=request.url.match(/^\/p\/[^/]+\/v1\/runs\/([^/]+)\/(stop|clarify|approval|resolve-unknown)$/);
   if(runAction&&request.method==='POST') {
    const run=settings.runs.find(run=>run.id===runAction[1]);
    // The acknowledgement of a lost turn (api_server_authority_runs.py resolve_unknown_run): exactly its admission and
    // generation; it ends the turn stopped, the session closed with the Engine's own boundary row, and the Runs behind it
    // go on. A second one answers the same receipt.
    if(runAction[2]==='resolve-unknown') {
     settings.unknownResolutions.push({run:runAction[1],body:raw});
     if(!run) return send(response,404,{error:{message:`Run not found: ${runAction[1]}`,code:'run_not_found'}});
     let sent=null; try { sent=JSON.parse(raw); } catch { sent=null; }
     const admission=`adm${run.id.slice(-12)}`;
     if(!sent||typeof sent!=='object'||Object.keys(sent).sort().join()!=='admission_id,execution_generation') return send(response,400,{error:{message:'invalid_params',code:'invalid_params'}});
     if(sent.admission_id!==admission) return send(response,409,{error:{message:'not_found',code:'not_found'}});
     if(sent.execution_generation!==1) return send(response,409,{error:{message:'stale_generation',code:'stale_generation'}});
     if(!run.lost&&!run.discarded) return send(response,409,{error:{message:'stale_generation',code:'stale_generation'}});
     if(run.lost) { run.lost=false; run.discarded=true; run.stopped=true; run.release?.(); }
     return send(response,200,{run_id:run.id,admission_id:admission,status:'terminal',outcome:'interrupted',execution_generation:1});
    }
    if(run?.lost&&runAction[2]==='stop') return send(response,409,{error:{message:'unknown_execution',code:'unknown_execution'}});
    if(runAction[2]==='stop') {
     if(!run) return send(response,404,{error:{message:`Run not found: ${runAction[1]}`,code:'run_not_found'}});
     // A Run held before it began stops there too: the session's next Run goes on, as the Engine's does.
     run.stopped=true; run.release?.(); return send(response,200,{run_id:run.id,status:'stopping'});
    }
    let body=null; try { body=JSON.parse(raw); } catch { body=null; }
    if(runAction[2]==='approval') {
     // `holdPermit` keeps the next approval open at the Engine until the promise it gives settles (#1125); the route
     // then answers it as it would have on arrival.
     if(settings.holdPermit) { const held=settings.holdPermit; settings.holdPermit=null; return void held(runAction[1]).then(()=>{ approve(); }); }
     return approve();
    }
    function approve() {
     const permitted=(status,result)=>{ settings.permits.push({run:runAction[1],status,body}); return send(response,status,settings.flatPermitErrors&&result.error?result.error:result); };
     if(!run) return permitted(404,{error:{message:`Run not found: ${runAction[1]}`,code:'run_not_found'}});
     if(!body||typeof body!=='object') return permitted(400,{error:{message:'Invalid JSON'}});
     const invalid=()=>permitted(400,{error:{message:'invalid_params',code:'invalid_params'}});
     if(Object.keys(body).sort().join()!=='choice,execution_generation,request_id') return invalid();
     // A Run that no longer runs its turn, or another turn's generation, is stale; a request it no longer waits on
     // (answered, timed out, another id) is not pending; a choice the request does not offer is refused.
     const ended=run.stopped||run.liveDone||!run.asked.some(each=>!each.settled)&&!run.approvals.some(each=>!each.settled)&&run.reads>settings.pendingReads;
     if(ended||body.execution_generation!==1) return permitted(409,{error:{message:'stale_generation',code:'stale_generation'}});
     const asking=run.approvals.find(each=>!each.settled&&each.request_id===body.request_id);
     if(!asking) return permitted(409,{error:{message:'approval_not_pending',code:'approval_not_pending'}});
     if(!asking.choices.includes(body.choice)) return invalid();
     const choice=body.choice;
     Object.assign(asking,{settled:'answered',choice});
     if(choice==='always') {
      const keep=key=>{ const home=profileOf(run.profile); if(home) { home.config={...home.config,command_allowlist:[...new Set([...allowlistOf(run.profile),key])]}; if(run.profile==='default') settings.defaultConfig=home.config; } };
      if(settings.keptDelay>0) asking.kept.forEach((key,index)=>setTimeout(()=>keep(key),settings.keptDelay*(index+1)).unref());
      else asking.kept.forEach(keep);
     }
     return permitted(200,{run_id:run.id,status:'resolved',prompt_id:asking.request_id});
    }
    const answered=(status,result)=>{ settings.answers.push({run:runAction[1],status,body}); return send(response,status,result); };
    if(!body||typeof body!=='object'||Object.keys(body).sort().join()!=='answer,execution_generation,request_id'||typeof body.answer!=='string') return answered(400,{error:{message:'Invalid parameters',code:'invalid_params'}});
    if(!run) return answered(404,{error:{message:`Run not found: ${runAction[1]}`,code:'run_not_found'}});
    const asked=run.asked?.find(each=>each.prompt_id===body.request_id);
    const ended=run.stopped||run.liveDone||!run.asked?.some(each=>!each.settled)&&run.reads>settings.pendingReads;
    if(!asked||body.execution_generation!==1||ended||asked.settled==='expired') return answered(409,{error:{message:'Stale generation',code:'stale_generation'}});
    if(asked.settled) return answered(409,{error:{message:'No clarify request is pending',code:'approval_not_pending'}});
    Object.assign(asked,{settled:'answered',answer:body.answer});
    return answered(200,{run_id:run.id,status:'resolved',prompt_id:asked.prompt_id});
   }
   // A run's events, read again after `last_seq` (or Last-Event-ID): the stream opens with a comment, says so when older
   // events it had are gone, replays the rest and follows the run until it ends.
   const eventsPath=request.url.match(/^\/p\/[^/]+\/v1\/runs\/([^/?]+)\/events(?:\?(.*))?$/);
   if(eventsPath&&request.method==='GET') {
    if(settings.stallEvents) return;
    const stream=streams.get(decodeURIComponent(eventsPath[1]));
    if(!stream) return send(response,404,{error:{message:`Run not found: ${eventsPath[1]}`,code:'run_not_found'}});
    const raw=request.headers['last-event-id']??new URLSearchParams(eventsPath[2]||'').get('last_seq');
    const parsed=Number.parseInt(String(raw??''),10); const last=Number.isNaN(parsed)?-1:Math.max(-1,parsed);
    response.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'}); response.write(': open\n\n');
    const replay=stream.backlog.filter(item=>item.seq>last);
    if(replay.length&&replay[0].seq>last+1) response.write(`data: ${JSON.stringify({event:'replay.truncated',run_id:eventsPath[1],oldest_retained_seq:replay[0].seq})}\n\n`);
    for(const item of replay) { if(!item.event) return response.end(': stream closed\n\n'); response.write(frame(item)); }
    if(stream.ended) return response.end(': stream closed\n\n');
    stream.readers.add(response); response.on('close',()=>stream.readers.delete(response));
    return;
   }
   send(response,200,request.url.endsWith('/health')?{status:'ok',platform:'hermes-agent',version:settings.version}:{object:'hermes.api_server.capabilities',platform:'hermes-agent',features:settings.features});
  });
 });
 // The routes and answers observed on the pinned release's dashboard (port 9119), authenticated by its session token.
 const manage=(/** @type {import('node:http').IncomingMessage} */ request,/** @type {import('node:http').ServerResponse} */ response)=>{
  const chunks=/** @type {Buffer[]} */([]); request.on('data',chunk=>{chunks.push(chunk);}); request.on('end',()=>{
   const bytes=Buffer.concat(chunks); const raw=bytes.toString('utf8');
   let body=null; try { body=raw?JSON.parse(raw):null; } catch { body=null; }
   settings.managementRequests.push({method:request.method,path:request.url,authorization:request.headers.authorization,range:request.headers.range,body});
   const url=new URL(request.url,'http://management');
   // The vendor's redirect reaches Hermes's OAuth callback with no session token; it answers with its own page.
   const callback=url.pathname.match(/^\/api\/mcp\/oauth\/callback\/([^/]+)$/);
   if(callback&&request.method==='GET') {
    settings.appCallbacks.push(url.search);
    const page=(code,html)=>{response.writeHead(code,{'Content-Type':'text/html'});response.end(html);};
    const flow=[...settings.appFlows.values()].find(found=>found.server===decodeURIComponent(callback[1])&&found.status==='authorization_required'&&found.state===url.searchParams.get('state'));
    if(!flow) return page(404,'<h1>OAuth flow expired</h1><p>Return to Hermes and try again.</p>');
    if(url.searchParams.get('error')) { flow.status='error'; return page(400,'<h1>Authorization failed</h1><p>Return to Hermes for details.</p>'); }
    if(settings.approveApps) { flow.status='approved'; settings.appTokens.add(`${flow.profile}:${flow.server}`); }
    else flow.status='callback_received';
    return page(200,'<h1>Authorization received</h1><p>You can close this tab and return to Hermes.</p>');
   }
   if(request.headers.authorization!==`Bearer ${settings.key}`) return send(response,401,{error:'session_expired',message:request.headers.authorization});
   if(settings.managementStatus!==200) return send(response,settings.managementStatus,{detail:request.headers.authorization});
   const answeredFor=url.searchParams.get('profile')??(typeof body?.profile==='string'?body.profile:'');
   if(settings.profileStatus.has(answeredFor)) return send(response,settings.profileStatus.get(answeredFor),{detail:'Profile unavailable'});
   // An Agent's Library (#194, #395). `/api/files?path=` lists a folder under the managed root with each entry's size,
   // time and resolved path (hermes_cli/web_routers/files.py 616, web_server_files.py _managed_file_entry), refusing a
   // path outside it (403), and `/api/files/download?path=` serves one file of it (files.py 813). `/api/fs/read-text` and
   // `/api/fs/download` with a profile read that profile's ssh workspace, the work sandbox (files.py 1032 and 1356 through
   // _remote_fs_backend): a /work path is the work folder, and any other path is not a file the sandbox holds (404).
   if(url.pathname.startsWith('/api/fs/')&&settings.sandboxDown) return send(response,503,{detail:'SSH workspace unavailable'});
   if(/^\/api\/(fs\/(read-text|download)|files\/download)$/.test(url.pathname)&&settings.filesRefused.has(url.searchParams.get('path')||'')) return send(response,403,{detail:'Access denied'});
   if(url.pathname==='/api/files/upload'&&request.method==='POST') {
    const path=typeof body?.path==='string'?body.path:'';
    if(!path.startsWith('/opt/data/')||path.split('/').includes('..')) return send(response,403,{detail:'Path outside managed files root'});
    const data=/^data:[^;,]*;base64,(.*)$/.exec(typeof body?.data_url==='string'?body.data_url:'');
    if(!data) return send(response,400,{detail:'Invalid data URL'});
    const cut=path.lastIndexOf('/'), name=path.slice(cut+1);
    // Every folder above the file is made, as target.parent.mkdir(parents=True) does.
    for(let at=path.slice(0,cut);at.length>'/opt/data'.length;at=at.slice(0,at.lastIndexOf('/'))) {
     const parent=at.slice(0,at.lastIndexOf('/')), folder=at.slice(at.lastIndexOf('/')+1);
     const held=settings.files.get(parent)??[];
     if(!held.some(entry=>entry.name===folder)) settings.files.set(parent,[...held,{name:folder,isFolder:true}]);
     if(!settings.files.has(at)) settings.files.set(at,[]);
    }
    const bytes=Buffer.from(data[1],'base64');
    const entries=(settings.files.get(path.slice(0,cut))??[]).filter(entry=>entry.name!==name);
    settings.files.set(path.slice(0,cut),[...entries,{name,size:bytes.length}]);
    settings.fileBytes.set(path,{body:bytes});
    return send(response,200,{ok:true,entry:{name,path,is_directory:false,size:bytes.length},path});
   }
   // DELETE /api/files (web_routers/files.py 966): a file or a folder, the folder only whole with `recursive`. Used by
   // #1056's first start to take the main Agent's old copy of the plugin out of its profile, and by the Library's delete
   // in a generated images or videos folder (#1260). `..` is refused (400) and a path out of the files root (403). As on
   // the pinned Engine (docs/engine-probes/library-writes.md): the work folder is mounted read-only, so nothing in it is
   // deleted (500, a folder 409); a link listed in a folder is resolved and what it points at is deleted; every request
   // is kept in `deleted`.
   if(url.pathname==='/api/files'&&request.method==='DELETE') {
    const asked=typeof body?.path==='string'?body.path.replace(/\/+$/,''):'';
    settings.deleted.push({path:asked,recursive:body?.recursive===true});
    if(asked.split('/').includes('..')) return send(response,400,{detail:"Path cannot contain '..'"});
    if(!asked.startsWith('/opt/data/')) return send(response,403,{detail:'Path outside managed files root'});
    const cut=asked.lastIndexOf('/'), listed=(entriesAt(asked.slice(0,cut))||[]).find(entry=>entry.name===asked.slice(cut+1));
    const path=listed?.resolves&&!listed.broken?listed.resolves:asked;
    const parent=path.slice(0,path.lastIndexOf('/')), name=path.slice(path.lastIndexOf('/')+1);
    const entry=(entriesAt(parent)||[]).find(item=>item.name===name);
    const folder=settings.files.has(path)||!!entriesAt(path)||entry?.isFolder===true, file=settings.fileBytes.has(path)||(!!entry&&entry.isFolder!==true);
    if(!folder&&!file) return send(response,404,{detail:'Path not found'});
    if(path.startsWith('/opt/data/work/')) return send(response,folder?409:500,{detail:`Could not delete path: [Errno 30] Read-only file system: '${path}'`});
    if(folder&&!body?.recursive&&(entriesAt(path)||[]).length) return send(response,409,{detail:'Directory is not empty'});
    if(folder) {
     for(const key of [...settings.files.keys()]) if(key===path||key.startsWith(`${path}/`)) settings.files.delete(key);
     for(const key of [...settings.fileBytes.keys()]) if(key.startsWith(`${path}/`)) settings.fileBytes.delete(key);
    } else settings.fileBytes.delete(path);
    const generated=generatedRoot.exec(parent);
    const kept=(entriesAt(parent)||[]).filter(item=>item.name!==name);
    if(generated&&!settings.files.has(parent)) settings[/** @type {'images'|'videos'} */(generated[2])].set(generated[1],kept);
    else settings.files.set(parent,kept);
    return send(response,200,{ok:true,path});
   }
   if(url.pathname==='/api/gateway/restart'&&request.method==='POST') {
    settings.restarts++;
    // Each loaded plugin's toolset carries the description its plugin.yaml held at the restart, as the Engine reports it.
    settings.pluginsLoaded=new Map([...settings.profiles].filter(([name,held])=>settings.fileBytes.has(`/opt/data/profiles/${name}/plugins/gtmworks/plugin.yaml`)
     &&Array.isArray(held.config?.plugins?.enabled)&&held.config.plugins.enabled.includes('gtmworks'))
     .map(([name])=>[name,/^description: "(.*)"$/m.exec(Buffer.from(settings.fileBytes.get(`/opt/data/profiles/${name}/plugins/gtmworks/plugin.yaml`).body).toString())?.[1]??'']));
    return send(response,200,{ok:true,pid:4242,name:'gateway-restart'});
   }
   if(url.pathname==='/api/plugins/gtmworks/server-restarts') {
    const named=url.searchParams.get('profile')||'default';
    if(!pluginLoaded(settings,named)) return send(response,404,{detail:'Plugin not found'});
    if(request.method!=='POST') return send(response,405,{detail:'Method Not Allowed'});
    if(typeof body?.server!=='string'||!/^[a-z][a-z0-9_-]{0,63}$/.test(body.server)) return send(response,422,{detail:'server'});
    if(settings.serverRestartFail.has(`${named}:${body.server}`)) return send(response,500,{detail:'Internal Server Error'});
    const entry=settings.profiles.get(named)?.config?.mcp_servers?.[body.server];
    settings.serverRestarts.set(named,[...(settings.serverRestarts.get(named)??[]),{server:body.server,entry:entry?JSON.parse(JSON.stringify(entry)):null}]);
    return send(response,200,{ok:true,server:body.server,asked:Date.now()/1000});
   }
   // #1133: the plugin's relay route, as the plugin serves it (lib/engine/gtmworks-plugin/dashboard/plugin_api.py): the
   // person's answer goes to the flow waiting in the gateway's loopback receiver, which checks the state itself and saves
   // the App's token. Only `found` and the receiver's status leave it.
   const relayed=url.pathname.match(/^\/api\/plugins\/gtmworks\/oauth-relay\/([^/]+)$/);
   if(relayed) {
    const named=url.searchParams.get('profile')||'default';
    if(!pluginLoaded(settings,named)) return send(response,404,{detail:'Plugin not found'});
    const server=decodeURIComponent(relayed[1]);
    const state=settings.oauthReceivers.get(`${named}:${server}`);
    if(state===undefined) return send(response,200,{found:false,why:'no receiver kept'});
    if(url.searchParams.get('state')!==state) return send(response,200,{found:true,receiver:400});
    settings.appTokens.add(`${named}:${server}`);
    return send(response,200,{found:true,receiver:200});
   }
   const pluginRoute=url.pathname.match(/^\/api\/plugins\/gtmworks\/(owner-sessions)$/);
   if(pluginRoute) {
    const named=url.searchParams.get('profile')||'default';
    if(!pluginLoaded(settings,named)) return send(response,404,{detail:'Plugin not found'});
    const held=settings.ownerSessions.get(named)??new Map(); settings.ownerSessions.set(named,held);
    const now=Date.now()/1000;
    if(request.method==='GET') return send(response,200,{sessions:[...held].filter(([,mark])=>mark.until>now).map(([session_id,mark])=>({session_id,...mark}))});
    if(request.method==='POST') {
     if(typeof body?.session_id!=='string'||!body.session_id||typeof body?.person!=='string'||!body.person) return send(response,422,{detail:'session_id, person'});
     const until=now+Math.min(Math.max(Number.isInteger(body.seconds)?body.seconds:900,1),3600);
     const tools=Array.isArray(body.tools)&&body.tools.every(tool=>['make','connections'].includes(tool))?body.tools:undefined;
     held.set(body.session_id,{person:body.person,until,...(tools?{tools}:{})});
     return send(response,200,{ok:true,session_id:body.session_id,until});
    }
    // #886: a person's every mark taken off, as the plugin's DELETE route does.
    if(request.method==='DELETE') {
     const person=url.searchParams.get('person')||'';
     if(!person) return send(response,422,{detail:'person'});
     let removed=0; for(const [session_id,mark] of held) if(mark.person===person) { held.delete(session_id); removed++; }
     return send(response,200,{ok:true,person,removed});
    }
    return send(response,405,{detail:'Method Not Allowed'});
   }
   // #1156: a Card's line, as the plugin's route sets it (gtmworks-plugin/lines.py): the tenant to a slug or to none and,
   // in the same step, one comment in the fixed form under `gtmworks`; the line the Card has already changes nothing.
   if(url.pathname==='/api/plugins/gtmworks/card-lines') {
    const named=url.searchParams.get('profile')||'default';
    if(!pluginLoaded(settings,named)) return send(response,404,{detail:'Plugin not found'});
    if(request.method!=='POST') return send(response,405,{detail:'Method Not Allowed'});
    const person=typeof body?.person==='string'?body.person.split(/\s+/).filter(Boolean).join(' ').slice(0,200):'';
    if(typeof body?.card!=='string'||!body.card||!person||!body||!('line' in body)) return send(response,422,{detail:'card, line, person'});
    const line=body.line;
    if(line!==null&&(typeof line!=='string'||line.length>64||line==='none'||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(line))) return send(response,422,{detail:'line must be a line\'s slug, or null for Whole Company'});
    const task=settings.kanban.tasks.find(found=>found.id===body.card);
    if(!task) return send(response,404,{detail:`Card ${body.card} not found`});
    if(task.status==='archived') return send(response,409,{detail:`Card ${body.card} is archived and keeps its line`});
    const old=typeof task.tenant==='string'&&task.tenant.trim()?task.tenant:null;
    if(old===line) return send(response,200,{ok:true,card:task.id,old,new:line,changed:false,comment:null});
    task.tenant=line;
    settings.kanban.event(task.id,'edited',{fields:['tenant']});
    const text=`Line changed: ${old===null?'none':old.split(/\s+/).filter(Boolean).join(' ')} -> ${line??'none'}, by ${person}`;
    settings.kanban.comment(task.id,'gtmworks',text);
    return send(response,200,{ok:true,card:task.id,old,new:line,changed:true,comment:{id:settings.kanban.comments.length,author:'gtmworks',body:text}});
   }
   // #1160: a removed line's own Skill, deleted from the Company's shared space as the plugin's route deletes it
   // (gtmworks-plugin/lines.py remove_skill): only `line-<slug>` of a `cs-…` space; one the space lacks is left.
   if(url.pathname==='/api/plugins/gtmworks/line-skills') {
    const named=url.searchParams.get('profile')||'default';
    if(!pluginLoaded(settings,named)) return send(response,404,{detail:'Plugin not found'});
    if(request.method!=='DELETE') return send(response,405,{detail:'Method Not Allowed'});
    const space=url.searchParams.get('space')??''; const slug=url.searchParams.get('slug')??'';
    if(!/^cs-[0-9a-f]{32}$/.test(space)) return send(response,422,{detail:'space must be a Company\'s shared space'});
    if(slug.length>64||slug==='none'||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return send(response,422,{detail:'slug must be a line\'s slug'});
    if(!settings.profiles.has(space)) return send(response,404,{detail:`Profile '${space}' does not exist.`});
    if(settings.lineSkillRemoveFail) return send(response,500,{detail:`Skill 'line-${slug}' could not be deleted`});
    const removed=settings.skills.get(space)?.delete(`line-${slug}`)??false;
    if(removed) settings.skillLocks.delete(`${space}:line-${slug}`);
    return send(response,200,{ok:true,space,slug,removed});
   }
   // #1263: a file uploaded, a folder made and a file or an empty folder deleted in a profile's own folder of the work
   // folder, as the plugin's routes answer (gtmworks-plugin/library.py), on the same entries `/api/files` lists under
   // /opt/data/work. A folder that is, or lies behind, a link (`resolved`, or an entry that `resolves` elsewhere) is
   // missing, and a name that is a link is neither written through nor deleted. Refusals carry `detail.code`.
   if(['/api/plugins/gtmworks/library-files','/api/plugins/gtmworks/library-folders'].includes(url.pathname)) {
    const named=url.searchParams.get('profile')||'default';
    if(!pluginLoaded(settings,named)) return send(response,404,{detail:'Plugin not found'});
    const folders=url.pathname.endsWith('/library-folders');
    const act=folders?'folder':request.method==='DELETE'?'delete':'upload';
    if(!(folders&&request.method==='POST')&&!(!folders&&['POST','DELETE'].includes(request.method))) return send(response,405,{detail:'Method Not Allowed'});
    const given=folders?{target:body?.target,folder:body?.folder??'',name:body?.name}:{target:url.searchParams.get('target'),folder:url.searchParams.get('folder')??'',name:url.searchParams.get('name')};
    const plain=part=>typeof part==='string'&&/^[^./\\:\u0000-\u001f\u007f][^/\\:\u0000-\u001f\u007f]{0,127}$/.test(part);
    const parts=given.folder===''?[]:String(given.folder).split('/');
    if(typeof given.target!=='string'||!/^(co|ag)-[0-9a-f]{32}$/.test(given.target)||parts.length>(folders?7:8)||!parts.every(plain)||!plain(given.name)) return send(response,422,{detail:{code:'invalid'}});
    settings.libraryWrites.push({act,target:given.target,folder:parts.join('/'),name:given.name});
    if(settings.sandboxDown) return send(response,503,{detail:{code:'unavailable'}});
    // An upload whose bytes did not match its Content-Length (library.py Cut).
    if(settings.libraryCut&&act==='upload') return send(response,400,{detail:{code:'cut'}});
    const root=`/opt/data/work/${given.target}`; const at=[root,...parts].join('/');
    // The folder is entered only when it is itself, every name above it a folder of its own.
    let inside=!parts.length||settings.files.has(root);
    for(let n=0;inside&&n<parts.length;n++) {
     const above=[root,...parts.slice(0,n)].join('/'); const entry=(entriesAt(above)||[]).find(one=>one.name===parts[n]);
     const here=`${above}/${parts[n]}`;
     inside=!!entry&&entry.isFolder===true&&!entry.broken&&(!entry.resolves||entry.resolves===here)&&!settings.resolved.has(here)&&!!entriesAt(here);
    }
    if(!inside) return send(response,404,{detail:{code:'missing'}});
    if(!parts.length&&!settings.files.has(root)) {
     if(act==='delete') return send(response,404,{detail:{code:'missing'}});
     settings.files.set(root,[]);
    }
    const held=entriesAt(at)||[]; const entry=held.find(one=>one.name===given.name); const path=parts.length?`${parts.join('/')}/${given.name}`:given.name;
    const full=`${at}/${given.name}`;
    if(act==='delete') {
     if(!entry||entry.broken||entry.resolves&&entry.resolves!==full) return send(response,404,{detail:{code:'missing'}});
     if(entry.isFolder&&(entriesAt(full)||[]).length) return send(response,409,{detail:{code:'notEmpty'}});
     settings.files.set(at,held.filter(one=>one!==entry));
     if(entry.isFolder) settings.files.delete(full); else settings.fileBytes.delete(full);
     return send(response,200,{ok:true,path,kind:entry.isFolder?'folder':'file'});
    }
    if(entry) return send(response,409,{detail:{code:'exists'}});
    if(act==='folder') { settings.files.set(at,[...held,{name:given.name,isFolder:true}]); settings.files.set(full,[]); return send(response,200,{ok:true,path}); }
    const size=Number(request.headers['content-length']);
    if(!Number.isSafeInteger(size)) return send(response,411,{detail:{code:'length'}});
    if(size>25*1024*1024) return send(response,413,{detail:{code:'tooLarge',limit:25*1024*1024}});
    if(bytes.length!==size) return send(response,400,{detail:{code:'cut'}});
    settings.files.set(at,[...held,{name:given.name,size,mtime:Math.floor(Date.now()/1000)}]);
    settings.fileBytes.set(full,{body:Buffer.from(bytes)});
    return send(response,200,{ok:true,path,size});
   }
   // #1259: a profile's hub Skills with whether each has an update and was changed where it is installed, and the update
   // of one of them, as the plugin's routes answer (gtmworks-plugin/hub.py).
   if(url.pathname==='/api/plugins/gtmworks/hub-skills'&&request.method==='GET') {
    const named=url.searchParams.get('profile')||'default';
    if(!pluginLoaded(settings,named)) return send(response,404,{detail:'Plugin not found'});
    const target=url.searchParams.get('target')??'';
    if(!/^(co|ag|cs)-[0-9a-f]{32}$/.test(target)) return send(response,422,{detail:'target must be a Company\'s or an Agent\'s profile, or a Company\'s shared space'});
    if(!settings.profiles.has(target)) return send(response,404,{detail:`Profile '${target}' does not exist.`});
    const check=url.searchParams.get('check')!=='false';
    return send(response,200,{skills:[...(settings.hubInstalled.get(target)||new Map())].map(([name,held])=>{
     const now=settings.hubCatalogue.get(held.identifier);
     return {name,identifier:held.identifier,source:held.source,trust_level:held.trust_level,edited:held.edited,
      status:!check?'unchecked':!now||settings.hubSearchDown&&held.source!=='official'?'unavailable':now.version>held.version?'update_available':'up_to_date'};
    })});
   }
   if(url.pathname==='/api/plugins/gtmworks/hub-updates'&&request.method==='POST') {
    const named=url.searchParams.get('profile')||'default';
    if(!pluginLoaded(settings,named)) return send(response,404,{detail:'Plugin not found'});
    const held=settings.hubInstalled.get(body?.target)?.get(body?.name);
    if(!held) return send(response,404,{detail:`Skill ${body?.name} is not a hub Skill of ${body?.target}`});
    return send(response,200,hubAction('update',body.name,()=>hubUpdate(body.target,body.name,body.force===true)));
   }
   // #1134: what the team tools carried out, as the plugin's own route answers (gtmworks-plugin/dashboard/plugin_api.py
   // /agent-acts): newest first, a session's own when it is named.
   if(url.pathname==='/api/plugins/gtmworks/agent-acts') {
    const named=url.searchParams.get('profile')||'default';
    if(!pluginLoaded(settings,named)) return send(response,404,{detail:'Plugin not found'});
    if(request.method!=='GET') return send(response,405,{detail:'Method Not Allowed'});
    const session=url.searchParams.get('session');
    const limit=Math.max(1,Math.min(Number(url.searchParams.get('limit'))||200,500));
    const after=url.searchParams.get('after');
    const all=[...settings.settingActs].map((act,index)=>({...act,seq:act.seq??index+1})).filter(act=>!session||act.session===session);
    // #1134: a reader behind the newest page asks with `after` and reads the acts in the order they were kept.
    if(after!==null) return send(response,200,{acts:all.filter(act=>act.seq>Number(after)).sort((one,other)=>one.seq-other.seq).slice(0,limit)});
    return send(response,200,{acts:all.sort((one,other)=>other.at-one.at||other.seq-one.seq).slice(0,limit)});
   }
   if(url.pathname==='/api/files'&&request.method==='GET') {
    const path=(url.searchParams.get('path')||'').replace(/\/+$/,'');
    if(!path.startsWith('/opt/data/')) return send(response,403,{detail:'Path outside managed files root'});
    if(settings.filesUnreadable.has(path)) return send(response,500,{detail:'Could not read directory'});
    const entries=entriesAt(path);
    if(!entries) return send(response,404,{detail:'Path not found'});
    return send(response,200,{path:settings.resolved.get(path)??path,parent:null,root:'/opt/data',locked_root:'/opt/data',can_change_path:false,entries:entries.map(entry=>{
     const folder=entry.isFolder===true;
     const at=entry.broken?`${path}/${entry.name}`:entry.resolves??`${path}/${entry.name}`;
     return {name:entry.name,path:at,is_directory:folder,size:folder||entry.broken?null:entry.size??0,mtime:folder||entry.broken?null:entry.mtime??1763500000,
      mime_type:folder||entry.broken?null:mimeOf(entry.name),...(entry.broken?{broken_link:true}:{})};
    })});
   }
   // One file by the Engine's path its folder lists it under, or null with the answer already sent.
   const fileAt=(path,engine)=>{
    const cut=engine.lastIndexOf('/');
    const entry=(entriesAt(engine.slice(0,cut))||[]).find(item=>item.name===engine.slice(cut+1));
    if(!entry||entry.broken) { send(response,404,{detail:'File not found'}); return null; }
    if(entry.isFolder===true) { send(response,400,{detail:'Path points to a directory'}); return null; }
    return {entry,file:settings.fileBytes.get(engine)||{body:`the bytes of ${entry.name}`,type:mimeOf(entry.name)}};
   };
   // The sandbox's /work is the Engine's /opt/data/work; a path the sandbox does not hold is null.
   const inSandbox=path=>path.startsWith('/work/')&&!path.split('/').includes('..')?`/opt/data${path}`:null;
   // The Engine's one read that names its ssh workspace (#398): `/api/fs/list?path=` lists a folder the sandbox holds;
   // the 503 above answers while the sandbox is stopped (hermes_cli/web_routers/files.py 1012 through _fs_backend).
   if(url.pathname==='/api/fs/list'&&request.method==='GET') return send(response,200,{entries:[]});
   const attachment=(name,type,body)=>{
    response.writeHead(200,{'Content-Type':type,'Content-Disposition':`attachment; filename*=UTF-8''${encodeURIComponent(name)}`,'Content-Length':body.length});
    return response.end(request.method==='HEAD'?undefined:body);
   };
   if(url.pathname==='/api/files/download'&&request.method==='GET') {
    const path=url.searchParams.get('path')||'';
    if(!path.startsWith('/opt/data/')) return send(response,403,{detail:'Path outside managed files root'});
    const found=fileAt(path,path); if(!found) return;
    // A `Range: bytes=0-<n>` is answered with that first part (206) and the whole size in Content-Range, as Starlette's
    // FileResponse does.
    const whole=Buffer.from(found.file.body); const range=/^bytes=0-(\d+)$/.exec(String(request.headers.range||''));
    if(!range) return attachment(found.entry.name,mimeOf(found.entry.name),whole);
    // An empty file has no first byte: the range cannot be satisfied (416), as Starlette answers it.
    if(!whole.length) { response.writeHead(416,{'Content-Range':'bytes */0'}); return response.end(); }
    const part=whole.subarray(0,Number(range[1])+1);
    response.writeHead(206,{'Content-Type':mimeOf(found.entry.name),'Content-Range':`bytes 0-${Math.max(part.length-1,0)}/${whole.length}`,'Content-Length':part.length});
    return response.end(part);
   }
   // A text file's first part (#195): `/api/fs/read-text` answers the bytes up to 512 KB decoded as UTF-8, the whole
   // size, the type, whether more follows and whether it reads as binary (hermes_cli/web_routers/files.py 1032-1079).
   if(url.pathname==='/api/fs/read-text'&&request.method==='GET') {
    const path=url.searchParams.get('path')||'';
    const engine=inSandbox(path); if(!engine) return send(response,404,{detail:'File not found'});
    const found=fileAt(path,engine); if(!found) return;
    const data=Buffer.from(found.file.body);
    return send(response,200,{binary:data.includes(0),byteSize:data.length,language:'text',mimeType:found.file.type??mimeOf(found.entry.name),path:settings.resolved.get(path)??path,
     text:data.subarray(0,512*1024).toString('utf8'),truncated:data.length>512*1024});
   }
   if(url.pathname==='/api/fs/download'&&['GET','HEAD'].includes(request.method)) {
    const path=url.searchParams.get('path')||'';
    const engine=inSandbox(path); if(!engine) return send(response,404,{detail:'File not found'});
    const found=fileAt(path,engine); if(!found) return;
    return attachment(found.entry.name,found.file.type??mimeOf(found.entry.name),Buffer.from(found.file.body));
   }
   // A session answers only under its own profile; a page holds at most 500 messages, from `offset`. `order=latest`
   // pages back from the newest, `offset` many skipped (#875). A compacted session returns its older words only when
   // asked for them (`include_compacted=true`, the probe's answer), else the read starts at the Engine's summary.
   // One recording as text (#160; hermes_cli/web_routers/audio.py 89-149): the body is a data URL and its MIME type,
   // the answer the transcript and the provider. Only its size and type are kept here, never the recording.
   if(url.pathname==='/api/audio/transcribe'&&request.method==='POST') {
    const profile=url.searchParams.get('profile')||'default';
    const dataUrl=typeof body?.data_url==='string'?body.data_url:'';
    settings.transcriptions.push({profile,mimeType:body?.mime_type,bytes:Math.max(0,dataUrl.length-(dataUrl.indexOf(',')+1))});
    if(settings.transcriptionStatus!==200) return send(response,settings.transcriptionStatus,{detail:settings.transcriptionDetail});
    return send(response,200,{ok:true,transcript:settings.transcriptionTranscript,provider:'local'});
   }
   // The list of a profile's sessions (#881; hermes_cli/web_routers/sessions.py get_sessions): newest activity first
   // with `order=recent`, `archived` exclude (the default), only or include, at most 100 a page from `offset`, with the
   // total. Each row is the session's id, its title, a preview of its first message (the first 63 characters, as the
   // Engine's _sql_preview_raw cuts it), its last activity and start in seconds, its message count and archived mark. A
   // profile the Engine does not know is 404.
   if(url.pathname==='/api/sessions'&&request.method==='GET') {
    if(settings.sessionListStatus) return send(response,settings.sessionListStatus,{detail:'Session store is busy (disk I/O or lock). Retry; the list was not cleared.'});
    const profile=url.searchParams.get('profile')||'default';
    if(profile!=='default'&&!settings.profiles.has(profile)&&![...settings.sessions.values()].some(session=>session.profile===profile)&&!settings.runs.some(run=>run.profile===profile&&!settings.unknownProfiles.includes(profile))) return send(response,404,{detail:`Profile '${profile}' not found`});
    const limit=Number(url.searchParams.get('limit')??20); const offset=Number(url.searchParams.get('offset')??0); const archived=url.searchParams.get('archived')??'exclude';
    if(!Number.isInteger(limit)||limit<0||limit>100) return send(response,422,{detail:'limit'});
    if(!['exclude','only','include'].includes(archived)) return send(response,400,{detail:'archived must be one of: exclude, only, include'});
    // A Run on a session makes it, as the Engine stores a Run's turns in its session: one this fake holds no messages
    // for is listed from its Runs, the first one's input as its first words and their starts as its activity.
    const held=new Map([...settings.sessions].filter(([,session])=>session.profile===profile));
    for(const run of settings.runs) if(run.session&&(run.profile||'default')===profile&&!held.has(run.session)) held.set(run.session,{profile,messages:[]});
    for(const [id,session] of held) if(!session.messages.length) {
     const ran=settings.runs.filter(run=>run.session===id);
     held.set(id,{...session,messages:ran.map(run=>({role:'user',content:inputText(run.input),timestamp:Number(run.created)||0}))});
    }
    const rows=[...held].map(([id,session])=>{
     const times=session.messages.map(message=>Number(message.timestamp)).filter(Number.isFinite);
     const started=session.started_at??times[0]??0;
     const first=session.messages.find(message=>message.role==='user'&&message.display_kind!=='hidden');
     const words=typeof first?.content==='string'?first.content.replace(/\s+/g,' ').trim():'';
     return {id,title:settings.sessionTitles.get(`${profile}:${id}`)??null,preview:words.length>63?`${words.slice(0,63)}...`:words,started_at:started,
      last_active:Math.max(started,...times),message_count:session.messages.length,archived:settings.archivedSessions.has(`${profile}:${id}`),pinned:false,
      // The pinned release's list rows carry every column of the session (hermes_state_portability.py _compact_session_cols),
      // its token counts among them (#1495).
      input_tokens:session.input_tokens??0,output_tokens:session.output_tokens??0};
    }).filter(row=>(archived==='include'||(archived==='only')===row.archived)&&!settings.listSkips.has(row.id));
    if(url.searchParams.get('order')==='recent') rows.sort((a,b)=>b.last_active-a.last_active||b.started_at-a.started_at||(a.id<b.id?1:-1));
    else rows.sort((a,b)=>b.started_at-a.started_at||(a.id<b.id?1:-1));
    return send(response,200,{sessions:rows.slice(offset,offset+limit),total:rows.length,limit,offset,storage:{}});
   }
   // A session as the Engine exports it (#1261; hermes_cli/web_routers/sessions.py export_session_endpoint): its fields
   // and every message, as one JSON document; a session the profile does not keep is 404.
   const sessionExport=url.pathname.match(/^\/api\/sessions\/([^/]+)\/export$/);
   if(sessionExport&&request.method==='GET') {
    if(settings.sessionExportStatus) return send(response,settings.sessionExportStatus,{detail:'Service unavailable'});
    const id=decodeURIComponent(sessionExport[1]); const found=settings.sessions.get(id); const owner=url.searchParams.get('profile')||'default';
    if(!found||found.profile!==owner) return send(response,404,{detail:'Session not found'});
    return send(response,200,{id,title:settings.sessionTitles.get(`${owner}:${id}`)??null,profile_name:owner,model:found.model??null,started_at:found.started_at??null,messages:found.messages});
   }
   const sessionMessages=url.pathname.match(/^\/api\/sessions\/([^/]+)\/messages$/);
   if(sessionMessages&&request.method==='GET') {
    const id=decodeURIComponent(sessionMessages[1]); const found=settings.sessions.get(id);
    if(!found||found.profile!==(url.searchParams.get('profile')||'default')) return send(response,404,{detail:'Session not found'});
    const limit=Math.min(Number(url.searchParams.get('limit')??500),500); const offset=Number(url.searchParams.get('offset')??0);
    if(settings.messagesFail(offset,limit)) return send(response,500,{detail:'Internal Server Error'});
    let messages=found.messages;
    if(url.searchParams.get('include_compacted')!=='true') {
     const summary=messages.findIndex(message=>message.role==='user'&&String(message.content).startsWith('[CONTEXT COMPACTION'));
     messages=summary>=0?messages.slice(summary):messages.filter(message=>!message.compacted);
    }
    const latest=url.searchParams.get('order')==='latest';
    const end=latest?Math.max(0,messages.length-offset):0;
    let page=latest?messages.slice(Math.max(0,end-limit),end):messages.slice(offset,offset+limit);
    // `inline_images=false` writes a message's parts as one text, each image an `[image]` line (#880,
    // tui_gateway/session_history.py _coerce_message_text with image_urls=False); the default inlines them.
    if(url.searchParams.get('inline_images')==='false') page=page.map(message=>Array.isArray(message.content)?{...message,content:message.content.map(part=>part?.type==='text'?part.text:['image_url','input_image','image'].includes(part?.type)?'\n[image]':`\n[${part?.type}]`).join('')}:message);
    // Each bridge call's labels, by its id (#1329; hermes_cli/web_routers/sessions.py _with_tool_call_labels): only
    // tool_call, tool_search and tool_describe are labelled in a read.
    // A row a test stored with its labels keeps them.
    page=page.map(message=>{
     if(message.tool_call_labels) return message;
     const labels=Object.fromEntries((Array.isArray(message.tool_calls)?message.tool_calls:[]).flatMap(call=>{
      const name=call?.function?.name; if(!['tool_call','tool_search','tool_describe'].includes(name)||!call.id) return [];
      let args={}; try { args=JSON.parse(call.function.arguments||'{}'); } catch { args={}; }
      const given=labelsOf(settings.chat?.tools??new Map(),name,args&&typeof args==='object'?args:{});
      return given.length?[[call.id,given]]:[];
     }));
     return Object.keys(labels).length?{...message,tool_call_labels:labels}:message;
    });
    return send(response,200,{session_id:id,profile:found.profile,messages:page,pagination:{limit,offset,order:latest?'latest':'oldest',returned:page.length}});
   }
   // A profile's usage over the last `days` (#347): the sums of its sessions started since then, null with none, as
   // the pinned release's SQL sums are. #32: by_model groups the sessions that named a model, tokens descending, with
   // the price the pinned release answers beside them so a reader can prove it drops it; the release also merges
   // auxiliary usage in, which this fake does not keep.
   if(url.pathname==='/api/analytics/usage'&&request.method==='GET') {
    const since=Date.now()/1000-Number(url.searchParams.get('days')??30)*86400; const profile=url.searchParams.get('profile')||'default';
    const counted=[...settings.sessions.values()].filter(found=>found.profile===profile&&(found.started_at??Date.now()/1000)>since);
    const sum=(/** @type {'input_tokens'|'output_tokens'} */ key)=>counted.length?counted.reduce((total,found)=>total+Number(found[key]??0),0):null;
    const byModel=[...counted.reduce((grouped,found)=>{
     if(typeof found.model!=='string'||!found.model) return grouped;
     const row=grouped.get(found.model)||{model:found.model,input_tokens:0,output_tokens:0,estimated_cost:0,sessions:0,api_calls:0};
     row.input_tokens+=Number(found.input_tokens??0); row.output_tokens+=Number(found.output_tokens??0); row.sessions+=1; row.api_calls+=1;
     return grouped.set(found.model,row);
    },new Map()).values()].map(row=>({...row,estimated_cost:Math.round((row.input_tokens+row.output_tokens)/1000*0.62*100)/100}))
     .sort((a,b)=>(b.input_tokens+b.output_tokens)-(a.input_tokens+a.output_tokens));
    return send(response,200,{daily:[],by_model:byModel,by_task:[],totals:{total_input:sum('input_tokens'),total_output:sum('output_tokens'),total_sessions:counted.length},period_days:Number(url.searchParams.get('days')??30),skills:[],tools:[]});
   }
   const sessionDetail=url.pathname.match(/^\/api\/sessions\/([^/]+)$/);
   if(sessionDetail&&request.method==='GET') {
    const id=decodeURIComponent(sessionDetail[1]); const asked=url.searchParams.get('profile')||'default';
    // A Run on a session makes it (#881), as on the list.
    const ran=settings.runs.find(run=>run.session===id&&(run.profile||'default')===asked);
    const found=settings.sessions.get(id)??(ran&&{profile:asked,messages:[]});
    if(!found||found.profile!==asked) return send(response,404,{detail:'Session not found'});
    // A session the Engine's socket made reads `source: tui` with its model (#1462, line 7.1).
    return send(response,200,{id,profile:found.profile,started_at:found.started_at??Date.now()/1000,message_count:found.messages.length,input_tokens:found.input_tokens??0,output_tokens:found.output_tokens??0,...(found.source?{source:found.source}:{}),...(found.model!==undefined?{model:found.model}:{})});
   }
   // A profile list that answers with this status instead (an Engine busy or going away).
   if(url.pathname==='/api/profiles'&&request.method==='GET'&&settings.profilesListStatus) return send(response,settings.profilesListStatus,{detail:'Service unavailable'});
   if(url.pathname==='/api/profiles'&&request.method==='GET') return send(response,200,{profiles:[{name:'default',path:'/opt/data',is_default:true,model:'default-model',provider:'auto',display_name:null,description:'',description_auto:true,bot_title:null},...[...settings.profiles].map(([name,profile])=>({name,path:`/opt/data/profiles/${name}`,is_default:false,model:profile.model,provider:profile.provider,display_name:profile.display_name??null,description:profile.description??'',description_auto:profile.description_auto!==false,bot_title:profile.bot_title??null}))]});
   if(url.pathname==='/api/profiles'&&request.method==='POST') {
    if(body?.name==='default'||settings.profiles.has(body?.name)) return send(response,400,{detail:`A profile named '${body.name}' already exists. Choose another name.`});
    settings.profiles.set(body.name,{soul:body.soul||'',provider:settings.seedModel?.provider||'auto',model:settings.seedModel?.model||'',key:null,config:{},credentials:{},display_name:null,description:typeof body.description==='string'?body.description:'',description_auto:true,bot_title:null});
    return send(response,200,{ok:true,name:body.name,path:`/opt/data/profiles/${body.name}`,model_set:false,model_error:'No provider given',soul_set:Boolean(body.soul)});
   }
   // As delete_profile_endpoint answers (hermes_cli/web_routers/profiles.py 984-1002).
   const removing=url.pathname.match(/^\/api\/profiles\/([^/]+)$/);
   if(removing&&request.method==='DELETE') {
    const name=decodeURIComponent(removing[1]);
    if(name==='default'||!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(name)) return send(response,400,{detail:name==='default'?'Cannot delete the default profile (~/.hermes).':`Invalid profile name '${name}'`});
    if(!settings.profiles.has(name)) return send(response,404,{detail:`Profile '${name}' does not exist.`});
    settings.profiles.delete(name); settings.unknownProfiles.push(name);
    // The profile's sessions go with its home (#881): its state.db is in it.
    for(const [id,session] of settings.sessions) if(session.profile===name) settings.sessions.delete(id);
    const path=`/opt/data/profiles/${name}`;
    return send(response,200,settings.settlementPending?{ok:true,path,identity_settled:false,settlement_pending:true,retry_command:`hermes profile delete ${name}`}:{ok:true,path});
   }
   const profilePath=url.pathname.match(/^\/api\/profiles\/([^/]+)\/(soul|model|description)$/);
   const profile=profilePath&&settings.profiles.get(decodeURIComponent(profilePath[1]));
   if(profilePath&&!profile) return send(response,404,{detail:'Profile not found'});
   if(profilePath?.[2]==='soul'&&request.method==='GET') return send(response,200,{content:profile.soul,exists:true});
   if(profilePath?.[2]==='soul'&&request.method==='PUT') { if(typeof body?.content!=='string') return send(response,422,{detail:'content'}); profile.soul=body.content; return send(response,200,{ok:true}); }
   // A person wrote the description (hermes_cli/web_routers/profiles.py 1042-1053): trimmed, stored, never auto again.
   if(profilePath?.[2]==='description'&&request.method==='PUT') {
    if(typeof body?.description!=='string') return send(response,422,{detail:'description'});
    profile.description=body.description.trim();
    profile.description_auto=false;
    return send(response,200,{ok:true,description:profile.description,description_auto:false});
   }
   if(profilePath?.[2]==='model'&&request.method==='PUT') {
    const answer=()=>{
     if(settings.failStep==='model') return send(response,500,{detail:'Internal Server Error'});
     // _write_profile_model checks a pick against the profile's own keys (profiles.py 124-150); modelNeedsKey turns it on.
     const keyed=settings.envRows.find(row=>row.primary&&row.provider===body?.provider);
     if(settings.modelNeedsKey&&keyed&&!profile.env?.[keyed.env]) return send(response,400,{detail:`No credentials for ${body.provider} in this profile`});
     Object.assign(profile,{provider:body.provider,model:body.model});
     return send(response,200,{ok:true,provider:body.provider,model:body.model});
    };
    // A slow Engine (#661): the model write answers only after modelWriteDelay ms.
    if(settings.modelWriteDelay>0) { setTimeout(answer,settings.modelWriteDelay); return; }
    return answer();
   }
   // The real value of one env var (hermes_cli/web_routers/config_env.py reveal_env_var): 404 when the profile's .env
   // holds none.
   if(url.pathname==='/api/env/reveal'&&request.method==='POST') {
    const named=body?.profile||url.searchParams.get('profile')||'default';
    const env=named==='default'?settings.defaultEnv:settings.profiles.get(named)?.env||{};
    const value=env?.[body?.key];
    settings.reveals.push({profile:named,key:body?.key});
    if(settings.revealFail.has(body?.key)) return send(response,500,{detail:'Internal Server Error'});
    return value===undefined?send(response,404,{detail:`${body?.key} not found in .env`}):send(response,200,{key:body.key,value});
   }
   if(url.pathname==='/api/env') {
    const named=url.searchParams.get('profile')||'default';
    const target=settings.profiles.get(named);
    const envOf=()=>named==='default'?settings.defaultEnv:(target.env||={});
    if(request.method==='GET') {
     if(settings.envReadFail.has(named)) return send(response,500,{detail:'Internal Server Error'});
     if(named!=='default'&&!target) return send(response,404,{detail:`Profile '${named}' does not exist.`});
     const env=envOf();
     // The Engine's own preview of a set value, which gtmworks must never pass on.
     const preview=value=>value?`${value.slice(0,4)}...${value.slice(-4)}`:null;
     const rows=Object.fromEntries(settings.envRows.map(row=>[row.env,{is_set:Boolean(env[row.env]),redacted_value:preview(env[row.env]),description:row.description??'',url:row.url??null,category:row.category,is_password:row.password,tools:row.tools??[],advanced:row.advanced??false,channel_managed:row.channel??false,provider:row.provider,provider_label:row.label,provider_profiles:[],provider_primary:row.primary,custom:false}]));
     for(const [name,value] of Object.entries(env)) if(!rows[name]) rows[name]={is_set:true,redacted_value:preview(value),description:'',url:null,category:'custom',is_password:true,tools:[],advanced:false,channel_managed:false,provider:'',provider_label:'',provider_profiles:[],provider_primary:false,custom:true};
     return send(response,200,rows);
    }
    if(settings.envDropped.has(named)) { request.socket.destroy(); return; }
    if(request.method==='PUT') {
     if(settings.envHang.has(named)) return;
     if(settings.failStep==='env'||settings.envFail.has(named)||[...settings.envWriteFail].some(suffix=>String(body?.key).endsWith(suffix))||(named!=='default'&&!target)) return send(response,500,{detail:'Internal Server Error'});
     if(typeof body?.value==='string'&&(body.value.includes('...')||body.value.includes('***'))) return send(response,400,{detail:'Refusing to save a redacted credential preview'});
     if(body?.key==='API_SERVER_KEY'&&target) target.key=body.value;
     else envOf()[body?.key]=body?.value;
     return send(response,200,{ok:true,key:body?.key,config_updates:[]});
    }
    if(request.method==='DELETE') {
     if(settings.envFail.has(named)||[...settings.envDeleteFail].some(suffix=>String(body?.key).endsWith(suffix))) return send(response,500,{detail:'Internal Server Error'});
     if(!target) return send(response,404,{detail:`Profile '${named}' does not exist.`});
     const env=envOf();
     if(!env[body?.key]) return send(response,404,{detail:`${body?.key} not found in .env`});
     delete env[body.key];
     return send(response,200,{ok:true,key:body.key,removed:true,pool_pruned:0,providers:[],config_scrubbed:[],found:true});
    }
   }
   const scoped=url.searchParams.get('profile')||'default';
   const home=profileOf(scoped);
   // Audio (#162): the list of voices only ElevenLabs offers, unlocked by the profile's own key, and one spoken sample
   // with the profile's saved tts.* settings (hermes_cli/web_routers/audio.py 223-352). The sound is base64 inside the
   // JSON answer, so it can pass the driver's 4 MB cap (speakLarge); a provider that cannot speak answers 400 with its own
   // words, as the shipped image does with no speech package installed.
   if(url.pathname==='/api/audio/elevenlabs/voices'&&request.method==='GET') {
    if(!home) return send(response,404,{detail:`Profile '${scoped}' does not exist.`});
    const env=(scoped==='default'?settings.defaultEnv:settings.profiles.get(scoped)?.env)||{};
    if(!env.ELEVENLABS_API_KEY) return send(response,200,{available:false,voices:[]});
    return send(response,200,settings.elevenLabsVoices);
   }
   if(url.pathname==='/api/audio/speak'&&request.method==='POST') {
    if(!home) return send(response,404,{detail:`Profile '${scoped}' does not exist.`});
    if(typeof body?.text!=='string'||!body.text.trim()) return send(response,400,{detail:'Text is required'});
    if(settings.speakRefusal) return send(response,400,{detail:settings.speakRefusal});
    if(settings.speakLarge) return send(response,200,{ok:true,data_url:`data:audio/mpeg;base64,${'A'.repeat(4*1024*1024+16)}`,mime_type:'audio/mpeg',provider:'edge'});
    return send(response,200,{ok:true,data_url:settings.speakDataUrl,mime_type:'audio/mpeg',provider:(home.config?.tts?.provider)||'edge'});
   }
   // The Engine's image backend picker (#1131): the rows a profile can use now, the one it uses, and the pick that writes
   // the row's own id into its config. `status` is the Engine's readiness, so a row without its key or sign-in is listed
   // but never offered by gtmworks.
   if(url.pathname==='/api/tools/toolsets/image_gen/config'||url.pathname==='/api/tools/toolsets/image_gen/provider') {
    if(!home) return send(response,404,{detail:`Profile '${scoped}' does not exist.`});
    const env=(scoped==='default'?settings.defaultEnv:home.env)||{};
    const rows=settings.imageBackends.map(row=>{
     const ready=row.signIn?Boolean(home.credentials?.[row.signIn]||settings.defaultCredentials[row.signIn]):Boolean(env[row.env??'']);
     return {name:row.name,badge:'',tag:'',env_vars:row.env?[{key:row.env,prompt:row.env,url:null,default:null,is_set:Boolean(env[row.env])}]:[],
      post_setup:row.post_setup??null,requires_nous_auth:false,managed_nous_feature:null,is_active:imageProviderOfRow(home,row),
      status:ready?'ready':row.signIn?'needs_auth':'needs_keys'};
    });
    if(url.pathname.endsWith('/config')&&request.method==='GET')
     return send(response,200,{name:'image_gen',has_category:true,providers:rows,active_provider:rows.find(row=>row.is_active)?.name??null});
    if(url.pathname.endsWith('/provider')&&request.method==='PUT') {
     const row=settings.imageBackends.find(found=>found.name===body?.provider);
     if(!row) return send(response,400,{detail:`Unknown provider ${JSON.stringify(body?.provider)} for toolset 'image_gen'`});
     if(!settings.staleConfig) {
      home.config={...home.config,image_gen:{...(home.config.image_gen||{}),provider:row.id}};
      if(scoped==='default') settings.defaultConfig=home.config;
     }
     return send(response,200,{ok:true,name:'image_gen',provider:row.name});
    }
    return send(response,405,{detail:'Method Not Allowed'});
   }
   // The Engine's defaults take no profile and its schema is built from them (web_routers/config_env.py 95-110).
   if(url.pathname==='/api/config/defaults'&&request.method==='GET') return send(response,200,settings.configDefaults);
   if(url.pathname==='/api/config/schema'&&request.method==='GET') {
    if(!home) return send(response,404,{detail:`Profile '${scoped}' does not exist.`});
    return send(response,200,settings.configSchema);
   }
   if(url.pathname==='/api/config'&&['GET','PUT'].includes(request.method)) {
    if(!home) return send(response,404,{detail:`Profile '${scoped}' does not exist.`});
    if(request.method==='GET') {
     // The n-th read of a profile's config answers 200 with a body that is no JSON, once (#1037).
     if(settings.configGarbleAt.has(scoped)) { const left=settings.configGarbleAt.get(scoped)-1; if(left>0) settings.configGarbleAt.set(scoped,left); else { settings.configGarbleAt.delete(scoped); response.writeHead(200,{'content-type':'application/json'}); return response.end('{not json'); } }
     // As get_config answers: saved values over the Engine's defaults, the managed configuration over both, per leaf
     // (hermes_cli/config.py load_config, docs/engine-probes/settings-schema.md W3), or the saved values alone with
     // include_defaults=false; a dict-form model is flattened and its context length surfaced (web_server_config.py 587-599).
     const merged=url.searchParams.get('include_defaults')==='false'?structuredClone(home.config):merge(merge(settings.configDefaults,home.config),settings.managedConfig);
     const model=merged?.model;
     if(model&&typeof model==='object') merged.model=model.default??model.name??'';
     merged.model_context_length=model&&typeof model==='object'&&Number.isInteger(model.context_length)?model.context_length:0;
     return send(response,200,merged);
    }
    if(settings.failStep==='config'||settings.configWriteFail.has(scoped)||!body?.config||typeof body.config!=='object') return send(response,500,{detail:'Internal server error'});
    // A stale Hermes answers the write and keeps the old config.
    if(!settings.staleConfig) {
     home.config=merge(home.config,body.config);
     // #1056: the managed configuration pins `plugins.enabled` and `plugins.disabled`, so the Engine drops them from every
     // save (_strip_managed_keys_for_save) and the profile's own line is gone after the next write.
     if(settings.bundledPlugin&&home.config?.plugins&&typeof home.config.plugins==='object') {
      const kept={...home.config.plugins}; delete kept.enabled; delete kept.disabled;
      if(Object.keys(kept).length) home.config.plugins=kept; else delete home.config.plugins;
     }
    }
    if(scoped==='default') settings.defaultConfig=home.config;
    return send(response,200,{ok:true});
   }
   // Learning (hermes_cli/web_routers/status.py 746-800, agent/learning_graph.py): the graph lists a profile's skills and
 // its memory entries side by side, and one node's text is read on its own. A skill's name resolves to its SKILL.md
 // here too, so what keeps a skill out of memory is the contract's own guard, not this fake.
 if(url.pathname==='/api/learning/graph'&&request.method==='GET') {
  const named=url.searchParams.get('profile')||'default';
  if(!profileOf(named)) return send(response,404,{detail:`Profile '${named}' does not exist.`});
  // A skill node says `createdBy:"agent"` only for what the profile learned on its own (#180: settings.learnedSkills).
  const learned=settings.learnedSkills.get(named)||new Set();
  const cards=memoryCards(named); const skillNames=[...new Set([...(settings.skills.get(named)||new Map()).keys(),...learned])];
  return send(response,200,{
   nodes:[...skillNames.map(name=>({id:name,label:name,kind:'skill',timestamp:null,category:null,useCount:3,state:'active',createdBy:learned.has(name)?'agent':'user',pinned:false})),
    ...cards.map(card=>({id:card.id,label:memoryTitle(card.text),kind:'memory',memorySource:card.source,timestamp:null,category:'memory',useCount:0,state:'active',createdBy:'memory',pinned:false}))],
   edges:[],clusters:[],
   memory:cards.map(card=>({source:card.source,title:memoryTitle(card.text),body:card.text,fingerprint:card.id.split(':')[3]})),
   stats:{memory_nodes:cards.length,memory_skill_edges:0,learned_skills:skillNames.length}});
 }
 if(url.pathname==='/api/learning/node'&&request.method==='GET') {
  const named=url.searchParams.get('profile')||'default';
  if(!profileOf(named)) return send(response,404,{detail:`Profile '${named}' does not exist.`});
  const id=url.searchParams.get('id')||'';
  const card=memoryCards(named).find(found=>found.id===id);
  if(card) return send(response,200,{ok:true,kind:'memory',id,label:memoryTitle(card.text),content:card.text});
  const skill=settings.skills.get(named)?.get(id);
  return skill?send(response,200,{ok:true,kind:'skill',id,label:id,content:skill}):send(response,404,{detail:'not found'});
 }
 // A note rewritten or removed by its id (status.py 780-795, agent/learning_mutations.py edit_node/delete_node): an id
 // whose entry changed under the reader is stale, an empty note is refused, and a note over its file's limit too.
 if(url.pathname==='/api/learning/node'&&['PUT','DELETE'].includes(request.method)) {
  const named=url.searchParams.get('profile')||'default';
  if(!profileOf(named)) return send(response,404,{detail:`Profile '${named}' does not exist.`});
  const id=body?.id;
  if(typeof id!=='string'||!/^memory:(memory|profile):\d{1,9}(:[0-9a-f]{12})?$/.test(id)) return send(response,400,{detail:`bad memory node id: ${id}`});
  const source=id.split(':')[1]; const files=settings.memory.get(named)||{memory:[],profile:[]};
  const card=memoryCards(named).find(found=>found.id===id);
  const at=card?files[source].indexOf(card.text):-1;
  if(!card||at<0) return send(response,400,{detail:'memory node id is stale — refresh the graph'});
  const name=source==='memory'?'MEMORY.md':'USER.md';
  if(request.method==='DELETE') {
   files[source].splice(at,1); settings.memory.set(named,files);
   return send(response,200,{ok:true,message:`deleted memory from ${name}`});
  }
  if(typeof body?.content!=='string'||!body.content.trim()) return send(response,400,{detail:'empty memory — use delete to remove it'});
  const replacement=body.content.trim();
  const next=[...files[source].slice(0,at),replacement,...files[source].slice(at+1)];
  const limit=source==='memory'?2200:1375;
  if(next.join('\n§\n').length>limit) return send(response,400,{detail:'Replacement would put memory at '+(next.join('\n§\n').length)+'/'+limit+' chars. Shorten the new content.'});
  files[source]=next; settings.memory.set(named,files);
  return send(response,200,{ok:true,message:`updated memory in ${name}`});
 }

 // A reset deletes that profile's MEMORY.md and USER.md only, and is refused without a profile while the backend serves
 // several (ops.py 535-553, _common.py destructive_profile).
 if(url.pathname==='/api/memory/reset'&&request.method==='POST') {
  const named=url.searchParams.get('profile');
  if(!named) return send(response,400,{detail:'POST /api/memory/reset requires an explicit profile: this backend serves several profiles'});
  if(!profileOf(named)) return send(response,404,{detail:`Profile '${named}' does not exist.`});
  const target=body?.target??'all';
  if(!['all','memory','user'].includes(target)) return send(response,400,{detail:'target must be all, memory, or user'});
  const files=settings.memory.get(named)||{memory:[],profile:[]}; const deleted=[];
  if(['all','memory'].includes(target)&&files.memory.length) { files.memory=[]; deleted.push('MEMORY.md'); }
  if(['all','user'].includes(target)&&files.profile.length) { files.profile=[]; deleted.push('USER.md'); }
  settings.memory.set(named,files);
  return send(response,200,{ok:true,deleted});
 }
 // The skills hub (#1259; hermes_cli/web_routers/skills.py hub_router, docs/engine-probes/skills-hub.md): search across
 // the sources, the official catalogue, a Skill's preview and scan before any install, and an install, an uninstall or
 // an update of every hub Skill of the profile, each started as a background action read from /api/actions.
   const hubPath=url.pathname.match(/^\/api\/skills\/hub\/(search|official|preview|scan|install|uninstall|update|sources)$/);
   if(hubPath) {
    if(!home) return send(response,404,{detail:`Profile '${scoped}' does not exist.`});
    const meta=(/** @type {string} */ identifier,/** @type {any} */ one)=>({name:one.name,description:one.description,source:one.source,identifier,trust_level:one.trust_level,repo:null,tags:one.tags||[]});
    const installedHere=()=>Object.fromEntries([...(settings.hubInstalled.get(scoped)||new Map())].map(([name,held])=>[held.identifier,{name,trust_level:held.trust_level,scan_verdict:'safe'}]));
    if(hubPath[1]==='search') {
     const asked=(url.searchParams.get('q')||'').trim().toLowerCase();
     const results=settings.hubSearchDown||!asked?[]:[...settings.hubCatalogue].filter(([,one])=>[one.name,one.description,...(one.tags||[])].join(' ').toLowerCase().includes(asked)).map(([identifier,one])=>meta(identifier,one));
     return send(response,200,{results,source_counts:{},timed_out:[],installed:installedHere()});
    }
    if(hubPath[1]==='official') return send(response,200,{skills:[...settings.hubCatalogue].filter(([,one])=>one.source==='official').map(([identifier,one])=>({...meta(identifier,one),category:'general',installed:identifier in installedHere()}))});
    if(hubPath[1]==='sources') return send(response,200,{sources:[{id:'official',label:'Official (Nous)',searchable:true}],index_available:false,featured:[],installed:installedHere()});
    if(hubPath[1]==='preview'||hubPath[1]==='scan') {
     const identifier=url.searchParams.get('identifier')||'';
     const one=settings.hubCatalogue.get(identifier);
     if(!one) return send(response,404,{detail:`Skill not found: ${identifier}`});
     if(hubPath[1]==='preview') return send(response,200,{...meta(identifier,one),skill_md:one.text,files:['SKILL.md',...(one.files||[])].sort()});
     return send(response,200,{name:one.name,identifier,source:one.source,trust_level:one.trust_level,verdict:one.verdict,summary:'',policy:one.policy,policy_reason:'',findings:one.findings||[],severity_counts:{},tier1:null});
    }
    if(request.method!=='POST') return send(response,405,{detail:'Method Not Allowed'});
    if(hubPath[1]==='install') {
     const identifier=String(body?.identifier||'');
     return send(response,200,hubAction('install',identifier,()=>{
      const one=settings.hubCatalogue.get(identifier);
      if(!one||one.policy==='block') return 1;
      const installed=settings.hubInstalled.get(scoped)||new Map(); settings.hubInstalled.set(scoped,installed);
      if(installed.has(one.name)) return 0;
      installed.set(one.name,{identifier,source:one.source,trust_level:one.trust_level,version:one.version,edited:false});
      if(!settings.skills.has(scoped)) settings.skills.set(scoped,new Map());
      settings.skills.get(scoped)?.set(one.name,one.text); settings.skillProvenance.set(`${scoped}:${one.name}`,'hub');
      return 0;
     }));
    }
    if(hubPath[1]==='uninstall') {
     const name=String(body?.name||'');
     return send(response,200,hubAction('uninstall',name,()=>{
      const installed=settings.hubInstalled.get(scoped);
      if(!installed?.has(name)) return 1;
      installed.delete(name); settings.skills.get(scoped)?.delete(name); settings.skillProvenance.delete(`${scoped}:${name}`);
      return 0;
     }));
    }
    // The Engine's own update takes every hub Skill of the profile that has one, under one name for every profile.
    for(const name of [...(settings.hubInstalled.get(scoped)||new Map()).keys()]) hubUpdate(scoped,name,false);
    const all={pid:++hubPid,exit_code:0,lines:['']}; settings.hubActions.set('skills-update',all);
    return send(response,200,{ok:true,pid:all.pid,name:'skills-update'});
   }
   const actionPath=url.pathname.match(/^\/api\/actions\/([^/]+)\/status$/);
   if(actionPath&&request.method==='GET') {
    const action=settings.hubActions.get(decodeURIComponent(actionPath[1]));
    if(!action) return send(response,404,{detail:`Unknown action: ${actionPath[1]}`});
    return send(response,200,{name:actionPath[1],running:false,exit_code:action.exit_code,pid:action.pid,lines:action.lines});
   }
 // Skills (hermes_cli/web_routers/skills.py): a profile sees its own and those of each folder its
   // skills.external_dirs names (a profile's folder is its home's `skills`), and keeps its own locks.
   const skillsPath=url.pathname.match(/^\/api\/skills(?:\/(content|lock|toggle))?$/);
   if(skillsPath) {
    if(!home) return send(response,404,{detail:`Profile '${scoped}' does not exist.`});
    const owners=skillFolders(scoped);
    const listed=[
     {name:'hermes-agent',owner:scoped,provenance:'bundled',description:'',category:null},
     ...owners.flatMap((owner,at)=>[...(settings.skills.get(owner)||new Map())].filter(([name])=>name!=='hermes-agent').map(([name,content])=>({
      name,owner,content,provenance:at?'external':settings.skillProvenance.get(`${scoped}:${name}`)||'agent',...skillHeader(content)})))];
    const name=skillsPath[1]==='content'&&request.method==='GET'?url.searchParams.get('name'):body?.name;
    const found=listed.find(skill=>skill.name===name);
    const missing=()=>send(response,404,{detail:`Skill '${name}' not found.`});
    if(!skillsPath[1]&&request.method==='GET') return send(response,200,listed.map(skill=>({name:skill.name,description:skill.description,category:skill.category,locked:settings.skillLocks.has(`${scoped}:${skill.name}`),enabled:skill.name==='hermes-agent'||!settings.skillsOff.has(`${scoped}:${skill.name}`),usage:0,provenance:skill.provenance})));
    // A switch is the profile's own (skills.disabled), on any name, listed or not. The essential skill answers ok but
    // stays on, as the Engine drops it from the disabled list (#180).
    if(skillsPath[1]==='toggle'&&request.method==='PUT') { if(name!=='hermes-agent') settings.skillsOff[body.enabled?'delete':'add'](`${scoped}:${name}`); return send(response,200,{ok:true,name,enabled:body.enabled}); }
    if(request.method!=='GET'&&(!skillsPath[1]||skillsPath[1]==='content')&&settings.skillTextRefusals.has(name)) {
     const refused=settings.skillTextRefusals.get(name);
     return send(response,400,typeof refused==='string'?{detail:refused}:refused);
    }
    if(!skillsPath[1]&&request.method==='POST') {
     if(found) return send(response,400,{detail:`A skill named '${name}' already exists.`});
     if(!settings.skills.has(scoped)) settings.skills.set(scoped,new Map());
     settings.skills.get(scoped).set(name,body.content);
     return send(response,200,{success:true,message:`Skill '${name}' created.`});
    }
    if(!found) return missing();
    if(skillsPath[1]==='content'&&request.method==='GET') return send(response,200,{name,content:settings.skills.get(found.owner).get(name),path:`/opt/data/profiles/${found.owner}/skills/${name}/SKILL.md`});
    if(skillsPath[1]==='content'&&request.method==='PUT') { if(settings.skillWriteFail.has(name)) return send(response,500,{detail:'No space left on device'}); settings.skills.get(found.owner).set(name,body.content); if(settings.skillWriteLost.has(name)) return send(response,502,{detail:'Bad gateway'}); return send(response,200,{success:true,message:`Skill '${name}' updated.`}); }
    // The lock's sidecar can be unwritable (#1027): the write is refused and the flag stays as it was.
    if(skillsPath[1]==='lock'&&request.method==='PUT') { if(settings.skillLockFail) return send(response,500,{detail:'Could not lock it: skills/.usage.json is not writable.'}); settings.skillLocks[body.locked?'add':'delete'](`${scoped}:${name}`); return send(response,200,{ok:true,name,locked:body.locked}); }
   }
   // The model providers a profile is signed in to (hermes_cli/web_routers/models.py, get_model_options): a profile with
   // no credential of its own uses the root profile's, and its current provider without one is listed unauthenticated.
   if(url.pathname==='/api/model/options'&&request.method==='GET') {
    if(settings.modelOptionsFail) return send(response,503,{detail:'busy'});
    if(!home) return send(response,404,{detail:`Profile '${scoped}' does not exist.`});
    const own=settings.profiles.get(scoped)||{provider:'auto',model:''};
    const signedIn=['openai-codex','anthropic'].filter(id=>home.credentials[id]||settings.defaultCredentials[id]);
    const providers=signedIn.map(slug=>({slug,name:slug,is_current:slug===own.provider,models:[...new Set([...settings.subscriptionModels[slug]||[],...own.provider===slug&&own.model?[own.model]:[]])],source:'authenticated'}));
    const env=(scoped==='default'?settings.defaultEnv:settings.profiles.get(scoped).env)||{};
    for(const row of settings.envRows.filter(row=>row.primary&&env[row.env]&&!signedIn.includes(row.provider)))
     providers.push({slug:row.provider,name:row.label,is_current:row.provider===own.provider,models:settings.providerModels[row.provider]||[],source:'env'});
    if(own.provider!=='auto'&&!signedIn.includes(own.provider)) providers.push({slug:own.provider,name:own.provider,is_current:true,authenticated:false,models:own.model?[own.model]:[],source:'configured-current'});
    return send(response,200,{providers,model:own.model,provider:own.provider});
   }
   // Apps (hermes_cli/web_routers/mcp.py): the catalogue with what this profile installed, an install, a probe with the
   // stored sign-in, an OAuth sign-in through a flow, and removal. A flow is not tied to a profile in its own routes.
   const flowPath=url.pathname.match(/^\/api\/mcp\/oauth\/flows\/([^/]+)$/);
   if(flowPath) {
    const flow=settings.appFlows.get(decodeURIComponent(flowPath[1]));
    if(request.method==='DELETE') { if(!flow) return send(response,200,{ok:true,status:'expired'}); if(flow.status!=='approved') flow.status='error'; return send(response,200,{ok:true,status:flow.status}); }
    if(!flow) return send(response,404,{detail:'OAuth flow not found or expired'});
    return send(response,200,{flow_id:flowPath[1],server_name:flow.server,status:flow.status==='callback_received'?'authorization_required':flow.status,authorization_url:null,error:flow.status==='error'?'Secret detail from /opt/data':null,tools:[]});
   }
   const servers=home?.config?.mcp_servers||{};
   const keepServers=next=>{ home.config={...home.config,mcp_servers:next}; if(scoped==='default') settings.defaultConfig=home.config; };
   if(url.pathname==='/api/mcp/catalog'&&request.method==='GET') {
    if(!home) return send(response,404,{detail:`Profile '${scoped}' does not exist.`});
    return send(response,200,{entries:settings.catalog.map(name=>({name,description:'',transport:'http',auth_type:settings.catalogAuth[name]||'oauth',url:`https://mcp.${name}.example/mcp`,required_env:settings.catalogEnv[name]||[],default_enabled:null,installed:Boolean(servers[name]),enabled:Boolean(servers[name])&&servers[name].enabled!==false})),diagnostics:[]});
   }
   if(url.pathname==='/api/mcp/catalog/install'&&request.method==='POST') {
    if(!home) return send(response,404,{detail:`Profile '${scoped}' does not exist.`});
    if(!settings.catalog.includes(body?.name)) return send(response,404,{detail:`No catalog entry '${body?.name}'`});
    // As Hermes leaves an entry it cannot probe yet: no tool filter, every tool on once signed in.
    const auth=settings.catalogAuth[body.name]||'oauth';
    keepServers({...servers,[body.name]:{url:`https://mcp.${body.name}.example/mcp`,...(auth==='oauth'?{auth:'oauth'}:{}),enabled:body.enable!==false}});
    return send(response,200,{ok:true,name:body.name,background:false});
   }
   // The dashboard's own server routes (hermes_cli/web_routers/mcp.py): add a remote server by address, replace the whole
   // map for a filter removal, and a summary shaped like _mcp_server_summary.
   if(url.pathname==='/api/mcp/servers'&&['POST','PUT'].includes(request.method)) {
    if(!home) return send(response,404,{detail:`Profile '${scoped}' does not exist.`});
    if(request.method==='PUT') {
     if(!body?.servers||typeof body.servers!=='object'||Array.isArray(body.servers)) return send(response,400,{detail:'servers'});
     keepServers(body.servers); return send(response,200,{ok:true});
    }
    const name=(body?.name||'').trim();
    // hermes_cli/web_server_mcp.py _normalize_mcp_server_create: exactly one of an address or a command (stdio), and a
    // stdio server takes no HTTP sign-in.
    if(!name||Boolean((body?.url||'').trim())===Boolean((body?.command||'').trim())) return send(response,400,{detail:'Provide exactly one of URL or command'});
    if(settings.serverCreateFail.has(`${scoped}:${name}`)) { settings.serverCreateFail.delete(`${scoped}:${name}`); return send(response,500,{detail:'Internal Server Error'}); }
    if(settings.serverCreateDrop.has(`${scoped}:${name}`)) { settings.serverCreateDrop.delete(`${scoped}:${name}`); request.socket.destroy(); return; }
    if(Object.hasOwn(servers,name)) return send(response,409,{detail:`Server '${name}' already exists`});
    const auth=(body.auth||'none').toLowerCase();
    if(!['none','oauth','header'].includes(auth)) return send(response,400,{detail:'Unsupported auth mode'});
    if(body.command) {
     if(auth!=='none'||body.bearer_token!==undefined) return send(response,400,{detail:'HTTP authentication is not supported for stdio MCP servers'});
     keepServers({...servers,[name]:{command:body.command,...(Array.isArray(body.args)&&body.args.length?{args:[...body.args]}:{}),...(body.env&&typeof body.env==='object'&&Object.keys(body.env).length?{env:{...body.env}}:{})}});
     // The entry is saved and the answer is lost on the way back (#1037).
     if(settings.serverCreateLost.has(`${scoped}:${name}`)) { settings.serverCreateLost.delete(`${scoped}:${name}`); request.socket.destroy(); return; }
     return send(response,200,{name,transport:'stdio',url:null,command:body.command,args:body.args||[],auth:null,enabled:true,tools:null,source:'config',plugin:null});
    }
    if(auth==='header'&&!body.bearer_token) return send(response,400,{detail:'Bearer token is required'});
    const cfg={url:body.url,...(auth==='oauth'?{auth:'oauth'}:{}),...(auth==='header'?{headers:{Authorization:'Bearer MCP_BEARER_TOKEN'}}:{})};
    if(auth==='header') settings.serverTokens.set(`${scoped}:${name}`,String(body.bearer_token));
    keepServers({...servers,[name]:cfg});
    return send(response,200,{name,transport:'http',url:body.url,auth:auth==='none'?null:auth,enabled:true,tools:null,source:'config',plugin:null});
   }
   const server=url.pathname.match(/^\/api\/mcp\/servers\/([^/]+)(?:\/(test|auth|enabled))?$/);
   if(server) {
    const name=decodeURIComponent(server[1]);
    if(!home||!servers[name]) return send(response,404,{detail:`Server '${name}' not found`});
    if(server[2]==='enabled'&&request.method==='PUT') { keepServers({...servers,[name]:{...servers[name],enabled:Boolean(body?.enabled)}}); return send(response,200,{ok:true,name,enabled:Boolean(body?.enabled)}); }
    if(!server[2]&&request.method==='DELETE') { if(settings.serverDeleteFail.has(`${scoped}:${name}`)) { settings.serverDeleteFail.delete(`${scoped}:${name}`); return send(response,500,{detail:'Internal Server Error'}); } const rest={...servers}; delete rest[name]; keepServers(rest); return send(response,200,{ok:true}); }
    if(server[2]==='test'&&request.method==='POST') {
     // A Test's own staged server (`<key>_probe_<8 hex>`, #1448) answers what a test set for `<key>_probe`, whichever
     // Test staged it; every other server answers what was set for its own name.
     const named=name.replace(/_probe_[a-f0-9]{8}$/,'_probe');
     if(Object.hasOwn(settings.appVerdicts,named)) return send(response,200,settings.appVerdicts[named]);
     if(typeof settings.appErrors[named]==='string') return send(response,200,{ok:false,error:settings.appErrors[named],tools:[]});
     if(settings.appsUnreachable.has(named)) return send(response,200,{ok:false,error:'Connection failed: /opt/data/mcp-tokens secret detail',tools:[]});
     if(servers[name].auth==='oauth'&&!settings.appTokens.has(`${scoped}:${name}`)) return send(response,200,{ok:false,error:'OAuth authentication required — no token found.',tools:[]});
     if(servers[name].auth==='header'&&!settings.serverTokens.has(`${scoped}:${name}`)) return send(response,200,{ok:false,error:'Bearer token required.',tools:[]});
     return send(response,200,{ok:true,tools:(settings.appTools[named]||[`get_${named}`,`delete_${named}`]).map(tool=>({name:tool,description:''})),prompts:0,resources:0});
    }
    if(server[2]==='auth'&&request.method==='POST') {
     if([...settings.appFlows.values()].some(flow=>flow.server===name&&flow.profile===scoped&&['authorization_required','callback_received'].includes(flow.status))) return send(response,409,{detail:`MCP OAuth for '${name}' is already in progress`});
     const id=randomUUID().replaceAll('-',''); const state=randomUUID();
     const redirect=servers[name].oauth?.redirect_uri||`http://${request.headers.host}/api/mcp/oauth/callback/${name}`;
     if(settings.appAuthFailure) return send(response,settings.appAuthFailure.status,{detail:settings.appAuthFailure.detail});
     const client=typeof servers[name].oauth?.client_id==='string'?servers[name].oauth.client_id:null;
     if(!client&&settings.dcrRefused.has(name)) return send(response,200,{flow_id:id,server_name:name,status:'error',authorization_url:null,error:'Registration failed: 400 {"error":"invalid_client_metadata","error_description":"Dynamic registration is not available for this client."}'});
     settings.appFlows.set(id,{server:name,profile:scoped,status:'authorization_required',state,redirect});
     const page=settings.appAuthPages[name]??`${settings.appAuthScheme}://auth.${name}.example/authorize`;
     return send(response,200,{flow_id:id,server_name:name,status:'authorization_required',authorization_url:`${page}?${client?`client_id=${encodeURIComponent(client)}&`:''}state=${state}&redirect_uri=${encodeURIComponent(redirect)}`,error:null});
    }
   }
   // The dashboard's other pages an Owner changes things on (#871, spec #866), small: Channels (messaging.py 974-1033: a
   // platform's switch and its keys), MCP's list (mcp.py 94), Plugins (dashboard_ui.py 111, 202: an install from Hermes's
   // catalogue), Webhooks (ops.py 158-194: the platform switched on, then a route), the Models page's main model
   // (models.py 90, 376), a file read whole as a data URL (files.py 673), and a diagnostics dump (status.py 857), which
   // here prints the profile's env as it is: the stand-in for any answer of the Engine's that would hold its key.
   if(url.pathname==='/api/messaging/platforms'&&request.method==='GET') return send(response,200,{platforms:['telegram','whatsapp','slack'].map(id=>({id,enabled:settings.platforms.get(id)?.enabled===true,configured:Object.keys(settings.platforms.get(id)?.env??{}).length>0}))});
   const platform=url.pathname.match(/^\/api\/messaging\/platforms\/([^/]+)$/);
   if(platform&&request.method==='PUT') {
    const id=decodeURIComponent(platform[1]);
    if(!['telegram','whatsapp','slack'].includes(id)) return send(response,404,{detail:`Unknown platform '${id}'`});
    settings.platforms.set(id,{enabled:body?.enabled===true,env:{...settings.platforms.get(id)?.env,...body?.env}});
    return send(response,200,{ok:true,platform:id,enabled:body?.enabled===true});
   }
   if(url.pathname==='/api/mcp/servers'&&request.method==='GET') {
    if(!home) return send(response,404,{detail:`Profile '${scoped}' does not exist.`});
    return send(response,200,{servers:Object.entries(servers).map(([name,cfg])=>({name,transport:cfg.command?'stdio':'http',url:cfg.url??null,enabled:cfg.enabled!==false}))});
   }
   if(url.pathname==='/api/dashboard/plugins'&&request.method==='GET') return send(response,200,[...settings.plugins].map(name=>({name,enabled:true})));
   if(url.pathname==='/api/dashboard/agent-plugins/install'&&request.method==='POST') {
    if(!body?.identifier) return send(response,400,{detail:'Provide an identifier or a catalog_name.'});
    settings.plugins.add(body.identifier);
    return send(response,200,{ok:true,name:body.identifier});
   }
   if(url.pathname==='/api/webhooks/enable'&&request.method==='POST') { settings.webhooksOn=true; return send(response,200,{ok:true}); }
   if(url.pathname==='/api/webhooks'&&request.method==='GET') return send(response,200,{enabled:settings.webhooksOn,webhooks:[...settings.webhooks.values()]});
   if(url.pathname==='/api/webhooks'&&request.method==='POST') {
    if(!settings.webhooksOn) return send(response,400,{detail:'Webhook platform is not enabled. Enable it from the Webhooks page first.'});
    const name=String(body?.name??'').trim().toLowerCase();
    if(!/^[a-z0-9][a-z0-9_-]*$/.test(name)) return send(response,400,{detail:'Invalid name. Use lowercase alphanumeric with hyphens/underscores.'});
    settings.webhooks.set(name,{name,prompt:body.prompt??'',deliver:body.deliver??'log'});
    return send(response,200,{ok:true,name});
   }
   if(url.pathname==='/api/model/set'&&request.method==='POST') {
    if(body?.scope!=='main') return send(response,400,{detail:"scope must be 'main' or 'auxiliary'"});
    settings.mainModel={provider:body.provider,model:body.model};
    return send(response,200,{ok:true,...settings.mainModel});
   }
   if(url.pathname==='/api/model/info'&&request.method==='GET') return send(response,200,settings.mainModel);
   if(url.pathname==='/api/files/read'&&request.method==='GET') {
    const path=url.searchParams.get('path')||'';
    if(!path.startsWith('/opt/data/')) return send(response,403,{detail:'Path outside managed files root'});
    const found=fileAt(path,path); if(!found) return;
    const type=found.file.type??mimeOf(found.entry.name); const bytes=Buffer.from(found.file.body);
    return send(response,200,{name:found.entry.name,path,size:bytes.length,mime_type:type,data_url:`data:${type};base64,${bytes.toString('base64')}`});
   }
   if(url.pathname==='/api/ops/dump'&&request.method==='POST') {
    const env={...settings.defaultEnv,API_SERVER_KEY:settings.key};
    return send(response,200,{ok:true,output:Object.entries(env).map(([name,value])=>`${name}=${value}`).join('\n')});
   }
   // Model sign-in (hermes_cli/web_routers/oauth.py): ChatGPT through a device code, Claude from the command line only.
   const cancel=url.pathname.match(/^\/api\/providers\/oauth\/sessions\/([^/]+)$/);
   if(cancel&&request.method==='DELETE') {
    if(!home) return send(response,404,{detail:`Profile '${scoped}' does not exist.`});
    const found=settings.signInSessions.get(cancel[1]);
    if(!found) return send(response,200,{ok:false,message:'session not found'});
    if(found.profile!==scoped) return send(response,400,{detail:'OAuth session profile mismatch'});
    found.status='cancelled'; settings.signInSessions.delete(cancel[1]); return send(response,200,{ok:true,session_id:cancel[1]});
   }
   // The credential pool (hermes_cli/web_routers/ops.py 351-377): a profile with no entries of its own for a provider
   // reads the root's (read_credential_pool), and load_pool seeds the profile's ANTHROPIC_API_KEY after the manual rows
   // (agent/credential_pool.py _normalize_pool_priorities). Each entry carries a token preview gtmworks must never pass on.
   if(url.pathname==='/api/credentials/pool'&&request.method==='GET') {
    if(!home) return send(response,404,{detail:`Profile '${scoped}' does not exist.`});
    if(settings.poolFail) return send(response,500,{detail:'Internal Server Error'});
    // A read that names its profile (the accounts list, #618) failing alone, while the sign-in status still reads.
    if(settings.poolNamedFail&&url.searchParams.has('profile')) return send(response,500,{detail:'Internal Server Error'});
    const pool={...settings.defaultPool};
    const env=(scoped==='default'?settings.defaultEnv:settings.profiles.get(scoped)?.env)||{};
    if(env.ANTHROPIC_API_KEY) pool.anthropic=[...pool.anthropic||[],{id:'envkey',label:'ANTHROPIC_API_KEY',auth_type:'api_key',source:'env:ANTHROPIC_API_KEY',priority:(pool.anthropic||[]).length,access_token:env.ANTHROPIC_API_KEY}];
    return send(response,200,{providers:Object.entries(pool).filter(([,entries])=>entries.length).map(([provider,entries])=>({provider,
     entries:entries.map((entry,at)=>({index:at+1,id:entry.id,label:entry.label,auth_type:entry.auth_type,source:entry.source,priority:entry.priority,last_status:entry.last_status??null,request_count:0,token_preview:`...${entry.access_token.slice(-4)}`,has_refresh:entry.auth_type==='oauth'}))}))});
   }
   // The Owner's order of a provider's root accounts and their switches (scripts/engine-pool-order.sh): the rows it
   // names first, in its order, each kept off or on; the rest after, on. The root is named, as the patch's route asks.
   const poolOrder=url.pathname.match(/^\/api\/credentials\/pool\/([^/]+)\/order$/);
   if(poolOrder&&request.method==='PUT') {
    if(!url.searchParams.get('profile')) return send(response,400,{detail:'profile is required on a multi-profile host'});
    const listed=body?.entries;
    if(!Array.isArray(listed)||!listed.every(entry=>typeof entry?.id==='string'&&typeof entry.off==='boolean')) return send(response,400,{detail:'entries must list each pool entry id once'});
    const rows=settings.defaultPool[poolOrder[1]]||[];
    for(const row of rows) { const at=listed.findIndex(entry=>entry.id===row.id); if(at<0) { delete row.place; delete row.off; } else { row.place=at; row.off=listed[at].off; } }
    rows.sort((a,b)=>(a.place??64)-(b.place??64));
    return send(response,200,{ok:true,provider:poolOrder[1],entries:rows.map(row=>({id:row.id,off:row.off===true}))});
   }
   if(url.pathname==='/api/credentials/pool/switches'&&request.method==='GET') return send(response,200,{switches:settings.switches.slice(-100)});
   // One pool entry leaves by its 1-based index (ops.py 438-488); the singleton's row takes the singleton with it. A
   // root not named is refused on an Engine serving several profiles (destructive_profile), as every Company's does.
   const poolEntry=url.pathname.match(/^\/api\/credentials\/pool\/([^/]+)\/(\d+)$/);
   if(poolEntry&&request.method==='DELETE') {
    if(!url.searchParams.get('profile')) return send(response,400,{detail:'profile is required on a multi-profile host'});
    if(scoped!=='default') return send(response,404,{detail:'No pool entry at that index'});
    const rows=settings.defaultPool[poolEntry[1]]||[];
    const at=Number(poolEntry[2])-1;
    if(at<0||at>=rows.length) return send(response,404,{detail:'No pool entry at that index'});
    const [removed]=rows.splice(at,1);
    if(removed.source==='device_code'||removed.source==='hermes_pkce') delete settings.defaultCredentials[poolEntry[1]];
    return send(response,200,{ok:true,provider:poolEntry[1],count:rows.length,cleaned:[],hints:[]});
   }
   const oauth=url.pathname.match(/^\/api\/providers\/oauth(?:\/([^/]+))?(?:\/(start|poll)(?:\/([^/]+))?)?$/);
   if(oauth) {
    if(!home) return send(response,404,{detail:`Profile '${scoped}' does not exist.`});
    const [,provider,step,session]=oauth;
    // As in the pinned release (hermes_cli/auth.py read_credential_pool, _load_provider_state), a profile with no
    // credential of its own for a provider reads the default (root) profile's, and its status says logged in.
    const credentialFor=id=>home.credentials[id]||(scoped!=='default'?settings.defaultCredentials[id]:undefined);
    // Claude's status reads the sign-in file, then the profile's ANTHROPIC_API_KEY, which it reports as logged in with
    // source env_var; it never reads the credential pool (hermes_cli/web_server_oauth.py 43-73, _anthropic_oauth_status).
    const envKey=((scoped==='default'?settings.defaultEnv:settings.profiles.get(scoped)?.env)||{}).ANTHROPIC_API_KEY;
    const anthropicStatus=()=>credentialFor('anthropic')?{logged_in:true,source:'hermes_pkce',token_preview:credentialFor('anthropic').slice(-6)}
     :envKey?{logged_in:true,source:'env_var',source_label:'ANTHROPIC_API_KEY',token_preview:envKey.slice(-6)}:{logged_in:false,source:null,token_preview:null};
    if(!provider&&request.method==='GET') return send(response,200,{providers:[
     {id:'openai-codex',name:'ChatGPT or Codex Subscription',flow:'device_code',status:{logged_in:Boolean(credentialFor('openai-codex')),token_preview:credentialFor('openai-codex')?.slice(-6)||null}},
     {id:'anthropic',name:'Anthropic Account',flow:'external',cli_command:'hermes auth add anthropic',status:anthropicStatus()}]});
    if(!['openai-codex','anthropic'].includes(provider)) return send(response,400,{detail:`Unknown provider ${provider}`});
    if(step==='start'&&request.method==='POST') {
     if(provider==='anthropic') return send(response,400,{detail:'anthropic uses an external CLI; run `hermes auth add anthropic` manually'});
     const id=randomUUID().replaceAll('-','');
     settings.signInSessions.set(id,{provider,profile:scoped,status:'pending'});
     return send(response,200,{session_id:id,flow:'device_code',user_code:'ABCD-1234',verification_url:'https://auth.provider.test/codex/device',expires_in:900,poll_interval:5});
    }
    if(step==='poll'&&request.method==='GET') {
     const found=settings.signInSessions.get(session);
     if(!found) return send(response,404,{detail:'Session not found or expired'});
     if(found.profile!==scoped) return send(response,400,{detail:'OAuth session profile mismatch'});
     return send(response,200,{session_id:session,status:found.status,error_message:found.status==='error'?'secret detail':null});
    }
    // clear_provider_auth clears the scoped profile's own store only, and nothing there is a 409 (oauth.py 774-815).
    if(!step&&request.method==='DELETE') {
     // A Claude status read from a key is refused before anything is cleared (oauth.py 659-672, 775-785); otherwise the
     // sign-in file and the provider's whole pool section in the scoped store go (clear_provider_auth).
     if(provider==='anthropic'&&anthropicStatus().source==='env_var') return send(response,400,{detail:'Anthropic Account cannot be disconnected automatically. Remove the API key from Settings → Keys instead.'});
     if(scoped==='default'&&settings.defaultPool[provider]?.length) { delete settings.defaultPool[provider]; delete home.credentials[provider]; return send(response,200,{ok:true,provider}); }
     if(!home.credentials[provider]) return send(response,409,{detail:`No stored credentials were removed for ${provider==='anthropic'?'Anthropic Account':'ChatGPT or Codex Subscription'}.`});
     delete home.credentials[provider]; return send(response,200,{ok:true,provider});
    }
   }
   // A profile's Routines (#31, hermes_cli/web_routers/cron.py 735-806): every route takes ?profile=, and a job's own
   // routes act on whichever profile holds it, the hint only preferred, as the pinned release does.
   if(url.pathname==='/api/cron/jobs'&&request.method==='GET') {
    const named=url.searchParams.get('profile')||'all';
    if(named!=='all'&&!profileOf(named)) return send(response,404,{detail:`Profile '${named}' does not exist.`});
    return send(response,200,named==='all'?[...settings.cron].flatMap(([name,jobs])=>jobs.map(job=>annotated(job,name))):cronStore(named).map(job=>annotated(job,named)));
   }
   if(url.pathname==='/api/cron/jobs'&&request.method==='POST') {
    const named=url.searchParams.get('profile')||'default';
    if(!profileOf(named)) return send(response,404,{detail:`Profile '${named}' does not exist.`});
    if(typeof body?.schedule!=='string') return send(response,422,{detail:'schedule'});
    if(!String(body.prompt||'').trim()) return send(response,400,{detail:'A prompt, skill or script is required.'});
    let job; try { job=cronJob({name:body.name,prompt:body.prompt,schedule:body.schedule,timezone:body.timezone,paused:body.paused===true}); } catch(failure) { return send(response,400,{detail:failure.message}); }
    cronStore(named).push(job);
    // A create whose answer is lost after the job was made (loseCronCreates of them): the connection closes unanswered.
    if(settings.loseCronCreates>0) { settings.loseCronCreates--; request.socket.destroy(); return; }
    return send(response,200,annotated(job,named));
   }
   const cronPath=url.pathname.match(/^\/api\/cron\/jobs\/([^/]+)(?:\/(pause|resume|trigger|runs))?$/);
   if(cronPath) {
    const owner=cronOwner(decodeURIComponent(cronPath[1]),url.searchParams.get('profile'));
    if(!owner) return send(response,404,{detail:'Job not found'});
    const jobs=cronStore(owner); const job=jobs.find(found=>found.id===decodeURIComponent(cronPath[1]));
    if(!cronPath[2]&&request.method==='GET') return send(response,200,annotated(job,owner));
    // The job's run history, newest first (_list_cron_job_runs_sync): one row per cron session. A session the test marks
    // `active` is a run still going: no end, listed as active (#699).
    if(cronPath[2]==='runs'&&request.method==='GET') {
     // A run history answered 200 in a shape it never has (`cronRunsMalformed`, #1356).
     if(settings.cronRunsMalformed) return send(response,200,{runs:'unreadable'});
     const limit=Math.max(1,Math.min(Number(url.searchParams.get('limit')??20),100));
     const runs=[...settings.sessions].filter(([id,found])=>found.profile===owner&&id.startsWith(`cron_${job.id}_`)).map(([id,found])=>({id,source:'cron',started_at:found.started_at??0,ended_at:found.active?null:found.ended_at??found.started_at??0,is_active:found.active===true,title:job.name,profile:owner}))
      .sort((a,b)=>b.started_at-a.started_at).slice(0,Math.min(limit,settings.cronRunsAtMost));
     return send(response,200,{runs,limit});
    }
    if(!cronPath[2]&&request.method==='DELETE') { jobs.splice(jobs.indexOf(job),1); return send(response,200,{ok:true}); }
    if(!cronPath[2]&&request.method==='PUT') {
     const updates=body?.updates; if(!updates||typeof updates!=='object') return send(response,422,{detail:'updates'});
     if('schedule' in updates) { const parsed=parseCron(updates.schedule); if(!parsed) return send(response,400,{detail:`Invalid schedule '${updates.schedule}'`}); job.schedule=parsed; job.schedule_display=parsed.display; if(job.state!=='paused') job.next_run_at=nextRun(); }
     // A job's own model, provider and Skills (#1258, docs/engine-probes/routines.md): any is kept as written, none is
     // checked; a blank model or provider is none, and a job left with no text and no Skill is refused.
     const skills=Array.isArray(updates.skills)?updates.skills.map(String):job.skills;
     const prompt=typeof updates.prompt==='string'?updates.prompt:job.prompt;
     if(('prompt' in updates||'skills' in updates)&&!String(prompt).trim()&&!skills.length) return send(response,400,{detail:'agent cron jobs require a prompt, skill, or script'});
     const was={...job};
     for(const key of ['name','prompt','timezone']) if(typeof updates[key]==='string') job[key]=updates[key];
     for(const key of ['model','provider']) if(key in updates) job[key]=typeof updates[key]==='string'&&updates[key].trim()?updates[key].trim():null;
     if('skills' in updates) { job.skills=skills; job.skill=skills[0]??null; }
     for(const key of settings.cronDrops) if(key in updates) { job[key]=was[key]; if(key==='skills') job.skill=was.skill; }
     // An edit whose answer is lost after the job was changed (loseCronEdits of them): the connection closes unanswered.
     if(settings.loseCronEdits>0) { settings.loseCronEdits--; request.socket.destroy(); return; }
     // Where the job sends its result (_normalize_dashboard_cron_updates): an empty one is `local`.
     if('deliver' in updates) job.deliver=typeof updates.deliver==='string'&&updates.deliver.trim()?updates.deliver.trim():'local';
     return send(response,200,annotated(job,owner));
    }
    if(request.method==='POST'&&cronPath[2]==='pause') { Object.assign(job,{enabled:false,state:'paused',paused_at:new Date().toISOString(),next_run_at:null}); return send(response,200,annotated(job,owner)); }
    if(request.method==='POST'&&cronPath[2]==='resume') { Object.assign(job,{enabled:true,state:'scheduled',paused_at:null,paused_reason:null,next_run_at:nextRun()}); return send(response,200,annotated(job,owner)); }
    // A paused job run now is resumed and claimed at once (_trigger_cron_job_sync's force).
    if(request.method==='POST'&&cronPath[2]==='trigger') {
     if(settings.silentCronTriggers>0) { settings.silentCronTriggers--; return; }
     if([...settings.sessions].some(([id,found])=>found.active&&id.startsWith(`cron_${job.id}_`))) return send(response,409,{detail:'Job is already running or was claimed by another scheduler'});
     const started=Date.now()/1000;
     // What the run used (#1258): the job's own model, else its profile's; and the Skills it loaded ahead of the prompt.
     settings.cronRunsUsed.push({id:job.id,profile:owner,prompt:job.prompt,model:job.model||settings.profiles.get(owner)?.model||null,provider:job.model?job.provider:settings.profiles.get(owner)?.provider??null,skills:[...(job.skills??[])]});
     const session={profile:owner,started_at:started,ended_at:started+0.01,active:settings.cronRunTakes>0,messages:[{role:'user',content:job.prompt,timestamp:started}]};
     settings.sessions.set(`cron_${job.id}_${Math.round(started*1000)}`,session);
     const lose=settings.loseCronTriggers>0; if(lose) settings.loseCronTriggers--;
     let ended=false; let timer;
     const end=()=>{
      if(ended) return;
      ended=true; settings.cronHeld.delete(end); clearTimeout(timer);
      Object.assign(session,{active:false,ended_at:Math.max(Date.now()/1000,started+0.01)});
      if(settings.cronOutcome==='ok') session.messages.push({role:'assistant',content:typeof settings.cronReply==='function'?settings.cronReply(job):settings.cronReply,timestamp:started+0.005});
      Object.assign(job,{enabled:true,state:'scheduled',paused_at:null,last_run_at:new Date(started*1000).toISOString(),last_status:settings.cronOutcome,last_error:settings.cronOutcome==='error'?'The model did not answer.':null,next_run_at:job.next_run_at||nextRun()});
      toBotChat(job,owner);
      // The run goes on whether or not the caller still waits for its answer (run_in_threadpool).
      if(lose) request.socket.destroy(); else if(!response.destroyed) send(response,200,annotated(job,owner));
     };
     if(settings.cronRunTakes>0) { settings.cronHeld.add(end); timer=setTimeout(end,settings.cronRunTakes); return; }
     return end();
    }
   }
   // The Kanban board's routes (plugins/kanban/dashboard/plugin_api.py, mounted at /api/plugins/kanban), the default
   // board when no ?board= is named.
   if(url.pathname==='/api/plugins/kanban/board'&&request.method==='GET') return send(response,200,settings.kanban.board({archived:url.searchParams.get('include_archived')==='true'}));
   // A one-use ticket for a socket upgrade, 30 seconds (dashboard_auth/routes.py api_auth_ws_ticket), which the board's
   // event socket takes as `?ticket=` (#840).
   if(url.pathname==='/api/auth/ws-ticket'&&request.method==='POST') {
    const ticket=randomUUID().replaceAll('-','');
    settings.socketTickets.set(ticket,Date.now()+30000);
    return send(response,200,{ticket,ttl_seconds:30});
   }
   // A Card made (create_task: an empty title is a 400) and its Agent changed (update_task's assign_task: "" clears it,
   // and a Card running under a claim is refused 409), and one dispatcher tick asked for now (#836).
   if(url.pathname==='/api/plugins/kanban/tasks'&&request.method==='POST') {
    if(typeof body?.title!=='string'||!body.title.trim()) return send(response,400,{detail:'title is required'});
    return send(response,200,{task:settings.kanban.create(body)});
   }
   const kanbanTask=url.pathname.match(/^\/api\/plugins\/kanban\/tasks\/([^/]+)$/);
   // One Card whole (get_task, #835): the task, its comments, events, links and Runs.
   if(kanbanTask&&request.method==='GET') { const detail=settings.kanban.detail(decodeURIComponent(kanbanTask[1]));
    return detail?send(response,200,detail):send(response,404,{detail:`task ${decodeURIComponent(kanbanTask[1])} not found`}); }
   if(kanbanTask&&request.method==='PATCH') {
    const task=settings.kanban.tasks.find(found=>found.id===decodeURIComponent(kanbanTask[1]));
    if(!task) return send(response,404,{detail:`task ${kanbanTask[1]} not found`});
    settings.kanban.patches.push({id:task.id,body});
    if(typeof body?.assignee==='string') {
     if(task.claim_lock&&task.status==='running') return send(response,409,{detail:`cannot reassign ${task.id}: currently running (claimed). Wait for completion or reclaim the stale lock first.`});
     if(task.assignee!==(body.assignee||null)) task.consecutive_failures=0;
     task.assignee=body.assignee||null;
     settings.kanban.event(task.id,'assigned',{assignee:task.assignee});
    }
    // The status (#838, #842), then the title and body (#837; update_task's order); a refused move is the Engine's 400 or 409.
    if(typeof body?.status==='string') { const refused=settings.kanban.status(task.id,body.status,body); if(refused) return send(response,refused.code,{detail:refused.detail}); }
    if(typeof body?.title==='string'||typeof body?.body==='string') {
     if(typeof body.title==='string'&&!body.title.trim()) return send(response,400,{detail:'title cannot be empty'});
     if(typeof body.title==='string') task.title=body.title.trim();
     if(typeof body.body==='string') task.body=body.body;
     settings.kanban.event(task.id,'edited',null);
    }
    // An answer lost on the way (#842): the Engine made the change and the caller never hears it.
    if(settings.kanban.loseAnswer?.(task.id,body)) return response.destroy();
    return send(response,200,{task});
   }
   if(kanbanTask&&request.method==='DELETE') return settings.kanban.delete(decodeURIComponent(kanbanTask[1]))?send(response,200,{ok:true}):send(response,404,{detail:'not found'});
   if(url.pathname==='/api/plugins/kanban/links'&&request.method==='POST') { const [code,answer]=settings.kanban.addLink(String(body?.parent_id??''),String(body?.child_id??'')); return send(response,code,answer); }
   if(url.pathname==='/api/plugins/kanban/links'&&request.method==='DELETE') {
    const [parent,child]=[url.searchParams.get('parent_id'),url.searchParams.get('child_id')];
    if(!parent||!child) return send(response,422,{detail:'parent_id and child_id are required'});
    return send(response,200,settings.kanban.removeLink(parent,child));
   }
   // A comment under the author the caller names (add_comment: an empty body is a 400, the author `dashboard` when none)
   // and the Engine's stop for a Card's open Run (reclaim_task_endpoint: 409 when it has none), #838.
   const kanbanComment=url.pathname.match(/^\/api\/plugins\/kanban\/tasks\/([^/]+)\/comments$/);
   if(kanbanComment&&request.method==='POST') {
    const id=decodeURIComponent(kanbanComment[1]);
    if(typeof body?.body!=='string'||!body.body.trim()) return send(response,400,{detail:'body is required'});
    if(!settings.kanban.tasks.some(found=>found.id===id)) return send(response,404,{detail:`task ${id} not found`});
    settings.kanban.comment(id,typeof body.author==='string'&&body.author?body.author:'dashboard',body.body);
    return send(response,200,{ok:true});
   }
   const kanbanReclaim=url.pathname.match(/^\/api\/plugins\/kanban\/tasks\/([^/]+)\/reclaim$/);
   if(kanbanReclaim&&request.method==='POST') {
    const id=decodeURIComponent(kanbanReclaim[1]);
    if(!settings.kanban.reclaim(id,typeof body?.reason==='string'?body.reason:null)) return send(response,409,{detail:`cannot reclaim ${id}: not in a claimable state (not running, or unknown id)`});
    settings.kanban.afterReclaim?.(id);
    return send(response,200,{ok:true,task_id:id});
   }
   if(url.pathname==='/api/plugins/kanban/dispatch'&&request.method==='POST') return send(response,200,settings.kanban.dispatch());
   // A Card's files (#843; plugin_api.py list_task_attachments, upload_task_attachment, download_attachment): the upload is
   // a multipart form with `file` and `uploaded_by`, refused past the Engine's cap with a 413 naming it in MB.
   const cardFiles=url.pathname.match(/^\/api\/plugins\/kanban\/tasks\/([^/]+)\/attachments$/);
   if(cardFiles) {
    const id=decodeURIComponent(cardFiles[1]);
    if(!settings.kanban.tasks.some(task=>task.id===id)) return send(response,404,{detail:`task ${id} not found`});
    if(request.method==='GET') return send(response,200,{attachments:settings.kanban.attachments.filter(row=>row.task_id===id).map(({body:_,...row})=>row)});
    if(request.method==='POST') {
     void new Response(bytes,{headers:{'content-type':String(request.headers['content-type']||'')}}).formData().then(async form=>{
      const file=form.get('file');
      if(!file||typeof file==='string') return send(response,422,{detail:'file is required'});
      const data=new Uint8Array(await file.arrayBuffer());
      if(data.byteLength>settings.kanban.attachmentLimit) return send(response,413,{detail:`attachment exceeds ${settings.kanban.attachmentLimit/(1024*1024)} MB limit`});
      const by=form.get('uploaded_by');
      const {body:_,...row}=settings.kanban.attach(id,{filename:file.name,body:data,content_type:file.type||null,uploaded_by:typeof by==='string'&&by?by:'dashboard'});
      return send(response,200,{attachment:row});
     },()=>send(response,400,{detail:'There was an error parsing the body'}));
     return;
    }
   }
   const cardFile=url.pathname.match(/^\/api\/plugins\/kanban\/attachments\/(\d+)$/);
   if(cardFile&&request.method==='GET') {
    const row=settings.kanban.attachments.find(found=>found.id===Number(cardFile[1]));
    if(!row) return send(response,404,{detail:'attachment not found'});
    response.writeHead(200,{'Content-Type':row.content_type||'application/octet-stream','Content-Disposition':`attachment; filename*=utf-8''${encodeURIComponent(row.filename)}`,'Content-Length':row.body.byteLength});
    return response.end(Buffer.from(row.body));
   }
   send(response,404,{detail:'Not Found'});
  });
 };
 // `sessionDelay` holds a session's read that long (#766), and Infinity never answers it, as a busy Engine does.
 const management=createServer((request,response)=>{
  if(dashboardAnswer(settings,request,response)) return;
  // What the management listener was asked (#782), as `requests` keeps the API listener's.
  settings.managed.push({method:request.method,path:request.url});
  noteRoute(routes,request.method||'GET',request.url||'');
  // `managedFail` answers a request it names with that status (#782): one profile's read failing while the rest answer.
  const failing=settings.managedFail?.(request.method||'GET',request.url||'');
  if(failing) return send(response,failing,{detail:'Internal Server Error'});
  // `managedDelay` holds a request it names that many milliseconds (#791): one part of a screen slow while the rest answer.
  // A promise holds it until the test settles it (#971): held for as long as the test needs, never for a fixed time a
  // loaded machine can stretch past the caller's own deadline.
  const held=settings.managedDelay?.(request.method||'GET',request.url||'');
  if(typeof held==='object'&&held) { Promise.resolve(held).then(()=>manage(request,response),()=>manage(request,response)); return; }
  if(held) { setTimeout(()=>manage(request,response),held); return; }
  if(settings.appTestPause&&request.method==='POST'&&/^\/api\/mcp\/servers\/[^/]+\/test(\?|$)/.test(request.url||'')) {
   const probe={cancelled:false};
   for(const other of settings.appTestsOpen) { other.cancelled=true; probe.cancelled=true; }
   settings.appTestsOpen.add(probe); settings.appTestsAtOnce=Math.max(settings.appTestsAtOnce,settings.appTestsOpen.size);
   const ended=()=>{ settings.appTestsOpen.delete(probe); if(probe.cancelled) send(response,500,{detail:'Internal Server Error'}); else manage(request,response); };
   const pause=settings.appTestPause;
   if(typeof pause==='number') setTimeout(ended,pause); else Promise.resolve(pause).then(ended,ended);
   return;
  }
  if(settings.sessionDelay>0&&request.method==='GET'&&/^\/api\/sessions\/[^/]+\/messages(\?|$)/.test(request.url||'')) { if(Number.isFinite(settings.sessionDelay)) setTimeout(()=>manage(request,response),settings.sessionDelay); return; }
  // `memoryDelay` holds a memory read that long (#769), Infinity for ever; `memoryAtOnce` is the most memory reads it held at once.
  if(settings.memoryDelay>0&&request.method==='GET'&&/^\/api\/learning\/(graph|node)(\?|$)/.test(request.url||'')) {
   settings.memoryInFlight++; settings.memoryAtOnce=Math.max(settings.memoryAtOnce,settings.memoryInFlight);
   response.on('close',()=>{ settings.memoryInFlight--; });
   if(Number.isFinite(settings.memoryDelay)) setTimeout(()=>manage(request,response),settings.memoryDelay); return;
  }
  manage(request,response);
 });
 // The management listener's JSON-RPC socket (#712; tui_gateway/ws.py, methods_display.py), opened with the session
 // token as `?token=` (web_server_chat.py): newline-free JSON frames, the gateway.ready event first, and the display
 // methods the Screen uses, each naming its profile. A profile the Engine does not have is refused with 4064 before
 // the method runs; a display failure is 5300 with the Engine's English reason.
 const sockets=new WebSocketServer({noServer:true});
 // The chat on the same socket (#1462): a private Conversation's sessions, Turns and the Engine's requests.
 const chat=chatSocket(settings,{
  skillsOf:profile=>[...new Set(skillFolders(profile).flatMap(owner=>[...(settings.skills.get(owner)||new Map()).keys()]))],
  modelOf:profile=>profile==='default'?'default-model':profileOf(profile)?.model||'',
  hasProfile:profile=>profile==='default'||settings.profiles.has(profile),
 });
 settings.chat=chat.state;
 management.on('upgrade',(request,socket,head)=>{
  const url=new URL(request.url||'/','http://management');
  // The dashboard's sockets (#869, #870), each opened with a ticket POST /api/auth/ws-ticket minted, used once. The
  // board's event stream is the Engine's one (boardEvents), whether the dashboard's gate or gtmworks's own board asks.
  const viaGate=request.headers['x-forwarded-prefix']!==undefined;
  const dashboardSocket=(/** @type {import('ws').WebSocket} */ ws)=>{
   const live=Object.assign(ws,{path:url.pathname});
   settings.dashboardSockets.add(live); ws.on('close',()=>settings.dashboardSockets.delete(live));
  };
  if(viaGate&&['/api/ws','/api/pty','/api/plugins/kanban/events'].includes(url.pathname)) settings.dashboardRequests.push({method:'GET',path:request.url||'/',authorization:request.headers.authorization,cookie:request.headers.cookie,prefix:String(request.headers['x-forwarded-prefix']??''),extensions:request.headers['sec-websocket-extensions']});
  if(['/api/ws','/api/pty'].includes(url.pathname)&&url.searchParams.has('ticket')) {
   const ticket=url.searchParams.get('ticket')??''; const expires=settings.socketTickets.get(ticket); settings.socketTickets.delete(ticket);
   if(!expires||expires<Date.now()) { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return; }
   sockets.handleUpgrade(request,socket,head,ws=>{
    dashboardSocket(ws);
    if(url.pathname==='/api/ws') ws.send(JSON.stringify({type:'gateway.ready'}));
    else ws.send('\x1b[1mHermes\x1b[0m > ');
   });
   return;
  }
  if(url.pathname==='/api/display/ws') { sockets.handleUpgrade(request,socket,head,ws=>displayStream(ws,url.searchParams.get('display_ticket')??'')); return; }
  if(url.pathname==='/api/plugins/kanban/events') { boardEvents(request,socket,head,url,viaGate?dashboardSocket:null); return; }
  if(url.pathname!=='/api/ws'||url.searchParams.get('token')!==settings.key) { socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'); return; }
  // A test stops the chat socket's side of the listener (#1473: a Conversation opens with no socket to hold).
  if(settings.chatRefused) { socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n'); return; }
  sockets.handleUpgrade(request,socket,head,ws=>{
   chat.opened(ws);
   // The viewer ids display.observe minted on this connection: acquire and release take only those (methods_display.py
   // _foreign_viewer_id), so an id read off the wire or minted for another connection is refused.
   const minted=new Set();
   ws.send(JSON.stringify({jsonrpc:'2.0',method:'event',params:{type:'gateway.ready',payload:{heartbeat:true}}}));
   ws.on('message',async raw=>{
    let call; try { call=JSON.parse(String(raw)); } catch { return; }
    // The client's answer to one of the Engine's own requests (an approval, a clarify; #1462).
    if(chat.answered(call)) return;
    const params=call?.params&&typeof call.params==='object'?call.params:{};
    settings.screenCalls.push({method:call.method,params,token:url.searchParams.get('token')});
    const ok=result=>ws.send(JSON.stringify({jsonrpc:'2.0',id:call.id,result}));
    const fail=(code,message)=>ws.send(JSON.stringify({jsonrpc:'2.0',id:call.id,error:{code,message}}));
    // The Engine's own chat (#1462, docs/engine-probes/conversation-socket.md): fake-hermes-socket.mjs.
    if(await chat.call(ws,call.method,params,ok,fail)) return;
    // The Desktop's Bots editor calls (#1027; tui_gateway/methods_profiles.py): profiles.configure merges the marking
    // into the profile's ui_meta, and profiles.list names the profile's one Bot Chat as its canonical session.
    if(call.method==='profiles.list') {
     const row=(/** @type {string} */ name,/** @type {any} */ profile)=>({name,path:name==='default'?'/opt/data':`/opt/data/profiles/${name}`,
      display_name:profile?.display_name??null,description:profile?.description??'',ui_meta:settings.botMarks.get(name)??{},
      canonical_session:settings.botChats.has(name)?{id:settings.botChats.get(name).id,title:settings.botChats.get(name).title}:null});
     return ok({profiles:[row('default',null),...[...settings.profiles].map(([name,profile])=>row(name,profile))],bot_mode_protocol:true});
    }
    if(call.method==='profiles.configure') {
     const target=typeof params.name==='string'?params.name:'';
     if(target!=='default'&&!settings.profiles.has(target)) return fail(4064,`Profile '${target}' does not exist.`);
     const mark=settings.botMarks.get(target)??{};
     const ui=params.ui_meta&&typeof params.ui_meta==='object'&&!Array.isArray(params.ui_meta)?params.ui_meta:null;
     if(ui) for(const [key,value] of Object.entries(ui)) { if(value===null) delete mark[key]; else mark[key]=value; }
     settings.botMarks.set(target,mark);
     if(typeof params.description==='string'&&settings.profiles.has(target)) settings.profiles.get(target).description=params.description;
     return ok({ok:true,name:target,applied:{ui_meta:!!ui},ui_meta:mark,revisions:Object.fromEntries(Object.keys(mark).map(key=>[key,1]))});
    }
    const name=typeof params.profile==='string'?params.profile:'';
    if(!settings.profiles.has(name)) return fail(4064,`Profile '${name}' does not exist.`);
    const screen=settings.screens.get(name)??{}; settings.screens.set(name,screen);
    const status=()=>({profile:name,supported:screen.supported!==false,installed:!screen.missing?.length,missing:screen.missing??[],running:screen.running===true,pid:null,
     display:screen.running?':20':null,socket:null,geometry:'1440x900',install_command:null,browser:null,blocker:screen.missing?.length?`missing: ${screen.missing.join(', ')}`:null,
     memory_available_mb:null,memory_limit_mb:null,placement:'terminal:ssh',image_switch:null,
     lease:lease(),profile_key:`/opt/data/profiles/${name}`});
    // The lease as the Engine shows it (tools/bot_desktop/lease.py public_view): the holder's viewer id only as its hash.
    function lease() { return {holder:screen.holder??'agent',viewer_id:null,viewer_hash:screen.holder==='human'?viewerHash(screen.viewer??'0123456789ab'):null,since:0,epoch:0,reason:null}; }
    const foreign=()=>{ if(minted.has(String(params.viewer_id??''))) return false; fail(5300,'viewer_id was not minted for this connection; call display.observe first'); return true; };
    if(call.method==='display.status') return ok(status());
    if(call.method==='display.start') {
     if(settings.screenStartDelay) await new Promise(resolve=>setTimeout(resolve,settings.screenStartDelay));
     if(screen.missing?.length) return fail(5300,`bot desktop needs ${screen.missing.join(', ')} in the sandbox`);
     if([...settings.screens].some(([other,held])=>other!==name&&held.running)) return fail(5300,'sandbox desktop did not publish its display within 20s:\nXvnc exited during startup');
     screen.running=true;
     return ok(status());
    }
    if(call.method==='display.thumbnail') {
     if(screen.holder==='human') return ok({data_url:null,suppressed:'human_has_control'});
     if(!screen.running) return ok({data_url:null});
     return ok({data_url:settings.screenPictureUrl??`data:image/jpeg;base64,${screenFrame(++settings.screenGrabs).toString('base64')}`});
    }
    if(call.method==='display.observe') {
     if(!screen.running) return fail(5300,'this profile\'s Bot Desktop is not running; call display.start first');
     const viewer=randomUUID().replaceAll('-',''); minted.add(viewer);
     const ticket=randomUUID();
     settings.screenTickets.set(ticket,{profile:name,viewer,expires:Date.now()+30000});
     return ok({ticket,path:'/api/display/ws',viewer_id:viewer,...status()});
    }
    // Last writer wins (lease.acquire): the Engine itself never refuses a take while another viewer holds.
    if(call.method==='display.lease.acquire') {
     if(foreign()) return;
     screen.holder='human'; screen.viewer=String(params.viewer_id);
     return ok({lease:lease()});
    }
    // A release by a viewer that does not hold is ignored; one with no viewer and `force` releases whoever holds.
    if(call.method==='display.lease.release') {
     if(params.viewer_id===undefined||params.viewer_id===null) {
      if(screen.holder==='human'&&!params.force) return fail(5300,'viewer_id required to release another viewer\'s lease (or pass force: true)');
      screen.holder='agent'; screen.viewer=null; return ok({lease:lease()});
     }
     if(foreign()) return;
     if(screen.holder==='human'&&screen.viewer===params.viewer_id) { screen.holder='agent'; screen.viewer=null; }
     return ok({lease:lease()});
    }
    fail(-32601,`unknown method: ${call.method}`);
   });
  });
 });
 // The board's event stream (plugins/kanban/dashboard/plugin_api.py stream_events): opened with a one-use ticket of
 // POST /api/auth/ws-ticket, refused otherwise (the gate closes before accepting, which the client reads as a refused
 // upgrade). It starts at `since`, or at the board's tail when none is sent, and every 300 ms sends the rows after its
 // cursor, at most 200, as {events, cursor}; messages from the client are ignored.
 /** @param {((ws:import('ws').WebSocket)=>void)|null} [opened] a socket the dashboard's gate opened is kept with the dashboard's */
 function boardEvents(request,socket,head,url,opened=null) {
  const ticket=url.searchParams.get('ticket')??''; const expires=settings.socketTickets.get(ticket); settings.socketTickets.delete(ticket);
  if(settings.kanbanStreamDown) { socket.destroy(); return; }
  if(!expires||expires<Date.now()) { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return; }
  sockets.handleUpgrade(request,socket,head,ws=>{
   opened?.(ws);
   settings.kanbanSockets.push(url.pathname+url.search); settings.kanbanStreams++;
   const since=url.searchParams.get('since');
   let cursor=since!==null&&/^\d+$/.test(since)?Number(since):settings.kanban.events.length;
   const tail=setInterval(()=>{
    if(settings.kanbanStreamDown) { ws.terminate(); return; }
    const rows=settings.kanban.events.filter(row=>row.id>cursor).slice(0,200);
    if(rows.length) { cursor=rows[rows.length-1].id; ws.send(JSON.stringify({events:rows,cursor})); }
   },300);
   ws.on('close',()=>{ clearInterval(tail); settings.kanbanStreams--; });
  });
 }
 // The live stream of a Screen (hermes_cli/web_routers/display.py): accepted, then closed with 4401 unless it brings a
 // ticket display.observe minted, unused and under 30 seconds old; with one, raw RFB 3.8 as binary frames from a Screen
 // of 64 by 40 with no password, which answers each full request with one plain picture. Keyboard and pointer messages
 // reach the Screen only from the viewer that holds its lease; the stream also ends when its Screen stops.
 function displayStream(ws,ticket) {
  const held=settings.screenTickets.get(ticket); settings.screenTickets.delete(ticket);
  if(!held||held.expires<Date.now()) { ws.close(4401,'display ticket missing, expired or used'); return; }
  // Read afresh each time: a test may put a new state in place for the profile.
  const screen=()=>settings.screens.get(held.profile)??{};
  if(!screen().running) { ws.close(4001,'Bot Desktop is not running'); return; }
  settings.screenStreams++;
  // The stream ends with its Screen: the Engine's bridge reads the end of Xvnc's socket and closes the viewer's.
  const watch=setInterval(()=>{ if(!screen().running) ws.close(4001,'Bot Desktop is not running'); },200);
  ws.on('close',()=>{ settings.screenStreams--; clearInterval(watch); });
  const width=64, height=40;
  let stage='version', buffer=Buffer.alloc(0);
  const u16=n=>{ const b=Buffer.alloc(2); b.writeUInt16BE(n); return b; }; const u32=n=>{ const b=Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  ws.send(Buffer.from('RFB 003.008\n'));
  const allowed=()=>screen().holder==='human'&&screen().viewer===held.viewer;
  const lengths={0:20,3:10,4:8,5:6};
  ws.on('message',(data,binary)=>{
   if(!binary) { ws.close(1003,'RFB is binary'); return; }
   buffer=Buffer.concat([buffer,Buffer.from(/** @type {Buffer} */(data))]);
   for(;;) {
    if(stage==='version') { if(buffer.length<12) return; buffer=buffer.subarray(12); stage='security'; ws.send(Buffer.from([1,1])); continue; }
    if(stage==='security') { if(buffer.length<1) return; buffer=buffer.subarray(1); stage='init'; ws.send(u32(0)); continue; }
    if(stage==='init') {
     if(buffer.length<1) return; buffer=buffer.subarray(1); stage='ready';
     const name=Buffer.from(`${held.profile}`);
     ws.send(Buffer.concat([u16(width),u16(height),Buffer.from([32,24,0,1]),u16(255),u16(255),u16(255),Buffer.from([16,8,0,0,0,0]),u32(name.length),name]));
     continue;
    }
    if(!buffer.length) return;
    const type=buffer[0];
    let size=lengths[type];
    if(type===2) { if(buffer.length<4) return; size=4+4*buffer.readUInt16BE(2); }
    else if(type===6) { if(buffer.length<8) return; size=8+buffer.readUInt32BE(4); }
    else if(size===undefined) { ws.close(1003,`unknown RFB message ${type}`); return; }
    if(buffer.length<size) return;
    const message=buffer.subarray(0,size); buffer=buffer.subarray(size);
    if(type===3&&message[1]===0) ws.send(Buffer.concat([Buffer.from([0,0]),u16(1),u16(0),u16(0),u16(width),u16(height),u32(0),Buffer.alloc(width*height*4,0x80)]));
    if(type===4&&allowed()) settings.screenInputs.push({profile:held.profile,viewer:held.viewer,kind:'key',down:message[1]===1,key:message.readUInt32BE(4)});
    if(type===5&&allowed()) settings.screenInputs.push({profile:held.profile,viewer:held.viewer,kind:'pointer',mask:message[1],x:message.readUInt16BE(2),y:message.readUInt16BE(4)});
   }
  });
 }
 await new Promise(resolve=>server.listen(port,host,resolve));
 await new Promise(resolve=>management.listen(managementPort,host,resolve));
 const shut=listener=>new Promise(resolve=>{listener.close(resolve);listener.closeAllConnections();});
 // The Engine's own sweep of stale sessions (#1470), as one tick of its housekeeping runs it for every served profile
 // (gateway/run.py _housekeeping_state_db_maintenance, hermes_state_maintenance.py archive_stale_sessions): on a profile
 // whose config has sessions.auto_archive on, every session not archived whose last activity is older than
 // sessions.auto_archive_days (3 when unset) gets the archived mark. A test calls it where the Engine's tick would come.
 const sweepStaleSessions=(now=Date.now()/1000)=>{
  for(const [name,home] of settings.profiles) {
   const sessionsConfig=merge(settings.configDefaults?.sessions??{},home.config?.sessions??{});
   if(sessionsConfig.auto_archive!==true) continue;
   const cutoff=now-Number(sessionsConfig.auto_archive_days??3)*86400;
   for(const [id,session] of settings.sessions) {
    if(session.profile!==name||settings.archivedSessions.has(`${name}:${id}`)) continue;
    const times=session.messages.map(message=>Number(message.timestamp)).filter(Number.isFinite);
    if(Math.max(session.started_at??times[0]??0,...times)<cutoff) settings.archivedSessions.add(`${name}:${id}`);
   }
  }
 };
 return {settings,sweepStaleSessions,address:`http://${host}:${server.address().port}`,managementAddress:`http://${host}:${management.address().port}`,close:async()=>{ try { await payOwed(); } finally { for(const ws of sockets.clients) ws.terminate(); await Promise.all([shut(server),shut(management)]); } }};
}
