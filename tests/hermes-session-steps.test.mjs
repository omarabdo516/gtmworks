import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeHermes } from './fake-hermes.mjs';
import { hermesEngine as engineFor } from '../lib/engine/contract.mjs';

// #346 on the fake Engine server, which serves a session's messages as the pinned release's management listener does
// (hermes_cli/web_routers/sessions.py get_session_messages): a Run's steps are read from the session, never kept.
const profile='co-steps';
const connection=(/** @type {Awaited<ReturnType<typeof fakeHermes>>} */ fake)=>({address:fake.address,managementAddress:fake.managementAddress,profile,key:fake.settings.key});
const call=(/** @type {string} */ id,/** @type {string} */ name,/** @type {object} */ args)=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}});
const user=(/** @type {number} */ timestamp,/** @type {string} */ content)=>({role:'user',content,timestamp});
const asked=(/** @type {number} */ timestamp,/** @type {any[]} */ calls)=>({role:'assistant',content:'',tool_calls:calls,timestamp});
const result=(/** @type {number} */ timestamp,/** @type {string} */ id,/** @type {string} */ name,/** @type {unknown} */ content)=>({role:'tool',tool_call_id:id,tool_name:name,content:typeof content==='string'?content:JSON.stringify(content),timestamp});
const replied=(/** @type {number} */ timestamp,/** @type {string} */ content)=>({role:'assistant',content,timestamp});

test('a session\'s turns are read from Hermes: each turn\'s tool calls in order, how each ended, and the turn\'s length',async()=>{
 const fake=await fakeHermes();
 try {
  fake.settings.sessions.set('session-1',{profile,messages:[
   user(1000,'Plan the ads'),
   asked(1002,[call('call_1','web_search',{query:'accounting courses Cairo'}),call('call_2','read_file',{path:'campaigns.csv'})]),
   result(1005,'call_1','web_search',{results:[]}),
   result(1006,'call_2','read_file',{success:false,error:'not found'}),
   asked(1007,[call('call_3','terminal',{command:'ls'})]),
   replied(1041.4,'Here is the plan.'),
   user(2000,'And the budget?'),
   replied(2003,'15,000 a month.')],input_tokens:29000,output_tokens:32});
  const read=await engineFor(connection(fake)).session('session-1');
  assert.deepEqual(read,{state:'found',turns:[
   {at:1000,seconds:41,steps:[{tool:'web_search',preview:'accounting courses Cairo',state:'done'},{tool:'read_file',preview:'campaigns.csv',state:'failed'},{tool:'terminal',preview:'ls',state:'started'}]},
   {at:2000,seconds:3,steps:[]}],usage:{input:29000,output:32}});
  assert.ok(fake.settings.managementRequests.some(request=>request.path?.startsWith(`/api/sessions/session-1/messages?profile=${profile}`)),'read from the profile the conversation runs on');
 } finally { await fake.close(); }
});

test('a tool the Engine could not run because the work sandbox is not running is one failed step that says sandbox',async()=>{
 const fake=await fakeHermes();
 try {
  fake.settings.sessions.set('session-down',{profile,messages:[
   user(1000,'Trim the video'),
   asked(1002,[call('call_1','terminal',{command:'ffmpeg -version'})]),
   // What the pinned Engine answers when its ssh backend cannot reach the sandbox (tools/terminal_tool.py
   // _degraded_result): a structured degraded result, not a command that merely failed.
   result(1005,'call_1','terminal',{output:'',exit_code:-1,status:'degraded',reason:'SSH connection failed',retry_hint:'Check that sandbox is up.',error:'Terminal backend degraded: SSH connection failed'}),
   replied(1010,'I could not run that.')]});
  const read=await engineFor(connection(fake)).session('session-down');
  assert.deepEqual(read.turns?.[0].steps,[{tool:'terminal',preview:'ffmpeg -version',state:'failed',sandbox:true}]);
 } finally { await fake.close(); }
});

