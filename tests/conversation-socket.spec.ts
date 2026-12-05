import { test, expect, freshSeed, type Page } from './fresh-seed';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fakeHermes } from './fake-hermes.mjs';
import { laneHermes } from './lane-hermes';
import { signIn } from './sign-in';

// #1473 (ADR 0046): with its Company's switch on, a private Conversation's message is a Turn on the Engine's own chat
// socket, which gtmworks's web server holds, not a Run. The reply and each Step show live and stay after a reload; the
// Turn goes on with the page closed, and a page opened again, or a second tab, reads the Steps so far and the rest live.
// The page reaches no socket: it names a Conversation and an act, and another Member's request is refused. The
// Conversation opens on its last messages with no socket to hold. The fake Engine plays a Turn from the message's own
// lines as the probe's fake model did (tests/fake-hermes-socket.mjs: CALL, REPLY, DELAY); a Step that asks the Engine's
// approval holds the Turn mid-way until the test settles it, so no step here waits a fixed time.
const query=(sql:string)=>execFileSync('npx',['--no-install','supabase','db','query',sql,'-o','json','--agent','no'],{encoding:'utf8'});
const rows=(sql:string)=>JSON.parse(query(sql)) as Record<string,unknown>[]|{rows:Record<string,unknown>[]};
const list=(sql:string)=>{ const read=rows(sql); return Array.isArray(read)?read:read.rows; };
const company='10000000-0000-0000-0000-000000000001';
const omar='20000000-0000-0000-0000-000000000001';
const contributor='20000000-0000-0000-0000-000000000003';
const profile=`co-${company.replaceAll('-','')}`;
const agent=randomUUID();
let fake:Awaited<ReturnType<typeof fakeHermes>>;

test.describe.configure({mode:'serial'});
test.beforeAll(async({},testInfo)=>{
 freshSeed(testInfo);
 fake=await laneHermes();
 fake.settings.profiles.set(profile,{soul:'',provider:'auto',model:'',key:fake.settings.key,config:{},credentials:{}});
 query(`update public.people set language='en' where id in ('${omar}','${contributor}')`);
 query(`do $$ begin
  update public.companies set conversation_socket=true where id='${company}';
  insert into public.hermes_agents(id,company_id,connection_id,name,speciality,is_default,profile) values ('${agent}','${company}','${randomUUID()}','Ads','Ads',false,'${profile}');
  insert into public.company_profiles(company_id,profile,tools_confirmed) select id,'${profile}',true from public.companies where id='${company}'
   on conflict (company_id) do update set profile=excluded.profile,tools_confirmed=true,tools_pending=false;
  insert into public.member_agent_access(company_id,person_id,agent_id) values ('${company}','${contributor}','${agent}');
 end $$;`);
 // A tool whose call asks the Engine's approval first, as a plugin's hook does (the probe's line 4.1): its Turn waits there.
 fake.settings.chat.tools.set('web_search',{approval:()=>({command:'web_search',description:'search the web',pattern_key:`web_search:${randomUUID()}`}),run:()=>({results:[]})});
});
test.afterAll(async()=>{ await fake.close(); });
test.afterEach(()=>{ fake.settings.chatRefused=false; });

// The live session the fake Engine holds for a Conversation's stored session.
type LiveChat={stored:string,live:string,running:boolean,queue:unknown[],pending:Map<string,{settle:(answer:object,how:string)=>void}>};
const liveOf=(stored:string)=>([...fake.settings.chat.live.values()] as LiveChat[]).find(chat=>chat.stored===stored)!;
const storedOf=(conversation:string)=>String(list(`select hermes_session_id from public.conversations where id='${conversation}'`)[0].hermes_session_id);
// The approval the Turn waits on, allowed as the person would allow it once.
const allow=(stored:string)=>{ for(const pending of [...liveOf(stored).pending.values()]) pending.settle({choice:'once'},'resolved'); };
// A new Conversation of `person`, whose first Turn this is: it holds no session yet, and its first send names one that
// the Engine does not hold, so the Engine makes it.
const fresh=(person=omar,{id=agent,name='Ads'}={})=>{
 const conversation=randomUUID();
 query(`insert into public.conversations(id,company_id,person_id,agent_id,agent_name,hermes_session_id) values ('${conversation}','${company}','${person}','${id}','${name}',null)`);
 return conversation;
};
const open=async(page:Page,conversation:string)=>{
 await page.goto(`/c/rs-learning/conversations/${conversation}`);
 await expect(page.getByLabel('Message',{exact:true})).toBeVisible({timeout:20000});
};
const send=async(page:Page,text:string)=>{ const box=page.getByLabel('Message',{exact:true}); await box.fill(text); await box.press('Enter'); };
const working='CALL skills_list {}\nCALL web_search {"query":"courses"}\nREPLY The plan is ready.';

