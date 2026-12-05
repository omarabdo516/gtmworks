import { randomUUID } from 'node:crypto';

// The Engine's own chat on the management listener's JSON-RPC socket (/api/ws, tui_gateway/ in the pinned v0.23.0), as
// docs/engine-probes/conversation-socket.md recorded it (#1313) and as Hermes Desktop's chat drives it: the wire the
// fake Engine speaks once a socket opened with the Engine key asks for a chat method (#1462). It is the fake's, for tests
// only: gtmworks's own code reaches it through lib/engine/transport.mjs's engineSocket, never through this file.
//
// A turn plays the probe's own fake model (docs/engine-probes/engine-stack/fake-model.mjs): the person's text is read
// line by line, `CALL <tool> <json>` calls that tool, `REPLY <text>` is the answer (default "fake reply"), and `DELAY` holds
// the turn's first model call. The probe held it for that many seconds; here it is held until the test releases it
// (`release(live id)`), is steered or stopped, so no test waits a fixed time. Its answers and its stored rows are the ones
// the probe's lines print; where a part was read in the Engine's code and not run by the probe, its comment says so.

// The requests a client that answers them is told the Engine may send (the probe's line 1.3).
const serverRequests=['approval','clarify','display.install.sudo','preview.act','preview.read','secret','setup_beat','sudo',
 'terminal.read','theme.apply','theme.pick','tour','vault.code','vault.save_login','vault.unlock_prompt','window.read'];
// The plugin gate's refusals of an action, worded as tools/approval.py's _ACTION_GATE words them (lines 4.4 and 4.7).
const stopAction=' The user has NOT consented to this action. Do NOT retry it, do NOT rephrase it, and do NOT attempt the same outcome via a different path.';
const approvalDenied=`BLOCKED: Action denied by user.${stopAction}`;
const approvalWithdrawn=`BLOCKED: Action approval was withdrawn before the user answered (the attached client cannot answer approval requests (update the Hermes app)).${stopAction}`;
// Read in code, not run: an approval nobody answers within its time limit (approvals.timeout, 300 s by default).
const approvalTimedOut=`BLOCKED: Action timed out without user response.${stopAction} Silence is not consent.`;
// A turn stopped before any step leaves this row (line 2.6, docs/engine-probes/stopped-turn.md).
const failedTurnText='Your request was not processed. Send it again if you still want me to carry it out.';
// The seventeen fields of a session's usage (lines 1.9 and 6.1).
const usageFields=['model','input','output','reasoning','prompt','completion','total','calls','context_used','context_max','context_percent',
 'context_source','context_estimated','compressions','avg_latency_s','avg_tps','active_subagents'];
// The pinned Engine's commands the probe and spec #1460 name. The probe recorded the catalogue's size (138 pairs, 110 for
// "/"), not its names or words, so this list holds only the names known and no description; the commands gate's ticket
// extends the probe to record the whole catalogue, and this list with it.
const knownCommands=['help','steer','undo','retry','queue','bg','btw','agents','plan','moa','bundles','suggestions','blueprint',
 'whoami','pause','skills','memory','cron','yolo','approvals','model','reasoning','fast','tools','plugins','reload-mcp','update',
 'restart','import','export','snapshot','debug','topup','subscription','login','quit','rollback','review','pet','hatch','battery'];