test('a session Hermes does not know is missing, a refused key refused, an Engine that cannot be asked unreachable',async()=>{
 const fake=await fakeHermes();
 try {
  fake.settings.sessions.set('elsewhere',{profile:'co-other',messages:[user(1,'hi')]});
  assert.deepEqual(await engineFor(connection(fake)).session('unknown'),{state:'missing',turns:null,usage:null});
  assert.deepEqual(await engineFor(connection(fake)).session('elsewhere'),{state:'missing',turns:null,usage:null},'another profile\'s session is not this one\'s');
  assert.deepEqual(await engineFor({...connection(fake),key:'wrong'}).session('session-1'),{state:'refused',turns:null,usage:null});
  assert.deepEqual(await engineFor({...connection(fake),address:'http://8.8.8.8:1',managementAddress:'http://8.8.8.8:2'}).session('session-1'),{state:'unreachable',turns:null,usage:null},'an address that is not allowed is never called');
  assert.deepEqual(await engineFor(connection(fake)).session('../profiles'),{state:'missing',turns:null,usage:null},'no id that is not a session id is sent');
 } finally { await fake.close(); }
});

test('a preview that holds a path, looks like a key or names the Engine is dropped, and a tool that names the Engine is no step',async()=>{
 const fake=await fakeHermes();
 try {
  const previews=['/etc/app/.env','~/notes.md','api_key=abcd1234efgh','sk-abcdefghijklmnopqrstuvwxyz123456','ask Hermes for the plan','https://rslearning.com/courses/accounting',' best  audiences\nfor   ads '];
  fake.settings.sessions.set('session-2',{profile,messages:[user(10,'Go'),
   asked(11,[...previews.map((query,index)=>call(`call_${index}`,'web_search',{query})),call('call_engine','hermes_memory',{query:'x'}),call('call_bad','read file',{path:'x'}),call('call_none','todo',{items:[1]})]),
   replied(12,'Done')]});
  const read=await engineFor(connection(fake)).session('session-2');
  assert.deepEqual(read.turns?.[0].steps.map(step=>[step.tool,step.preview]),[...previews.slice(0,5).map(()=>['web_search',null]),['web_search','https://rslearning.com/courses/accounting'],['web_search','best audiences for ads'],['todo',null]]);
 } finally { await fake.close(); }
});

test('a long session is read page by page, oldest first',async()=>{
 const fake=await fakeHermes();
 try {
  const messages=[user(1,'Go'),...Array.from({length:600},(_,index)=>asked(2+index,[call(`call_${index}`,'web_search',{query:`q${index}`})])),replied(700,'Done')];
  fake.settings.sessions.set('session-3',{profile,messages});
  const read=await engineFor(connection(fake)).session('session-3');
  assert.equal(read.turns?.[0].steps.length,600);
  assert.equal(read.turns?.[0].steps.at(-1)?.preview,'q599');
 } finally { await fake.close(); }
});

// #347: the session's token use is Hermes's own (the session's input_tokens and output_tokens, get_session_detail);
// gtmworks keeps none. A session whose totals cannot be read has unknown usage, never zero.
test('a session\'s token use is read from Hermes with its turns, and unknown when Hermes reports none',async()=>{
 const fake=await fakeHermes();
 try {
  fake.settings.sessions.set('session-4',{profile,messages:[user(1,'Go'),replied(2,'Done')],input_tokens:1200,output_tokens:34});
  assert.deepEqual((await engineFor(connection(fake)).session('session-4')).usage,{input:1200,output:34});
  assert.ok(fake.settings.managementRequests.some(request=>request.path===`/api/sessions/session-4?profile=${profile}`),'read from the profile the conversation runs on');
  fake.settings.sessions.set('session-5',{profile,messages:[user(1,'Go')],input_tokens:'many',output_tokens:-1});
  assert.deepEqual(await engineFor(connection(fake)).session('session-5'),{state:'found',turns:[{at:1,seconds:0,steps:[]}],usage:null});
 } finally { await fake.close(); }
});