test('a message is a Turn on the socket: its Steps and its reply show live, then stay after a reload, and no Run is started',async({page})=>{
 test.setTimeout(120000);
 const conversation=fresh(); const runs=fake.settings.runs.length;
 await signIn(page,'omar@example.com',`/c/rs-learning/conversations/${conversation}`);
 await expect(page.getByLabel('Message',{exact:true})).toBeVisible({timeout:20000});
 await send(page,working);
 // The first Step ended and the second is the call made now, while the Turn waits on it.
 const live=page.locator('li[data-live]');
 await expect(live.locator('.steps__toggle')).toHaveText('Used 1 tool',{timeout:20000});
 await expect(page.locator('[data-live] .activity__t')).toContainText('web_search');
 // The row keeps the session the Engine made for the Conversation, by the Engine's own stored id.
 const stored=storedOf(conversation);
 expect(stored).not.toMatch(/^gtmworks-/);
 expect(liveOf(stored).running).toBe(true);
 allow(stored);
 const reply=page.locator('.msg[data-author=agent]');
 await expect(reply).toHaveText(/The plan is ready\./,{timeout:20000});
 await expect(live).toHaveCount(0);
 await page.reload();
 await expect(reply).toHaveText(/The plan is ready\./,{timeout:20000});
 await expect(reply.locator('.steps__toggle')).toContainText('Used 2 tools');
 expect(fake.settings.runs.length,'no Run was started').toBe(runs);
});

test('the page is closed mid-Turn: the Turn goes on, and a page opened again and a second tab read the Steps so far and the rest live',async({page,context})=>{
 test.setTimeout(120000);
 const conversation=fresh();
 await signIn(page,'omar@example.com',`/c/rs-learning/conversations/${conversation}`);
 await expect(page.getByLabel('Message',{exact:true})).toBeVisible({timeout:20000});
 // A tab of the same person open before the message is sent follows the Turn too.
 const before=await context.newPage(); await open(before,conversation);
 await send(page,working);
 await expect(before.locator('li[data-live] .steps__toggle')).toHaveText('Used 1 tool',{timeout:20000});
 await expect(page.locator('li[data-live] .steps__toggle')).toHaveText('Used 1 tool',{timeout:20000});
 const stored=storedOf(conversation);
 await page.close();
 // Nobody reads it now; the Turn still runs and still waits on its Step.
 expect(liveOf(stored).running).toBe(true);
 const again=await context.newPage(); const second=await context.newPage();
 for(const tab of [again,second]) {
  await open(tab,conversation);
  await expect(tab.locator('li[data-live] .steps__toggle')).toHaveText('Used 1 tool',{timeout:20000});
  await expect(tab.locator('[data-live] .activity__t')).toContainText('web_search');
 }
 allow(stored);
 for(const tab of [again,second,before]) await expect(tab.locator('.msg[data-author=agent]')).toHaveText(/The plan is ready\./,{timeout:20000});
});

test('a tab that opens while the first message\'s session is being made reads no message yet, then follows the Turn live',async({page,context})=>{
 test.setTimeout(120000);
 const conversation=fresh();
 await signIn(page,'omar@example.com',`/c/rs-learning/conversations/${conversation}`);
 await expect(page.getByLabel('Message',{exact:true})).toBeVisible({timeout:20000});
 // The Engine is slow to make the session: the row names the one gtmworks chose, which the Engine does not hold yet.
 let made=()=>{}; fake.settings.chat.beforeCreate=new Promise(resolve=>{ made=()=>resolve(undefined); });
 await send(page,working);
 await expect.poll(()=>storedOf(conversation),{timeout:20000}).toMatch(/^gtmworks-/);
 const other=await context.newPage();
 const first=other.waitForResponse(response=>response.url().includes('intent=read'),{timeout:20000});
 await open(other,conversation);
 expect(await (await first).json()).toEqual({state:'none'});
 made();
 await expect(other.locator('li[data-live] .steps__toggle')).toHaveText('Used 1 tool',{timeout:20000});
 await expect(other.locator('[data-outcome=unread]')).toHaveCount(0);
 allow(storedOf(conversation));
 for(const tab of [page,other]) await expect(tab.locator('.msg[data-author=agent]')).toHaveText(/The plan is ready\./,{timeout:20000});
});