// The Engine's own requests are numbered srq-<12 hex> (server_requests.py), never like a client's integer ids.
const requestPrefix='srq-';
const hex=length=>randomUUID().replaceAll('-','').slice(0,length);
// A tool's answer as the Engine stores it: Python's json.dumps, a space after each colon and comma.
function pythonJson(value) {
 if(Array.isArray(value)) return `[${value.map(pythonJson).join(', ')}]`;
 if(value&&typeof value==='object') return `{${Object.entries(value).map(([key,item])=>`${JSON.stringify(key)}: ${pythonJson(item)}`).join(', ')}}`;
 return JSON.stringify(value??null);
}
// Hermes's labels of a call (#1329; v0.23.0 tools/tool_labels.py labels_for_call, ToolLabel.as_payload), sent as `labels`
// on its Step events: a built-in tool called directly has none; a tool a test gives a `label` (a connected app's) its
// label; the bridge's tool_call one for each call it carries, in order, a built-in tool's its name in words as Hermes's
// app_title words a tool with no verb.
const titled=name=>name.split(/[-_\s]+/).filter(Boolean).map(word=>word[0].toUpperCase()+word.slice(1)).join(' ');
const labelPayload=({kind='tool',app,action='',name,preview=''})=>({kind,app,action,emoji:'⚡',text:action?`${app} · ${action}`:app,name,preview});
export function labelsOf(tools,name,args) {
 if(name==='tool_search') { const queries=typeof args?.queries==='string'?[args.queries]:args?.queries; return [labelPayload({app:'Searching tools',action:Array.isArray(queries)?String(queries.find(query=>String(query??'').trim())??''):'',name})]; }
 if(name==='tool_describe') { const names=typeof args?.names==='string'?[args.names]:args?.names; const count=Array.isArray(names)?names.length:0; return [labelPayload({app:'Reading tool details',action:`${count} tool${count===1?'':'s'}`,name})]; }
 if(name!=='tool_call') { const label=labelOf(tools,name,args); return label?[label]:[]; }
 return (Array.isArray(args?.calls)?args.calls:[args]).map(entry=>{
  const inner=typeof entry?.name==='string'?entry.name:'';
  return labelOf(tools,inner,entry?.arguments)??labelPayload({app:titled(inner)||'Unnamed call',name:inner,preview:typeof entry?.arguments?.preview==='string'?entry.arguments.preview:''});
 });
}
// A connected app's call (connectors__<app>__<action>) is labelled by its name; a tool a test gives a `label` by it.
function labelOf(tools,name,args) {
 const given=tools.get(name)?.label?.(args); if(given) return labelPayload({...given,name});
 const connector=/^connectors__([a-z0-9-]+)__(\w+)$/.exec(name);
 return connector?labelPayload({kind:'connector',app:titled(connector[1]),action:connector[2].replaceAll('_',' '),name,preview:typeof args?.preview==='string'?args.preview:''}):null;
}
// The fake model's reading of a turn's text (engine-stack/fake-model.mjs).
function planOf(text) {
 const lines=String(text).split('\n');
 const calls=lines.filter(line=>line.startsWith('CALL ')).map(line=>{
  const rest=line.slice(5); const space=rest.indexOf(' ');
  const name=space<0?rest:rest.slice(0,space);
  let args={}; try { args=space<0?{}:JSON.parse(rest.slice(space+1)); } catch { args={}; }
  // Hermes's tool_call runs the tool it names (the probe calls its guarded tool through it); one that carries `calls[]`
  // stays the bridge's own call, whose Step events and session row name tool_call (#1329).
  return name==='tool_call'&&!Array.isArray(args?.calls)&&typeof args?.name==='string'?{name:args.name,args:args.arguments??{}}:{name,args};
 });
 return {held:lines.some(line=>line.startsWith('DELAY ')),calls,reply:lines.find(line=>line.startsWith('REPLY '))?.slice(6)||'fake reply'};
}

/**
 * The chat half of the fake Engine's /api/ws.
 * @param {any} settings the fake's settings: `sessions` (the profiles' session store), `profiles`
 * @param {{skillsOf:(profile:string)=>string[],modelOf:(profile:string)=>string,hasProfile:(profile:string)=>boolean}} engine
 */