// #205: a Routine the Agent made in the turn, through the Engine's scheduling tool (v0.23.0 tools/cronjob_tools.py,
// registered as cronjob_manage). Only a create whose result names the job made carries it; a list, a failed create and
// a create still running carry none.
test('a turn\'s create through the scheduling tool carries the Routine it made, its name and schedule as the Engine shows them',async()=>{
 const fake=await fakeHermes();
 try {
  fake.settings.sessions.set('session-r',{profile,messages:[
   user(1000,'Send me the leads summary every day at 9'),
   asked(1001,[call('c1','cronjob_manage',{action:'list'}),call('c2','cronjob_manage',{action:'create',name:'Leads summary',schedule:'0 9 * * *',prompt:'Send the leads summary'})]),
   result(1002,'c1','cronjob_manage',{success:true,count:0,jobs:[]}),
   result(1003,'c2','cronjob_manage',{success:true,job_id:'a1b2c3d4e5f6',name:'Leads summary',schedule:'0 9 * * *',next_run_at:'2026-11-22T09:00:00+02:00'}),
   asked(1004,[call('c3','cronjob_manage',{action:'create',name:'Broken',schedule:'whenever',prompt:'x'}),call('c4','cronjob_manage',{action:'create',name:'Later',schedule:'every 30m',prompt:'y'})]),
   result(1005,'c3','cronjob_manage',{success:false,error:'Invalid schedule'}),
   replied(1006,'Done.')]});
  const read=await engineFor(connection(fake)).session('session-r');
  assert.deepEqual(read.turns[0].steps.map(step=>step.routine??null),[null,{name:'Leads summary',schedule:'0 9 * * *'},null,null]);
 } finally { await fake.close(); }
});

// #1135 (spec #1124): the main Agent's give tool and make tool, called through the Engine's tool search, answer which
// Apps they gave and which wait for a sign-in; each waiting App is carried with the profile it was given to, for the
// Conversation to offer the sign-in. A refusal, a working App and a key's name carry none.
test('a turn\'s give or make call carries the Apps that wait for a sign-in, with the profile each was given to',async()=>{
 const fake=await fakeHermes();
 try {
  fake.settings.sessions.set('session-g',{profile,messages:[
   user(1000,'Give the Analyst the Apps you have'),
   asked(1001,[call('g1','tool_call',{name:'gtmworks_give_apps',arguments:{agent:'Analyst',app:'all'}}),call('g2','tool_call',{name:'gtmworks_make_agent',arguments:{name:'Researcher'}}),call('g3','tool_call',{name:'gtmworks_give_apps',arguments:{agent:'Nobody',app:'all'}})]),
   result(1002,'g1','gtmworks_give_apps',{success:true,given:[{agent:'Analyst',profile:'ag-analyst',apps:[{app:'meta-ads',state:'sign_in'},{app:'klaviyo',state:'working'},{app:'odoo',state:'had'},{app:'../x',state:'sign_in'}]}],note:'…'}),
   result(1003,'g2','gtmworks_make_agent',{success:true,profile:'ag-researcher',name:'Researcher',apps:[{app:'meta-ads',state:'sign_in'}]}),
   result(1004,'g3','gtmworks_give_apps',{success:false,error:'No Agent named Nobody is on the team.'}),
   replied(1005,'The Analyst has Klaviyo; Meta Ads waits for your sign-in.')]});
  const read=await engineFor(connection(fake)).session('session-g');
  assert.deepEqual(read.turns[0].steps.map(step=>step.signIns??null),[[{app:'meta-ads',profile:'ag-analyst'}],[{app:'meta-ads',profile:'ag-researcher'}],null]);
 } finally { await fake.close(); }
});