test('a message sent while a Turn runs is queued by the Engine and runs after it',async({page})=>{
 test.setTimeout(120000);
 const conversation=fresh();
 await signIn(page,'omar@example.com',`/c/rs-learning/conversations/${conversation}`);
 await expect(page.getByLabel('Message',{exact:true})).toBeVisible({timeout:20000});
 await send(page,'DELAY 30\nREPLY first answer');
 await expect.poll(()=>{ try { return liveOf(storedOf(conversation))?.running===true; } catch { return false; } },{timeout:20000}).toBe(true);
 const stored=storedOf(conversation);
 await send(page,'REPLY second answer');
 await expect(page.locator('.msg[data-author=person]').last()).toHaveText(/REPLY second answer/,{timeout:5000});
 await expect.poll(()=>liveOf(stored).queue.length,{timeout:10000}).toBe(1);
 fake.settings.chat.release(liveOf(stored).live);
 const replies=page.locator('.msg[data-author=agent]');
 await expect(replies).toHaveText([/first answer/,/second answer/],{timeout:30000});
 await expect(page.locator('.msg[data-author=person]')).toHaveCount(2);
});

test('a Turn that ends before the page\'s live read opens draws its reply once, with no Agent left working',async({page})=>{
 const conversation=fresh();
 // The session's read the page opens with answers only once the Turn ended, and the live read is held back until that
 // read draws the reply: the Turn ended before the live read told anything, as on a slow device.
 const ended=()=>{
  const stored=list(`select hermes_session_id from public.conversations where id='${conversation}'`)[0].hermes_session_id;
  const chat=stored?liveOf(String(stored)) as LiveChat&{seq:number}|undefined:undefined;
  return !!chat&&!chat.running&&chat.seq>0;
 };
 let release=()=>{}; const held=new Promise<void>(resolve=>{ release=resolve; });
 await page.route('**/api/conversation-live?**',async route=>{ await held; await route.continue(); });
 await page.route('**/api/conversations?**intent=read**',async route=>{ await expect.poll(ended,{timeout:30000}).toBe(true); await route.continue(); });
 await signIn(page,'omar@example.com',`/c/rs-learning/conversations/${conversation}`);
 await expect(page.getByLabel('Message',{exact:true})).toBeVisible({timeout:20000});
 await send(page,'REPLY Done at once.');
 try {
  await expect(page.locator('.msg[data-author=agent]:not([data-live])')).toHaveText(/Done at once\./,{timeout:20000});
  await expect(page.locator('li[data-live]')).toHaveCount(0);
 } finally { release(); }
 await expect(page.locator('.msg[data-author=agent]')).toHaveText(/Done at once\./,{timeout:20000});
});

test('a page names a Conversation and an act, and another Member\'s request for that Conversation is refused',async({page,browser})=>{
 test.setTimeout(120000);
 const conversation=fresh();
 await signIn(page,'omar@example.com',`/c/rs-learning/conversations/${conversation}`);
 await expect(page.getByLabel('Message',{exact:true})).toBeVisible({timeout:20000});
 await send(page,'DELAY 30\nREPLY mine');
 await expect.poll(()=>{ try { return liveOf(storedOf(conversation))?.running===true; } catch { return false; } },{timeout:20000}).toBe(true);
 const other=await browser.newPage();
 await signIn(other,'reviewer@example.com','/c/rs-learning');
 const read=await other.request.get(`/api/conversation-live?company=${company}&conversation=${conversation}`);
 expect(read.status()).toBe(404);
 const stop=await other.request.post('/api/conversations',{data:{company,conversation,run:'t-anything',intent:'stop'}});
 expect(stop.status()).toBe(404);
 const sent=await other.request.post('/api/conversations',{data:{company,conversation,sendKey:randomUUID(),message:'REPLY not theirs'}});
 expect(sent.status()).toBe(404);
 await other.close();
 // The Turn is the person's own still, and ends as theirs.
 const stored=storedOf(conversation);
 expect(liveOf(stored).queue).toEqual([]);
 fake.settings.chat.release(liveOf(stored).live);
 await expect(page.locator('.msg[data-author=agent]')).toHaveText(/mine/,{timeout:20000});
});