export function chatSocket(settings,engine) {
 const state={
  // Every live session the socket made or resumed, by its live id, and the stored ids the socket made (a Run on one is
  // refused 409, line 7.4).
  live:/** @type {Map<string,any>} */(new Map()),made:/** @type {Set<string>} */(new Set()),
  // The open sockets opened with the Engine key, and those that said they answer the Engine's requests.
  sockets:/** @type {Set<import('ws').WebSocket>} */(new Set()),answering:/** @type {WeakSet<object>} */(new WeakSet()),
  // A turn's first model call held by `DELAY`, by live id, until `release`.
  held:/** @type {Map<string,()=>void>} */(new Map()),
  // Tools a test gives the Engine (`skills_list` is its own): name → {approval?: (args)=>{command,description,pattern_key},
  // run:(args,{stored,live})=>answer}. An approval-asking tool stands for a plugin's pre_tool_call hook (line 4.1).
  // `label`: Hermes's label of a call to it, as a connected app's is (#1329): {kind, app, action, preview}.
  tools:/** @type {Map<string,{approval?:(args:any)=>{command:string,description:string,pattern_key:string},label?:(args:any)=>any,run:(args:any,session:{stored:string,live:string})=>any}>} */(new Map()),
  commands:[...knownCommands],
  // How long an approval waits (approvals.timeout); a test shortens it.
  approvalTimeout:300000,
  // The next prompt.submit is taken, and its socket dropped before it is answered (a lost answer).
  dropOnSubmit:false,
  epoch:hex(12),rows:0,
  release:(/** @type {string} */ live)=>{ const go=state.held.get(live); state.held.delete(live); go?.(); return !!go; },
  // Run once before the next session.events.since is answered, with the live session it asks for: a test begins a turn
  // there, as a turn the Engine began while a socket that came back was still asking what it missed.
  beforeReplay:/** @type {((chat:any)=>void)|null} */(null),
  // The next this many session.events.since are refused, after beforeReplay runs: a test fails a catch-up.
  failReplay:0,
  // Awaited before the next session.create is answered: a test holds the Engine making a session while a page reads.
  beforeCreate:/** @type {Promise<unknown>|null} */(null),
  // A turn begun on a live session from outside the socket, as the Engine's own queue or another client would.
  begin:(/** @type {any} */ chat,/** @type {string} */ text)=>{ push(chat,{role:'user',content:text}); void play(chat,text); },
 };
 const at=()=>Date.now()/1000;
 const open=ws=>ws&&ws.readyState===1;
 const store=chat=>settings.sessions.get(chat.stored);
 // The session's usage in its seventeen fields, counted from the model calls its turns made.
 const usageOf=chat=>{
  const used=chat.calls*1200;
  const counted={model:chat.model,input:used,output:chat.calls*12,reasoning:0,prompt:used,completion:chat.calls*12,total:used+chat.calls*12,calls:chat.calls,
   context_used:used,context_max:200000,context_percent:Math.round(used/2000),context_source:'estimate',context_estimated:true,compressions:0,
   avg_latency_s:0,avg_tps:0,active_subagents:0};
  return Object.fromEntries(usageFields.map(field=>[field,counted[field]]));
 };
 const infoOf=chat=>({model:chat.model,provider:'custom',tools:{},skills:{},lazy:true,desktop_contract:8,profile_name:chat.profile,running:chat.running});
 // An event of a live session: numbered, kept for session.events.since, and written to the socket it is bound to, if any.
 const emit=(chat,type,payload)=>{
  const params={type,session_id:chat.live,...(payload!==undefined?{payload}:{}),seq:++chat.seq};
  chat.ring.push(params);
  if(open(chat.socket)) chat.socket.send(JSON.stringify({jsonrpc:'2.0',method:'event',params}));
 };
 // An event of no session (sessions.changed and the like) reaches every open socket (line 1.7).
 const broadcast=(type,payload)=>{
  for(const ws of state.sockets) if(open(ws)) ws.send(JSON.stringify({jsonrpc:'2.0',method:'event',params:{type,session_id:'',payload}}));
 };
 const wire=message=>({role:message.role,text:typeof message.content==='string'?message.content:'',timestamp:message.timestamp,row_id:message.row_id??null});
 const history=chat=>(store(chat)?.messages??[]).filter(message=>['user','assistant'].includes(message.role)&&message.content).map(wire);
 // The stored row carries its number as the Engine's session messages do (`id`), and the socket's history (`row_id`).
 const push=(chat,row)=>{ const rowId=++state.rows; store(chat)?.messages.push({...row,id:rowId,row_id:rowId,timestamp:at()}); return rowId; };
  const liveChat=(stored,profile)=>{
  const chat={live:hex(8),stored,profile,model:store({stored})?.model??engine.modelOf(profile),seq:0,ring:[],running:false,socket:null,
   steers:[],queue:[],calls:0,titled:false,pending:new Map(),allowed:new Set(),interrupted:false};
  state.live.set(chat.live,chat);
  return chat;
 };

 // The Engine's request to the client (an approval, a clarify): sent to the session's socket when it answers requests,
 // kept open (open_requests) while no socket is attached, and settled by the client's reply, by the method that answers
 // it, by its time limit or by a stop. A socket attached that never said it answers is not asked: the request is
 // withdrawn at once (line 4.7).
 function ask(chat,method,params,{timeout}={}) {
  const id=`${requestPrefix}${hex(12)}`;
  const frame={jsonrpc:'2.0',id,method,params:{session_id:chat.live,...params}};
  if(open(chat.socket)&&!state.answering.has(chat.socket)) return Promise.resolve({withdrawn:true});
  return new Promise(resolve=>{
   // Unreferenced: a request left open when a test ends never keeps the test's process alive.
   const timer=timeout?setTimeout(()=>settle({timedOut:true},'timeout'),timeout).unref():null;
   const settle=(outcome,reason)=>{
    if(!chat.pending.has(id)) return;
    chat.pending.delete(id); if(timer) clearTimeout(timer);
    // Withdrawn by any way but the reply to its own frame, the request is cancelled on the wire (server_requests.py).
    if(reason) emit(chat,'request.cancel',{id,method,reason});
    resolve(outcome);
   };
   chat.pending.set(id,{frame,settle});
   if(open(chat.socket)) chat.socket.send(JSON.stringify(frame));
  });
 }
 const findRequest=id=>{ for(const chat of state.live.values()) { const found=chat.pending.get(id); if(found) return found; } return null; };

 // One tool call of a turn, with the approval its gate asks first. Answers {answer} or {stopped}.
 async function runTool(chat,name,args) {
  // The bridge runs each call it carries; one answers with that call's own answer, several with each in order.
  if(name==='tool_call'&&Array.isArray(args?.calls)) {
   const answers=[];
   for(const entry of args.calls) { const ran=await runTool(chat,String(entry?.name??''),entry?.arguments??{}); if(ran.stopped) return ran; answers.push(ran.answer); }
   return {answer:answers.length===1?answers[0]:{results:answers.map((response,index)=>response?.error?{index,error:response.error}:{index,response})}};
  }
  if(name==='skills_list') { const skills=engine.skillsOf(chat.profile); return {answer:{success:true,skills:skills.map(skill=>({name:skill})),count:skills.length}}; }
  if(name==='clarify') {
   const qid=hex(8); const question=String(args.question??''); const choices=Array.isArray(args.choices)?args.choices:[];
   const got=await ask(chat,'clarify',{questions:[{qid,question,choices,multi_select:args.multi_select===true}]});
   if(chat.interrupted) return {stopped:true};
   const said=got?.answers?.[qid]??null;
   return {answer:{responses:[{question,choices_offered:choices,status:said===null?'unanswered':'answered',user_response:said}],outcome:said===null?(got?.withdrawn?'undelivered':'timeout'):'submitted'}};
  }
  const tool=state.tools.get(name);
  if(!tool) return {answer:{success:true}};
  const gate=tool.approval?.(args);
  if(gate&&!chat.allowed.has(gate.pattern_key)) {
   const got=await ask(chat,'approval',{request_id:hex(16),command:gate.command,description:gate.description,pattern_key:gate.pattern_key,
    pattern_keys:[gate.pattern_key],allow_session:true,allow_permanent:true,choices:['once','session','always','deny'],timeout_s:Math.round(state.approvalTimeout/1000)},{timeout:state.approvalTimeout});
   if(chat.interrupted) return {stopped:true};
   if(got.withdrawn) return {answer:{error:approvalWithdrawn}};
   if(got.timedOut) return {answer:{error:approvalTimedOut}};
   const choice=String(got.choice??'deny');
   if(!['once','session','always'].includes(choice)) return {answer:{error:approvalDenied}};
   if(choice==='session') chat.allowed.add(gate.pattern_key);
  }
  return {answer:tool.run(args,{stored:chat.stored,live:chat.live})};
 }

 // A turn, as the pinned Engine plays one (line 1.6): session.info, message.start, the held model call, a status line,
 // each tool's events and rows, the session's usage after a model call that called a tool, the reply in deltas and
 // message.complete, then the title of a new session and its info. A steer waiting when a tool ends is put after the tool's
 // answer as a row of its own and the turn ends answering it (2.1–2.3); one with no tool left to follow is the next turn
 // (2.4); a send while the turn runs waits for it (read in code: the busy queue). A stop ends it with an empty
 // message.complete (2.5) and the row a stopped turn leaves (2.6).
 async function play(chat,text) {
  chat.running=true; chat.interrupted=false;
  const plan=planOf(text);
  emit(chat,'session.info',infoOf(chat));
  emit(chat,'message.start',{turn_id:hex(12)});
  if(plan.held) await new Promise(resolve=>{ state.held.set(chat.live,resolve); chat.unhold=resolve; });
  chat.unhold=null;
  let reply=plan.reply; let stepped=0;
  if(!chat.interrupted) {
   emit(chat,'thinking.delta',{text:'thinking…'});
   for(const call of plan.calls) {
    const id=`call_${hex(12)}`; const started=Date.now();
    emit(chat,'tool.generating',{name:call.name});
    const labels=labelsOf(state.tools,call.name,call.args);
    emit(chat,'tool.start',{tool_id:id,name:call.name,context:call.args?.context??'',...(labels.length?{labels}:{}),args:call.args});
    push(chat,{role:'assistant',content:'',tool_calls:[{id,type:'function',function:{name:call.name,arguments:JSON.stringify(call.args)}}],finish_reason:'tool_calls'});
    const ran=await runTool(chat,call.name,call.args);
    if(ran.stopped) break;
    stepped++; chat.calls++;
    push(chat,{role:'tool',tool_call_id:id,tool_name:call.name,content:pythonJson(ran.answer)});
    emit(chat,'tool.complete',{tool_id:id,name:call.name,args:call.args,...(labels.length?{labels}:{}),duration_s:(Date.now()-started)/1000,result:ran.answer});
    emit(chat,'session.usage',{usage:usageOf(chat)});
    const steer=chat.steers.shift();
    if(steer!==undefined) { push(chat,{role:'user',content:steer,display_kind:'steer'}); reply=planOf(steer).reply; break; }
   }
  }
  state.held.delete(chat.live);
  if(chat.interrupted) {
   push(chat,stepped?{role:'assistant',content:'Operation interrupted: waiting for model response (0.4s elapsed).',display_metadata:{interrupted:true}}:{role:'assistant',content:failedTurnText,display_kind:'failed_turn'});
   emit(chat,'message.complete',{text:'',usage:usageOf(chat),status:'interrupted'});
  } else {
   for(const word of reply.match(/\S+\s*/g)??[reply]) emit(chat,'message.delta',{text:word});
   push(chat,{role:'assistant',content:reply,finish_reason:'stop'});
   emit(chat,'message.complete',{text:reply,usage:usageOf(chat),status:'complete'});
   if(!chat.titled) { chat.titled=true; emit(chat,'session.title',{session_id:chat.stored,title:reply.slice(0,40)}); }
  }
  chat.running=false; chat.interrupted=false;
  emit(chat,'session.info',infoOf(chat));
  const next=chat.steers.shift()??chat.queue.shift();
  if(next!==undefined) { push(chat,{role:'user',content:next}); return play(chat,next); }
 }

 // One call on a socket opened with the Engine key. Answers false when the method is not the chat's, for the Screen's
 // and the Bots editor's methods beside it.
 async function call(ws,method,params,ok,fail) {
  const chatOf=()=>{ const chat=state.live.get(String(params.session_id??'')); if(!chat) fail(4001,'session not found'); return chat; };
  switch(method) {
  case 'client.capabilities':
   if(params.server_requests===true) state.answering.add(ws); else state.answering.delete(ws);
   return ok({server_requests:params.server_requests===true?serverRequests:[]}),true;
  case 'session.create': {
   const holding=state.beforeCreate; state.beforeCreate=null;
   if(holding) await holding;
   const profile=typeof params.profile==='string'&&params.profile?params.profile:'default';
   if(!engine.hasProfile(profile)) return fail(4064,`Profile '${profile}' does not exist.`),true;
   const now=new Date(); const pad=n=>String(n).padStart(2,'0');
   const stored=`${now.getUTCFullYear()}${pad(now.getUTCMonth()+1)}${pad(now.getUTCDate())}_${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}_${hex(6)}`;
   settings.sessions.set(stored,{profile,messages:[],started_at:at(),source:'tui',model:engine.modelOf(profile)});
   state.made.add(stored);
   const chat=liveChat(stored,profile); chat.socket=ws;
   ok({session_id:chat.live,stored_session_id:stored,message_count:0,messages:[],info:infoOf(chat)});
   broadcast('sessions.changed',{reason:'created',session_id:stored});
   return true;
  }
  // By the stored id: the live session the Engine still holds, the same live id, now bound to this socket (8.1), or a
  // new live session of a stored one, a Run's included (7.6), whose row the Engine marks with a session_meta row.
  case 'session.resume': {
   const stored=String(params.session_id??'');
   if(!stored) return fail(4006,'session_id required'),true;
   const found=settings.sessions.get(stored); const profile=typeof params.profile==='string'&&params.profile?params.profile:'default';
   if(!found||found.profile!==profile) return fail(4007,'session not found'),true;
   let chat=[...state.live.values()].find(each=>each.stored===stored);
   if(!chat) { chat=liveChat(stored,profile); chat.titled=found.messages.length>0; if(!state.made.has(stored)) push(chat,{role:'session_meta',content:''}); }
   chat.socket=ws;
   const messages=history(chat);
   return ok({session_id:chat.live,stored_session_id:stored,message_count:messages.length,messages,info:infoOf(chat)}),true;
  }
  case 'prompt.submit': {
   const chat=chatOf(); if(!chat) return true;
   const text=typeof params.text==='string'?params.text:'';
   chat.socket=ws;
   if(chat.running) { chat.queue.push(text); return ok({status:'queued'}),true; }
   const userRowId=push(chat,{role:'user',content:text});
   if(state.dropOnSubmit) { state.dropOnSubmit=false; ws.terminate(); void play(chat,text); return true; }
   ok({status:'streaming',user_row_id:userRowId});
   void play(chat,text);
   return true;
  }
  case 'session.steer': {
   const text=typeof params.text==='string'?params.text.trim():'';
   if(!text) return fail(4002,'text is required'),true;
   const chat=chatOf(); if(!chat) return true;
   if(!chat.running) return ok({status:'rejected',text}),true;
   chat.steers.push(text);
   return ok({status:'queued',text}),true;
  }
  case 'session.interrupt': {
   const chat=chatOf(); if(!chat) return true;
   // The pinned Engine drops the messages queued behind the turn with it (`_interrupt_session_turn`,
   // tui_gateway/session_lifecycle.py: queued_prompt and queued_prompts are cleared on every interrupt).
   chat.queue=[];
   if(chat.running) {
    chat.interrupted=true; chat.steers=[];
    chat.unhold?.();
    for(const pending of [...chat.pending.values()]) pending.settle({cancelled:true},'interrupted');
   }
   return ok({status:'interrupted'}),true;
  }
  case 'approval.pending': {
   const chat=chatOf(); if(!chat) return true;
   // Each as the Engine's queue keeps it: the request's fields but its session and choices.
   const approvals=[...chat.pending.values()].filter(pending=>pending.frame.method==='approval').map(({frame})=>
    Object.fromEntries(Object.entries(frame.params).filter(([field])=>!['session_id','choices'].includes(field))));
   return ok({approvals}),true;
  }
  case 'approval.respond': {
   const chat=chatOf(); if(!chat) return true;
   const waiting=[...chat.pending.values()].filter(pending=>pending.frame.method==='approval'&&(!params.request_id||pending.frame.params.request_id===params.request_id));
   const chosen=params.all===true?waiting:waiting.slice(0,1);
   for(const pending of chosen) pending.settle({choice:String(params.choice??'deny')},'resolved');
   return ok({resolved:chosen.length}),true;
  }
  // Read in code, not run: an open request answered by a client that did not receive its frame.
  case 'request.answer': {
   const found=findRequest(String(params.id??''));
   if(!params.result||typeof params.result!=='object') return fail(4002,'id and an object result required'),true;
   if(!found) return ok({status:'expired'}),true;
   found.settle(params.result,'resolved');
   return ok({status:'ok'}),true;
  }
  case 'session.events.since': {
   const live=String(params.session_id??''); const lastSeen=Number(params.last_seen??0);
   if(!Number.isInteger(lastSeen)) return fail(-32602,'invalid params: last_seen must be an integer'),true;
   const chat=state.live.get(live);
   const hook=state.beforeReplay; state.beforeReplay=null;
   if(hook&&chat) hook(chat);
   if(state.failReplay>0) { state.failReplay--; return fail(-32603,'replay failed'),true; }
   const events=(chat?.ring??[]).filter(event=>event.seq>lastSeen).map(event=>structuredClone(event));
   return ok({events,latest_seq:chat?.seq??0,truncated:false,count:events.length,epoch:state.epoch,open_requests:chat?[...chat.pending.values()].map(pending=>pending.frame):[]}),true;
  }
  case 'session.usage': {
   const chat=chatOf(); if(!chat) return true;
   return ok(usageOf(chat)),true;
  }
  case 'session.history': {
   const chat=chatOf(); if(!chat) return true;
   const messages=history(chat);
   return ok({count:messages.length,messages}),true;
  }
  case 'commands.catalog': {
   const chat=chatOf(); if(!chat) return true;
   const pairs=state.commands.map(name=>[`/${name}`,'']);
   const skills=engine.skillsOf(chat.profile).map(name=>[`/${name}`,'']);
   return ok({pairs,sub:{},canon:{},commands:pairs.map(([name])=>name),categories:[{name:'Commands',pairs}],skills,skill_count:skills.length,
    warning:'',plugin_discovery_error:null,plugin_commands:[]}),true;
  }
  // "/" alone completes the commands only; a word after it completes the commands and the Skills it begins (5.2, 5.4).
  case 'complete.slash': {
   const text=typeof params.text==='string'?params.text:'';
   const chat=state.live.get(String(params.session_id??''));
   const word=text.startsWith('/')?text.slice(1):null;
   if(word===null) return ok({items:[]}),true;
   const item=(name,kind)=>({text:`/${name}`,display:`/${name}`,meta:'',kind});
   const items=[...state.commands.filter(name=>name.startsWith(word)).map(name=>item(name,'command')),
    ...(word&&chat?engine.skillsOf(chat.profile).filter(name=>name.startsWith(word)).map(name=>item(name,'skill')):[])];
   return ok({items}),true;
  }
  // /help lists the commands (5.3); a Skill is refused here, sent with command.dispatch (5.5). The probe ran no other.
  case 'slash.exec': {
   const chat=chatOf(); if(!chat) return true;
   const name=String(params.command??'').replace(/^\//,'').split(/\s/)[0];
   if(engine.skillsOf(chat.profile).includes(name)&&!state.commands.includes(name)) return fail(4018,`skill command: use command.dispatch for /${name}`),true;
   if(name==='help') return ok({output:`Available Commands\n${state.commands.map(each=>`/${each}`).join('\n')}`}),true;
   return ok({output:''}),true;
  }
  // The pinned Engine lacks these (line 9.1).
  case 'session.model': case 'session.rewind':
   return fail(-32601,`unknown method: ${method} — not available on this Hermes backend`),true;
  default:
   return false;
  }
 }

 return {
  state,
  // A socket opened with the Engine key: it answers no request until it says so, and its live sessions stay with the
  // Engine, their turns running on, when it closes (section 8).
  opened(ws) {
   state.sockets.add(ws);
   ws.on('close',()=>{ state.sockets.delete(ws); for(const chat of state.live.values()) if(chat.socket===ws) chat.socket=null; });
  },
  call,
  // A frame that is the client's answer to one of the Engine's requests (by its srq- id): its result settles it, and an
  // error (a client with no handler) withdraws it. Answers false for any other frame.
  answered(frame) {
   if(typeof frame?.id!=='string'||frame.method!==undefined||!frame.id.startsWith(requestPrefix)) return false;
   const found=findRequest(frame.id);
   if(found) found.settle(frame.error?{withdrawn:true}:frame.result&&typeof frame.result==='object'?frame.result:{},null);
   return true;
  },
 };
}