// Spec #831 (#844): a Card the Agent made in the turn with the Engine's own Kanban tool (v0.23.0 tools/kanban_tools.py
// _handle_create, registered as kanban_create): only a create whose result is the Engine's `ok` naming the task it made
// carries the Card, with the title and the board name (the profile) the call gave. A failed create, one still running,
// and a result naming no task id carry none.
test('a turn\'s create through the Kanban tool carries the Card it made: its id, its title and the profile it was given to',async()=>{
 const fake=await fakeHermes();
 try {
  fake.settings.sessions.set('session-k',{profile,messages:[
   user(1000,'Give Ads the March plan'),
   asked(1001,[call('k1','kanban_create',{title:'Plan the March ads',body:'EGP 9,000 for 30 days.',assignee:'ag-ads'}),call('k2','kanban_create',{title:'No one',assignee:'ag-none'})]),
   result(1002,'k1','kanban_create',{ok:true,task_id:'t_1a2b3c4d',status:'ready',workspace_kind:'scratch',workspace_path:null,project_id:null,gated:false,subscribed:true}),
   result(1003,'k2','kanban_create',{error:'assignee is required'}),
   asked(1004,[call('k3','kanban_create',{title:'Later',assignee:'ag-ads'}),call('k4','kanban_create',{title:'Odd',assignee:'ag-ads'}),call('k5','kanban_show',{task_id:'t_1a2b3c4d'})]),
   result(1005,'k4','kanban_create',{ok:true,task_id:'../etc'}),
   result(1006,'k5','kanban_show',{ok:true,task_id:'t_1a2b3c4d'}),
   replied(1007,'I gave Ads the March plan.')]});
  const read=await engineFor(connection(fake)).session('session-k');
  assert.deepEqual(read.turns[0].steps.map(step=>step.card??null),[{id:'t_1a2b3c4d',title:'Plan the March ads',profile:'ag-ads'},null,null,null,null]);
 } finally { await fake.close(); }
});

// #1453: a call made through Hermes's bridge tool `tool_call` (v0.23.0 tools/tool_search.py, tools/tool_labels.py
// BRIDGE_TOOL_NAMES and labels_for_call, which read `arguments.calls[]` or, with no `calls`, the arguments themselves) is
// drawn as the calls inside it, each named and previewed as a direct call is. The Engine keeps one tool message for the
// whole call, named after the tool inside (agent/tool_dispatch_helpers.py make_tool_result_message), holding that
// tool's own result (docs/engine-probes/bridge-call.md).
test('a turn\'s call through tool_call is drawn as the call inside it, and the Routine it made is carried',async()=>{
 const fake=await fakeHermes();
 try {
  fake.settings.sessions.set('session-b',{profile,messages:[
   user(1000,'A reminder post for the Excel course every Wednesday'),
   asked(1001,[call('b1','tool_call',{calls:[{name:'gtmworks_make_agent',arguments:{name:'Wednesday Reminder'}}]}),
    call('b2','tool_call',{calls:[{name:'cronjob_manage',arguments:{action:'create',name:'Excel reminder',schedule:'0 9 * * 3',prompt:'Write the reminder'}}]})]),
   result(1002,'b1','gtmworks_make_agent',{success:true,profile:'ag-wednesday',name:'Wednesday Reminder',apps:[]}),
   result(1003,'b2','cronjob_manage',{success:true,job_id:'a1b2c3d4e5f6',name:'Excel reminder',schedule:'0 9 * * 3'}),
   replied(1004,'Done.')]});
  const read=await engineFor(connection(fake)).session('session-b');
  // Each carries Hermes's label of it from the read (#1329), the fake's words for a tool with no verb.
  assert.deepEqual(read.turns[0].steps,[{tool:'gtmworks_make_agent',preview:'Wednesday Reminder',state:'done',label:'Gtmworks Make Agent'},
   {tool:'cronjob_manage',preview:'Excel reminder',state:'done',label:'Cronjob Manage',routine:{name:'Excel reminder',schedule:'0 9 * * 3'}}]);
 } finally { await fake.close(); }
});

test('a Card made through tool_call is carried as one made directly, in the legacy single shape too',async()=>{
 const fake=await fakeHermes();
 try {
  fake.settings.sessions.set('session-bk',{profile,messages:[
   user(1000,'Give Ads the March plan'),
   asked(1001,[call('k1','tool_call',{calls:[{name:'kanban_create',arguments:{title:'Plan the March ads',assignee:'ag-ads'}}]}),
    call('k2','tool_call',{name:'kanban_create',arguments:JSON.stringify({title:'Plan the April ads',assignee:'ag-ads'})})]),
   result(1002,'k1','kanban_create',{ok:true,task_id:'t_1a2b3c4d',status:'ready'}),
   result(1003,'k2','kanban_create',{ok:true,task_id:'t_5e6f7a8b',status:'ready'}),
   replied(1004,'I gave Ads the plans.')]});
  const read=await engineFor(connection(fake)).session('session-bk');
  assert.deepEqual(read.turns[0].steps.map(step=>[step.tool,step.state,step.card??null]),[
   ['kanban_create','done',{id:'t_1a2b3c4d',title:'Plan the March ads',profile:'ag-ads'}],
   ['kanban_create','done',{id:'t_5e6f7a8b',title:'Plan the April ads',profile:'ag-ads'}]]);
 } finally { await fake.close(); }
});