test('an Agent the main Agent makes in a Turn is added as the Owner\'s ask, and shows in the sidebar at once',async({page})=>{
 test.setTimeout(120000);
 // The Company's main Agent on the same profile, and the plugin's tool that makes an Agent (its profile, as the Engine lists it).
 const lead=randomUUID(); const made=`ag-${randomUUID().replaceAll('-','')}`;
 query(`insert into public.hermes_agents(id,company_id,connection_id,name,speciality,is_default,profile) values ('${lead}','${company}','${randomUUID()}','Lead','General',true,'${profile}')`);
 fake.settings.chat.tools.set('gtmworks_make_agent',{run:()=>{
  fake.settings.profiles.set(made,{soul:'',provider:'auto',model:'',key:fake.settings.key,config:{},credentials:{},display_name:'Sorter',description:'Sorts the new leads'});
  return {success:true,profile:made,name:'Sorter'};
 }});
 const conversation=fresh(omar,{id:lead,name:'Lead'});
 await signIn(page,'omar@example.com',`/c/rs-learning/conversations/${conversation}`);
 await expect(page.getByLabel('Message',{exact:true})).toBeVisible({timeout:20000});
 await send(page,'CALL gtmworks_make_agent {"name":"Sorter","speciality":"Sorts the new leads"}\nREPLY Sorter is ready.');
 await expect(page.locator('.msg[data-author=agent]')).toHaveText(/Sorter is ready\./,{timeout:20000});
 await expect(page.getByRole('region',{name:'Agents'}).getByRole('link',{name:/^Sorter/})).toBeVisible({timeout:20000});
 const row=list(`select requested_by from public.hermes_agents where company_id='${company}' and profile='${made}'`);
 expect(row).toEqual([{requested_by:omar}]);
});

test('Stop ends the Turn with the Engine\'s own stop, and Try again sends its words once more, drawn once',async({page})=>{
 test.setTimeout(120000);
 const conversation=fresh();
 await signIn(page,'omar@example.com',`/c/rs-learning/conversations/${conversation}`);
 await expect(page.getByLabel('Message',{exact:true})).toBeVisible({timeout:20000});
 await send(page,'DELAY 30\nREPLY answered');
 await expect.poll(()=>{ try { return liveOf(storedOf(conversation))?.running===true; } catch { return false; } },{timeout:20000}).toBe(true);
 await page.getByRole('button',{name:'Stop Ads'}).click();
 const again=page.getByRole('button',{name:'Try again'});
 await expect(again).toBeVisible({timeout:20000});
 const stored=storedOf(conversation);
 await expect.poll(()=>liveOf(stored).running).toBe(false);
 await again.click();
 await expect.poll(()=>liveOf(stored).running,{timeout:20000}).toBe(true);
 fake.settings.chat.release(liveOf(stored).live);
 await expect(page.locator('.msg[data-author=agent]').last()).toHaveText(/answered/,{timeout:20000});
 await expect(page.locator('.msg[data-author=person]').filter({hasText:'REPLY answered'})).toHaveCount(1);
 await page.reload();
 await expect(page.locator('.msg[data-author=agent]').last()).toHaveText(/answered/,{timeout:20000});
 await expect(page.locator('.msg[data-author=person]').filter({hasText:'REPLY answered'})).toHaveCount(1);
});

test('Stop with a message queued behind the Turn ends both: the Agent is not left working, and the queued words stay drawn',async({page})=>{
 test.setTimeout(120000);
 const conversation=fresh();
 await signIn(page,'omar@example.com',`/c/rs-learning/conversations/${conversation}`);
 await expect(page.getByLabel('Message',{exact:true})).toBeVisible({timeout:20000});
 await send(page,'DELAY 30\nREPLY first answer');
 await expect.poll(()=>{ try { return liveOf(storedOf(conversation))?.running===true; } catch { return false; } },{timeout:20000}).toBe(true);
 const stored=storedOf(conversation);
 await send(page,'REPLY never run');
 await expect.poll(()=>liveOf(stored).queue.length,{timeout:10000}).toBe(1);
 await page.getByRole('button',{name:'Stop Ads'}).click();
 await expect(page.getByText('Ads stopped before replying')).toBeVisible({timeout:20000});
 await expect(page.getByRole('button',{name:'Stop Ads'})).toHaveCount(0,{timeout:20000});
 const dropped=page.locator('.msg[data-author=person]').filter({hasText:'REPLY never run'});
 await expect(dropped).toHaveCount(1);
 // The queued message is the person's again, no longer drawn waiting its turn behind work that has ended.
 await expect(dropped).not.toHaveClass(/is-queued/,{timeout:10000});
 await expect.poll(()=>liveOf(stored).running).toBe(false);
 expect(fake.settings.sessions.get(stored)!.messages.some((row:{content?:unknown})=>row.content==='never run')).toBe(false);
});

test('archiving a Conversation while its Turn runs names that work in the one confirmation, and stops the Turn',async({page})=>{
 test.setTimeout(120000);
 const conversation=fresh();
 await signIn(page,'omar@example.com',`/c/rs-learning/conversations/${conversation}`);
 await expect(page.getByLabel('Message',{exact:true})).toBeVisible({timeout:20000});
 await send(page,'DELAY 30\nREPLY never');
 await expect.poll(()=>{ try { return liveOf(storedOf(conversation))?.running===true; } catch { return false; } },{timeout:20000}).toBe(true);
 const stored=storedOf(conversation);
 await page.getByRole('button',{name:'More: this conversation'}).click();
 await page.getByRole('menuitem',{name:'Archive the conversation'}).click();
 const dialog=page.getByRole('dialog',{name:'Archive the conversation?'});
 await expect(dialog.locator('.cf-row')).toHaveText([/^Ads stops working on /]);
 await dialog.getByRole('button',{name:'Archive and stop'}).click();
 await expect(page.locator('.toast').filter({hasText:'Archived'})).toBeVisible({timeout:20000});
 await expect.poll(()=>liveOf(stored).running,{timeout:20000}).toBe(false);
});

test('a Run still open when the switch is turned on is followed and stopped as a Run until it ends',async({page})=>{
 test.setTimeout(120000);
 const conversation=fresh();
 query(`update public.companies set conversation_socket=false where id='${company}'`);
 fake.settings.liveHold=true;
 try {
  await signIn(page,'omar@example.com',`/c/rs-learning/conversations/${conversation}`);
  await expect(page.getByLabel('Message',{exact:true})).toBeVisible({timeout:20000});
  await send(page,'Write the plan');
  await expect.poll(()=>(list(`select open_runs from public.conversations where id='${conversation}'`)[0].open_runs as string[]|null)?.length??0,{timeout:20000}).toBe(1);
  const run=fake.settings.runs.at(-1)!;
  query(`update public.companies set conversation_socket=true where id='${company}'`);
  await open(page,conversation);
  await page.getByRole('button',{name:'Stop Ads'}).click({timeout:20000});
  await expect.poll(()=>run.stopped,{timeout:20000}).toBe(true);
  await expect.poll(()=>list(`select open_runs from public.conversations where id='${conversation}'`)[0].open_runs,{timeout:20000}).toEqual([]);
 } finally {
  query(`update public.companies set conversation_socket=true where id='${company}'`);
  fake.settings.liveHold=false;
  for(const run of fake.settings.runs) if(!run.released) fake.settings.release(run.id);
 }
});

test('with no socket to hold, the Conversation still opens on its last messages',async({page})=>{
 test.setTimeout(120000);
 const conversation=randomUUID(); const session=`gtmworks-${randomUUID()}`;
 query(`insert into public.conversations(id,company_id,person_id,agent_id,agent_name,hermes_session_id) values ('${conversation}','${company}','${omar}','${agent}','Ads','${session}')`);
 fake.settings.sessions.set(session,{profile,messages:[{role:'user',content:'Hello',timestamp:1},{role:'assistant',content:'Hi Omar, the plan is below.',timestamp:2}]});
 fake.settings.chatRefused=true;
 for(const socket of fake.settings.chat.sockets) socket.terminate();
 await signIn(page,'omar@example.com',`/c/rs-learning/conversations/${conversation}`);
 await expect(page.locator('.msg[data-author=agent]')).toHaveText(/Hi Omar, the plan is below\./,{timeout:20000});
 await expect(page.locator('.msg[data-author=person]')).toHaveText(/Hello/);
 // A message has no socket to go on: it is not sent and stays in the box.
 await send(page,'REPLY later');
 await expect(page.getByText('The agent engine could not be reached.')).toBeVisible({timeout:20000});
 await expect(page.getByLabel('Message',{exact:true})).toHaveValue('REPLY later');
});