// The pinned Engine runs several connector calls in one tool_call and answers each in order, under `results[]` by
// `index` (tools/connectors/dispatch.py dispatch_connector_batch, gateway/merge.py assemble_results); several local
// calls in one are refused as a whole (tools/tool_search_validation.py local_batch_error).
test('one call of several inside tool_call fails: only its step reads failed',async()=>{
 const fake=await fakeHermes();
 try {
  fake.settings.sessions.set('session-bb',{profile,messages:[
   user(1000,'Mail the two leads'),
   asked(1001,[call('m1','tool_call',{calls:[{name:'connectors__gmail__send',arguments:{to:'a@example.com',text:'Hello Mona'}},{name:'connectors__gmail__send',arguments:{text:'Hello Karim'}},{name:'connectors__slack__post',arguments:{text:'Sent both'}}]}),
    call('m2','tool_call',{calls:[{name:'cronjob_manage',arguments:{action:'list'}},{name:'kanban_create',arguments:{title:'x',assignee:'ag-ads'}}]})]),
   result(1002,'m1','tool_call',{results:[{index:0,name:'connectors__gmail__send',response:{id:'m-1'}},{index:1,name:'connectors__gmail__send',error:{code:'TOOL_ERROR',message:'to is required'}}],success_count:1,error_count:1,total_count:2}),
   result(1003,'m2','tool_call',{error:'tool_call takes exactly one entry for local tools; you sent 2.'}),
   replied(1004,'Mona got hers.')]});
  const read=await engineFor(connection(fake)).session('session-bb');
  assert.deepEqual(read.turns[0].steps.map(step=>[step.tool,step.preview,step.state]),[
   ['connectors__gmail__send','Hello Mona','done'],['connectors__gmail__send','Hello Karim','failed'],['connectors__slack__post','Sent both','failed'],
   ['cronjob_manage',null,'failed'],['kanban_create',null,'failed']]);
 } finally { await fake.close(); }
});

test('no finished step reads tool_call, and a tool search keeps its own name with what it searched for',async()=>{
 const fake=await fakeHermes();
 try {
  fake.settings.sessions.set('session-bn',{profile,messages:[
   user(1000,'Go'),
   asked(1001,[call('s1','tool_search',{queries:['schedule','kanban']}),call('s2','tool_describe',{names:['cronjob_manage']}),
    call('n1','tool_call',{calls:[]}),call('n2','tool_call',{calls:[{name:'tool_search',arguments:{}},{arguments:{}},{name:'ask hermes',arguments:{}}]}),call('n3','tool_call','not json'),call('n4','tool_call',{calls:'[{"name":"web_search","arguments":{"query":"Excel courses"}}]'})]),
   result(1002,'s1','tool_search',{tools:[]}),
   result(1003,'n4','web_search',{results:[]}),
   replied(1004,'Done.')]});
  const read=await engineFor(connection(fake)).session('session-bn');
  assert.deepEqual(read.turns[0].steps.map(step=>[step.tool,step.preview,step.state]),[
   ['tool_search','schedule','done'],['tool_describe',null,'started'],['web_search','Excel courses','done']]);
 } finally { await fake.close(); }
});