// #1487: the Agent's thinking in a Turn, from the Engine's reasoning as it streams and as its session keeps it.
const thinkingTurn='THINK Totals by channel first.\nTHINK Then the week-2 plan.\nDELAY 1\nREPLY The plan is ready.';
const released=async(conversation:string)=>{
 await expect.poll(()=>storedOf(conversation),{timeout:20000}).not.toMatch(/^gtmworks-/);
 const stored=storedOf(conversation);
 await expect.poll(()=>fake.settings.chat.release(liveOf(stored)?.live??''),{timeout:20000}).toBe(true);
};

test('the Agent\'s thinking shows live, folds to how long it took, opens with a press, and the person\'s fold holds across Conversations and reloads',async({page})=>{
 test.setTimeout(120000);
 const conversation=fresh();
 await signIn(page,'omar@example.com',`/c/rs-learning/conversations/${conversation}`);
 await expect(page.getByLabel('Message',{exact:true})).toBeVisible({timeout:20000});
 await send(page,thinkingTurn);
 // While the model reasons (its next call held), the block reads "Thinking" with the newest lines of its thought.
 const live=page.locator('li[data-live] [data-thinking=live]');
 await expect(live).toContainText('Thinking',{timeout:20000});
 await expect(live.locator('.think__body')).toContainText('Then the week-2 plan.');
 await released(conversation);
 const reply=page.locator('.msg[data-author=agent]');
 await expect(reply).toHaveText(/The plan is ready\./,{timeout:20000});
 // After the Turn it reads how long it thought, folded by default, and opens to the text with a press.
 const fold=reply.locator('[data-thinking=done] .steps__toggle');
 await expect(fold).toHaveText('Thought briefly');
 await expect(fold).toHaveAttribute('aria-expanded','false');
 const body=reply.locator('.think__body');
 await expect(body).toBeHidden();
 await fold.click();
 await expect(body).toBeVisible();
 await expect(body).toHaveText('Totals by channel first.\nThen the week-2 plan.');
 // Read back from the Engine after a reload, and open, as the person last left one.
 await page.reload();
 await expect(fold).toHaveAttribute('aria-expanded','true',{timeout:20000});
 await expect(fold).toHaveText('Thought briefly');
 await expect(body).toHaveText('Totals by channel first.\nThen the week-2 plan.');
 // Another Conversation's thinking opens too; folding it there folds them by default again, after a reload too.
 const other=fresh();
 await open(page,other);
 await send(page,thinkingTurn);
 await released(other);
 await expect(reply).toHaveText(/The plan is ready\./,{timeout:20000});
 await expect(fold).toHaveAttribute('aria-expanded','true');
 await fold.click();
 await expect(body).toBeHidden();
 await open(page,conversation);
 await expect(fold).toHaveAttribute('aria-expanded','false',{timeout:20000});
 await expect(body).toBeHidden();
 // gtmworks keeps none of the thinking: no row of the Conversations holds it.
 expect(list(`select count(*)::int as kept from public.conversations c where row_to_json(c)::text like '%week-2 plan%'`)[0].kept).toBe(0);
});

test('thinking the Engine did not keep shows live, and no empty block is left after the Turn or a reload',async({page})=>{
 test.setTimeout(120000);
 const conversation=fresh();
 await signIn(page,'omar@example.com',`/c/rs-learning/conversations/${conversation}`);
 await expect(page.getByLabel('Message',{exact:true})).toBeVisible({timeout:20000});
 await send(page,`UNKEPT\n${thinkingTurn}`);
 await expect(page.locator('li[data-live] [data-thinking=live]')).toContainText('Thinking',{timeout:20000});
 await released(conversation);
 const reply=page.locator('.msg[data-author=agent]');
 await expect(reply).toHaveText(/The plan is ready\./,{timeout:20000});
 await expect(page.locator('.think')).toHaveCount(0);
 await page.reload();
 await expect(reply).toHaveText(/The plan is ready\./,{timeout:20000});
 await expect(page.locator('.think')).toHaveCount(0);
});