test('a call left out of a connector batch does not move the others\' results, and a direct call\'s queries are no preview',async()=>{
 const fake=await fakeHermes();
 try {
  fake.settings.sessions.set('session-bx',{profile,messages:[
   user(1000,'Mail them'),
   asked(1001,[call('x1','tool_call',{calls:[{name:'connectors__gmail__send',arguments:{text:'Hello Mona'}},{name:'ask hermes',arguments:{}},{name:'connectors__gmail__send',arguments:{text:'Hello Karim'}}]}),call('x2','web_search',{queries:['a']})]),
   result(1002,'x1','tool_call',{results:[{index:0,name:'connectors__gmail__send',response:{id:'m-1'}},{index:1,name:'ask hermes',response:{}},{index:2,name:'connectors__gmail__send',error:{code:'TOOL_ERROR',message:'no'}}],total_count:3}),
   replied(1003,'Done.')]});
  const read=await engineFor(connection(fake)).session('session-bx');
  assert.deepEqual(read.turns[0].steps.map(step=>[step.tool,step.preview,step.state]),[
   ['connectors__gmail__send','Hello Mona','done'],['connectors__gmail__send','Hello Karim','failed'],['web_search',null,'started']]);
 } finally { await fake.close(); }
});

// A call the bridge refuses holds the bridge's own error (tools/registry.py tool_error), with nothing of the tool inside:
// a terminal call refused so reads failed, though a terminal step otherwise fails by its exit code alone.
test('a terminal call the bridge refused reads failed',async()=>{
 const fake=await fakeHermes();
 try {
  fake.settings.sessions.set('session-bt',{profile,messages:[
   user(1000,'List the files'),
   asked(1001,[call('t1','tool_call',{calls:[{name:'terminal',arguments:{command:'ls'}}]}),call('t2','tool_call',{calls:[{name:'terminal',arguments:{command:'pwd'}}]})]),
   result(1002,'t1','tool_call',{error:"'terminal' is a directly-listed tool, not a deferred one. Call it directly."}),
   result(1003,'t2','terminal',{output:'/work',exit_code:0,error:null}),
   replied(1004,'Done.')]});
  const read=await engineFor(connection(fake)).session('session-bt');
  assert.deepEqual(read.turns[0].steps.map(step=>[step.tool,step.state]),[['terminal','failed'],['terminal','done']]);
 } finally { await fake.close(); }
});

// #1329: a finished step reads Hermes's own label of its call where the session's read carries one
// (hermes_cli/web_routers/sessions.py _with_tool_call_labels: each bridge call's labels by its id, one for each call it
// carries in order). A direct call's read carries none, so it keeps its name; a label that names another tool is not taken.
test('a finished step carries Hermes\'s label from the read, a direct call none, and its raw preview stays',async()=>{
 const fake=await fakeHermes();
 try {
  fake.settings.sessions.set('session-lb',{profile,messages:[
   user(1000,'Mail them and look'),
   asked(1001,[call('l1','tool_call',{calls:[{name:'connectors__gmail__send_email',arguments:{preview:'Hello Mona'}},{name:'web_search',arguments:{query:'Excel courses'}}]}),
    call('l2','terminal',{command:'whoami'}),call('l3','tool_search',{queries:['schedule']})]),
   result(1002,'l1','tool_call',{results:[{index:0,response:{id:'m-1'}},{index:1,response:{results:[]}}]}),
   result(1003,'l2','terminal',{output:'hermes',exit_code:0}),
   result(1004,'l3','tool_search',{tools:[]}),
   replied(1005,'Done.')]});
  const read=await engineFor(connection(fake)).session('session-lb');
  assert.deepEqual(read.turns[0].steps.map(step=>[step.tool,step.label??null,step.preview,step.state]),[
   ['connectors__gmail__send_email','Gmail · send email',null,'done'],['web_search','Web Search','Excel courses','done'],
   ['terminal',null,'whoami','done'],['tool_search','Searching tools · schedule','schedule','done']]);
  // A read whose labels do not line up with the calls it carries labels none of them.
  fake.settings.sessions.set('session-lm',{profile,messages:[user(1000,'Look'),asked(1001,[call('m1','tool_call',{calls:[{name:'web_search',arguments:{query:'a'}}]})]),replied(1002,'Done.')]});
  const projected=fake.settings.sessions.get('session-lm');
  projected.messages[1]={...projected.messages[1],tool_call_labels:{m1:[{text:'Reading a file',name:'read_file'}]}};
  const mismatched=await engineFor(connection(fake)).session('session-lm');
  assert.equal(mismatched.turns[0].steps[0].label,undefined);
 } finally { await fake.close(); }
});
