import { test, expect, freshSeed, laneRows, type BrowserContext } from './fresh-seed';
import type { APIRequestContext, Browser } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { execFile, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import WebSocket from 'ws';
import { dbContainerOf } from './lane.mjs';
import { signIn } from './sign-in';

// #1371 (spec #1365 story 67, "People outside the Company", ADR 0045): Guests. A board Admin invites someone who is nobody
// in the Company to a board by their email; that makes one of gtmworks's invite links, of the Guest kind, which they open,
// make an account with (or sign in), and land on the Plan board, seeing the boards they are on and nothing else: every
// other page of gtmworks, every other board, on a page, an API route and a socket, is the missing page, and no Agent is
// offered them. A Company Administrator lists the Company's Guests with their boards and removes one, whose sockets close
// within five seconds. First at the interfaces through gtmworks's gate, then as people see it, in English and in Arabic.
const company='10000000-0000-0000-0000-000000000001';
const people={ omar:'20000000-0000-0000-0000-000000000001', manager:'20000000-0000-0000-0000-000000000002', reviewer:'20000000-0000-0000-0000-000000000003', multi:'20000000-0000-0000-0000-000000000005' };
const frame='/c/rs-learning/plan', addon='/c/rs-learning/plan/addon';
const line=5000;
const en=JSON.parse(readFileSync('addons/plan-board/messages/en.json','utf8')) as Record<string,string>;
const ar=JSON.parse(readFileSync('addons/plan-board/messages/ar.json','utf8')) as Record<string,string>;
const app={en:JSON.parse(readFileSync('lib/messages/en.json','utf8')) as Record<string,string>,ar:JSON.parse(readFileSync('lib/messages/ar.json','utf8')) as Record<string,string>};
/** An email as the page writes it inside a sentence: isolated, so it keeps its own direction. */
const isolated=(text:string)=>`\u2068${text}\u2069`;
const fill=(said:string,...values:string[])=>said.replace(/\{(\d+)\}/g,(_,index)=>values[Number(index)]??'');
const query=(sql:string)=>execFileSync('docker',['exec','-i',dbContainerOf(),'psql','-U','supabase_admin','-d','postgres','-v','ON_ERROR_STOP=1','-qc',sql],{encoding:'utf8'});
/** Runs SQL in a session of its own and holds its transaction open for `seconds` before it commits, so what another session
 * does meanwhile meets it mid-way. Answers when it has committed. */
const holding=(sql:string,seconds:number)=>new Promise<void>((done,failed)=>execFile('docker',['exec','-i',dbContainerOf(),'psql','-U','supabase_admin','-d','postgres','-v','ON_ERROR_STOP=1','-qc',
 `begin; ${sql}; select pg_sleep(${seconds}); commit;`],error=>error?failed(error):done()));
/** Whether a session holding a transaction has begun to: its advisory locks are taken once `pg_sleep` runs. */
const sleeping=()=>Number(laneRows("select count(*)::int as n from pg_stat_activity where query like 'begin;%pg_sleep%' and state='active' and wait_event='PgSleep'")[0].n)>0;
const password='guest-password-1371';

test.describe.configure({mode:'serial'});
test.beforeAll(async({},testInfo)=>{ freshSeed(testInfo); });

async function signedIn(browser:Browser,email:string,path=frame) {
 const context=await browser.newContext({viewport:{width:1280,height:800}});
 const page=await context.newPage();
 await signIn(page,email,path);
 return {context,page,request:page.request};
}
/** One call of the Add-on's API through the gate, as its page makes it. */
async function call(request:APIRequestContext,method:string,path:string,body?:unknown) {
 const answer=await request.fetch(`${addon}/api/${path}`,{method,headers:body===undefined?{}:{'content-type':'application/json'},data:body===undefined?undefined:JSON.stringify(body),maxRedirects:0});
 const text=await answer.text();
 return {status:answer.status(),body:read(text)};
}
/** An answer's JSON, or its text: the gate's missing page is HTML. */
function read(text:string) { try { return text?JSON.parse(text):null; } catch { return text; } }
const origin=()=>new URL(test.info().project.use.baseURL!).origin;
const cookieOf=async(context:BrowserContext)=>(await context.cookies()).map(({name,value})=>`${name}=${value}`).join('; ');
/** Whether an upgrade to a socket opens (101), or the status it was refused with. */
function upgrade(url:string,cookie=''):Promise<number> {
 return new Promise(resolve=>{
  const asked=httpRequest(url,{headers:{Connection:'Upgrade',Upgrade:'websocket','Sec-WebSocket-Version':'13','Sec-WebSocket-Key':randomBytes(16).toString('base64'),origin:origin(),...(cookie?{cookie}:{})}});
  asked.on('upgrade',(_answer,socket)=>{ socket.destroy(); resolve(101); });
  asked.on('response',answer=>{ answer.resume(); resolve(answer.statusCode??0); });
  asked.on('error',()=>resolve(0));
  asked.end();
 });
}
/** A socket of the Add-on's opened with the person's cookies, and when it closed. */
async function openSocket(context:BrowserContext,path:string) {
 const url=new URL(`${addon}/${path}`,origin()); url.protocol='ws:';
 const socket=new WebSocket(url.href,{headers:{cookie:await cookieOf(context),origin:origin()}});
 const live={closedAt:null as number|null};
 socket.on('close',()=>{ live.closedAt??=Date.now(); });
 socket.on('error',()=>{});
 await new Promise<void>((resolve,reject)=>{ socket.on('message',()=>resolve()); socket.on('unexpected-response',(_request,answer)=>reject(new Error(`refused with ${answer.statusCode}`))); });
 return live;
}
/** How a socket of gtmworks's is ended: the messages it sent first and its close code. */
function closedWith(path:string,cookie:string):Promise<{messages:number,code:number}> {
 const url=new URL(path,origin()); url.protocol='ws:';
 const socket=new WebSocket(url.href,{headers:{cookie,origin:origin()}});
 let messages=0;
 socket.on('message',()=>{ messages++; });
 return new Promise(resolve=>{
  socket.on('close',code=>resolve({messages,code}));
  socket.on('unexpected-response',(_request,answer)=>resolve({messages,code:answer.statusCode??0}));
  socket.on('error',()=>{});
 });
}
/** The Guest link's secret, from the address the Add-on answered. */
const secretOf=(link:string)=>/^\/join#code=([a-f0-9]{64})$/.exec(link)?.[1]??'';
/** Claims a Guest link as a new person, as the join page's form sends it: the context is then signed in as them. */
async function claimed(browser:Browser,secret:string,name:string,email:string) {
 const context=await browser.newContext({viewport:{width:1280,height:800}});
 const answer=await context.request.post('/join/submit',{form:{code:secret,name,email,password,confirm:password,language:'en'},maxRedirects:0});
 return {context,answer};
}
const guestStanding=(email:string)=>laneRows(`select g.removed_at is null as active,g.person_id as id from public.company_guests g join auth.users u on u.id=g.person_id where lower(u.email)='${email}'`)[0] as {active:boolean,id:string}|undefined;

test('through the gate, a board Admin invites a Guest by email, who lands on that board alone and reaches nothing else of gtmworks; a Company Administrator lists and removes them, and their sockets close within five seconds',async({browser})=>{
 const admin=await signedIn(browser,'reviewer@example.com');
 const member=await signedIn(browser,'manager@example.com');
 const observer=await signedIn(browser,'multi@example.com');
 const owner=await signedIn(browser,'omar@example.com');
 const contexts=[admin.context,member.context,observer.context,owner.context];
 try {
  // Three boards of the Company: a private one the Guest is invited to, the Company's, and a public one.
  const board=(await call(admin.request,'POST','boards',{name:'Client plan',visibility:'private'})).body.id as string;
  const companyBoard=(await call(admin.request,'POST','boards',{name:'Internal plan',visibility:'company'})).body.id as string;
  const publicBoard=(await call(admin.request,'POST','boards',{name:'Public plan',visibility:'public'})).body.id as string;
  const list=(await call(admin.request,'POST',`boards/${board}/lists`,{name:'Briefs'})).body.id as string;
  expect((await call(admin.request,'POST',`boards/${board}/members`,{person:people.manager,role:'member'})).status).toBe(201);
  expect((await call(admin.request,'POST',`boards/${board}/members`,{person:people.multi,role:'observer'})).status).toBe(201);

  // An email of nobody in the Company is no person to add; it is a Guest to invite, as a Member or an Observer alone.
  const email='sara.guest@example.com';
  expect(await call(admin.request,'POST',`boards/${board}/members`,{email,role:'member'})).toEqual({status:404,body:{error:'noSuchPerson'}});
  const before=Number(laneRows(`select count(*)::int as n from plan_board.activity where board_id='${board}'`)[0].n);
  for(const [body,refused] of [[{email,role:'admin'},{status:400,body:{error:'guestNotAdmin'}}],[{email:'not an email',role:'member'},{status:400,body:{error:'emailInvalid'}}],
   [{email:'MANAGER@example.com',role:'member'},{status:409,body:{error:'personInCompany'}}],[{email,role:'owner'},{status:400,body:{error:'roleInvalid'}}]] as const) {
   expect(await call(admin.request,'POST',`boards/${board}/guests`,body),JSON.stringify(body)).toEqual(refused);
  }
  // Only a board Admin invites: a Member and an Observer of the board are refused, and so is a Member of the Company not on it.
  expect(await call(member.request,'POST',`boards/${board}/guests`,{email,role:'member'})).toEqual({status:403,body:{error:'adminOnly'}});
  expect(await call(observer.request,'POST',`boards/${board}/guests`,{email,role:'member'})).toEqual({status:403,body:{error:'adminOnly'}});
  expect(Number(laneRows(`select count(*)::int as n from plan_board.activity where board_id='${board}'`)[0].n)).toBe(before);
  const invited=await call(admin.request,'POST',`boards/${board}/guests`,{email:` ${email.toUpperCase()} `,role:'member'});
  expect(invited.status).toBe(201);
  expect({...invited.body,link:undefined}).toEqual({email,role:'member',link:undefined});
  const secret=secretOf(invited.body.link);
  expect(secret).toHaveLength(64);
  // gtmworks keeps the link's hash alone, of the Guest kind, with no Role, its label the email; the Add-on keeps the board
  // and the role it gives. The invitation is in the activity its Admins read, and in no one else's.
  expect(laneRows(`select kind,role,label,used_at is null as unused,made_by from public.company_links where kind='guest'`)).toEqual([{kind:'guest',role:null,label:email,unused:true,made_by:people.reviewer}]);
  expect(laneRows(`select board_id,role,email from plan_board.guest_invitations`)).toEqual([{board_id:board,role:'member',email}]);
  // A second invitation for the same email, to another board, waits on a link of its own: claiming one link puts them on
  // its board alone, and the other link still waits.
  const pending=secretOf((await call(admin.request,'POST',`boards/${publicBoard}/guests`,{email,role:'observer'})).body.link);
  expect(laneRows(`select count(*)::int as n from public.company_links where secret_hash like '%${secret}%'`)[0].n).toBe(0);
  expect((await call(admin.request,'GET',`boards/${board}/activity`)).body.map((entry:{kind:string})=>entry.kind)).toContain('guest.invited');
  expect((await call(member.request,'GET',`boards/${board}/activity`)).body.map((entry:{kind:string})=>entry.kind)).not.toContain('guest.invited');

  // The link's page says it makes a Guest; claiming it makes the account and sends them to the Plan board.
  const check=await admin.request.post('/join/submit',{form:{code:secret,check:'1'}});
  expect(await check.json()).toEqual({company:'RS Learning',role:'guest',member:true});
  const {context:guestContext,answer}=await claimed(browser,secret,'Sara Guest',email);
  contexts.push(guestContext);
  expect(answer.status()).toBe(303);
  expect(new URL(answer.headers().location).pathname).toBe(frame);
  const guest=guestContext.request;
  expect(guestStanding(email)?.active).toBe(true);
  const guestId=guestStanding(email)!.id;
  // A link is spent once.
  expect((await (await browser.newContext()).request.post('/join/submit',{form:{code:secret,name:'Again',email:'again@example.com',password,confirm:password,language:'en'},maxRedirects:0})).status()).toBe(410);
  // An active Member of the Company is told so and spends nothing (a second link, for an email typed before they joined).
  const second=secretOf((await call(admin.request,'POST',`boards/${companyBoard}/guests`,{email:'later@example.com',role:'observer'})).body.link);
  expect(await (await member.request.post('/join/submit',{form:{code:second,check:'1'}})).json()).toEqual({company:'RS Learning',role:'guest',member:true});

  // Signed in, a Guest lands on the Plan board: the root of gtmworks sends them there.
  const landing=await guest.get('/',{maxRedirects:0});
  expect([landing.status(),new URL(landing.headers().location??'',origin()).pathname]).toEqual([307,frame]);
  // On the Plan board, the board they were invited to, as a Member, and no other: not the Company's, not a public one.
  expect((await call(guest,'GET','me')).body.role).toBe('guest');
  expect((await call(guest,'GET','boards')).body.map((one:{id:string})=>one.id)).toEqual([board]);
  expect((await call(guest,'GET',`boards/${board}`)).body.you).toEqual({role:'member',member:true});
  expect(laneRows(`select kind,after from plan_board.activity where board_id='${board}' and kind='member.joined'`)).toEqual([{kind:'member.joined',after:{person:guestId,role:'member',guest:true}}]);
  expect(laneRows('select board_id,email from plan_board.guest_invitations order by email')).toEqual([{board_id:companyBoard,email:'later@example.com'},{board_id:publicBoard,email}]);
  expect((await call(guest,'POST',`boards/${board}/lists`,{name:'From Sara'})).status).toBe(201);
  expect((await call(guest,'POST',`lists/${list}/cards`,{name:'First draft'})).status).toBe(201);
  // What a Member of the board may not do, a Guest may not either; and they make no board of the Company.
  expect(await call(guest,'PATCH',`boards/${board}`,{visibility:'company'})).toEqual({status:403,body:{error:'adminOnly'}});
  expect(await call(guest,'POST','boards',{name:'Mine'})).toEqual({status:403,body:{error:'readOnly'}});
  for(const other of [companyBoard,publicBoard]) {
   for(const [method,path,body] of [['GET',`boards/${other}`],['GET',`boards/${other}/members`],['GET',`boards/${other}/activity`],['POST',`boards/${other}/lists`,{name:'x'}],['POST',`boards/${other}/requests`]] as Array<[string,string,unknown]>) {
    expect((await call(guest,method,path,body)).status,`${method} ${path}`).toBe(404);
   }
   for(const path of [`${addon}/b/${other}`,`${frame}/b/${other}`]) expect((await guest.get(path)).status(),path).toBe(404);
  }
  // A board's invite link is the Company's Members' alone.
  const token=(await call(admin.request,'PUT',`boards/${companyBoard}/link`,{role:'member'})).body.token as string;
  expect((await guest.get(`${addon}/join/${token}`)).status()).toBe(404);
  expect((await guest.post(`${addon}/join/${token}`)).status()).toBe(404);
  // Their own board's page opens through the frame and inside it; the Guests page is not theirs.
  expect((await guest.get(`${frame}/b/${board}`)).status()).toBe(200);
  expect((await guest.get(`${addon}/b/${board}`)).status()).toBe(200);
  expect((await guest.get(`${addon}/guests`)).status()).toBe(404);
  expect(await call(guest,'GET','guests')).toEqual({status:403,body:{error:'adminOnly'}});

  // Every other page of gtmworks is the missing page to a Guest: Conversations, Agents, the Agents' board, settings.
  for(const path of ['/c/rs-learning/home','/c/rs-learning/conversations','/c/rs-learning/agents','/c/rs-learning/work/board','/c/rs-learning/settings','/c/rs-learning/team','/c/rs-learning/log','/c/rs-learning/hermes']) {
   expect((await guest.get(path,{maxRedirects:0})).status(),path).toBe(404);
  }
  // Its API routes refuse them, and the Agents never reach them: no Agent of the Company is listed or opened.
  // Each answers as it answers anyone outside the Company: the missing page, or the Apps' own refusal (403 appsNotAllowed).
  for(const [path,status] of [[`/api/hermes-agents?company=${company}`,404],[`/api/sidebar?company=${company}`,404],[`/api/company-apps?company=${company}`,403],[`/api/conversations?company=${company}`,404]] as const) {
   const refused=await guest.get(path,{maxRedirects:0});
   expect(refused.status(),path).toBe(status);
   expect(await refused.text(),path).not.toMatch(/Lead|"agents?"\s*:\s*\[\s*\{/);
  }
  // Its sockets too: the Agents' board's stream, the Engine dashboard's, and the Plan board's of a board they are not on.
  const cookie=await cookieOf(guestContext);
  // The Agents' board's stream answers a refusal as its close code, 4404, once upgraded, and sends nothing first.
  expect(await closedWith(`/api/board/events?company=${company}`,cookie)).toEqual({messages:0,code:4404});
  expect(await upgrade(`${origin()}/c/rs-learning/hermes/api/ws`,cookie)).toBe(404);
  for(const other of [companyBoard,publicBoard]) expect(await upgrade(`${origin()}${addon}/live?board=${other}`,cookie),other).toBe(404);
  expect(await upgrade(`${origin()}${addon}/live?board=${board}`,cookie)).toBe(101);
  // The database answers them nothing of the Company's own rows either.
  const config=await (await guest.get('/api/config')).json();
  const {createServerClient}=await import('@supabase/ssr');
  const cookies=await guestContext.cookies();
  const db=createServerClient(config.url,config.anonKey,{cookieOptions:config.cookieOptions,cookies:{getAll:()=>cookies,setAll:()=>{}}});
  for(const table of ['companies','members','hermes_agents','conversations','company_log']) expect((await db.from(table).select('*')).data,table).toEqual([]);
  expect((await db.rpc('guest_companies')).data).toEqual([{id:company,slug:'rs-learning',name:'RS Learning'}]);

  // Once a Guest, an Admin of another board adds them by name, as a Member or an Observer, never an Admin.
  const found=(await call(admin.request,'GET',`boards/${companyBoard}/people?q=Sara`)).body;
  expect(found).toEqual([{id:guestId,name:'Sara Guest',companyRole:'guest'}]);
  expect(await call(admin.request,'POST',`boards/${companyBoard}/members`,{person:guestId,role:'admin'})).toEqual({status:400,body:{error:'guestNotAdmin'}});
  expect((await call(admin.request,'POST',`boards/${companyBoard}/members`,{email,role:'observer'})).status).toBe(201);
  expect(await call(admin.request,'PATCH',`boards/${companyBoard}/members/${guestId}`,{role:'admin'})).toEqual({status:400,body:{error:'guestNotAdmin'}});
  expect(await call(admin.request,'POST',`boards/${companyBoard}/guests`,{email,role:'member'})).toEqual({status:409,body:{error:'personInCompany'}});
  // Added while their removal is under way, they wait for it and are no one to add: no board is left to them after it.
  const removing=holding(`select pg_advisory_xact_lock(hashtext('plan_board.guest'),hashtext('${guestId}')); update public.company_guests set removed_at=now() where person_id='${guestId}'`,2);
  await expect.poll(sleeping).toBe(true);
  expect(await call(admin.request,'POST',`boards/${publicBoard}/members`,{person:guestId,role:'observer'})).toEqual({status:404,body:{error:'noSuchPerson'}});
  await removing;
  query(`update public.company_guests set removed_at=null where person_id='${guestId}'`);
  expect((await call(guest,'GET','boards')).body.map((one:{id:string})=>one.id).sort()).toEqual([board,companyBoard].sort());
  // A Plan card's members are picked from those who read its board: a Guest on the boards they are on alone.
  for(const [on,reads] of [[board,true],[companyBoard,true],[publicBoard,false]] as const) {
   expect((await call(admin.request,'GET',`boards/${on}`)).body.people.some((one:{id:string})=>one.id===guestId),on).toBe(reads);
  }
  expect(await call(guest,'POST',`boards/${companyBoard}/lists`,{name:'x'})).toEqual({status:403,body:{error:'readOnly'}});
  const members=(await call(admin.request,'GET',`boards/${board}/members`)).body.members;
  expect(members.find((one:{id:string})=>one.id===guestId)).toEqual({id:guestId,name:'Sara Guest',role:'member',companyRole:'guest'});

  // A Company Administrator lists the Company's Guests with their boards; nobody else does.
  expect(await call(owner.request,'GET','guests')).toEqual({status:200,body:[{id:guestId,name:'Sara Guest',boards:[{id:board,name:'Client plan',role:'member'},{id:companyBoard,name:'Internal plan',role:'observer'}]}]});
  for(const who of [admin,member]) {
   expect(await call(who.request,'GET','guests')).toEqual({status:403,body:{error:'adminOnly'}});
   expect(await call(who.request,'DELETE',`guests/${guestId}`)).toEqual({status:403,body:{error:'adminOnly'}});
   expect((await who.request.get(`${addon}/guests`)).status()).toBe(404);
  }
  expect((await owner.request.get(`${addon}/guests`)).status()).toBe(200);

  // A removal holds the Guest's arrivals: while one is under way, a request of theirs that would settle a waiting
  // invitation waits for it, so no board is added after the removal read their boards.
  const held=holding(`select pg_advisory_xact_lock(hashtext('plan_board.guest'),hashtext('${guestId}'))`,2);
  await expect.poll(sleeping).toBe(true);
  const asked=Date.now();
  expect((await call(guest,'GET','me')).status).toBe(200);
  expect(Date.now()-asked).toBeGreaterThan(1000);
  await held;

  // Made a Member while their removal runs, they are no Guest to remove: the removal is refused and takes them off nothing.
  const promoting=holding(`insert into public.members(company_id,person_id,role) values('${company}','${guestId}','contributor')`,2);
  await expect.poll(sleeping).toBe(true);
  expect(await call(owner.request,'DELETE',`guests/${guestId}`)).toEqual({status:404,body:{error:'notFound'}});
  await promoting;
  expect(laneRows(`select board_id from plan_board.members where person_id='${guestId}' order by board_id`)).toEqual([board,companyBoard].sort().map(one=>({board_id:one})));
  expect(laneRows(`select count(*)::int as n from public.company_log where action='guest_removed'`)[0].n).toBe(0);
  query(`update public.members set removed_at=now() where company_id='${company}' and person_id='${guestId}'`);
  query(`update public.company_guests set removed_at=null where person_id='${guestId}'`);

  // Removed, every socket the Guest holds closes within five seconds; they are on no board, and the gate lets them in nowhere.
  const sockets=[await openSocket(guestContext,'live'),await openSocket(guestContext,`live?board=${board}`),await openSocket(guestContext,`live?board=${companyBoard}`)];
  // An addition to a board under way first, as addMember holds it (the Guest's lock, then its row): the removal waits for
  // it and takes them off that board too.
  const adding=holding(`select pg_advisory_xact_lock(hashtext('plan_board.guest'),hashtext('${guestId}'));
   insert into plan_board.members(company_id,board_id,person_id,role,added_by) values('${company}','${publicBoard}','${guestId}','observer','${people.reviewer}')`,2);
  await expect.poll(sleeping).toBe(true);
  const removal=call(owner.request,'DELETE',`guests/${guestId}`);
  await adding;
  const removedAt=Date.now();
  expect(await removal).toEqual({status:200,body:{id:guestId}});
  for(const live of sockets) {
   await expect.poll(()=>live.closedAt,{timeout:line+2000}).not.toBeNull();
   expect(live.closedAt!-removedAt).toBeLessThan(line);
  }
  expect(guestStanding(email)?.active).toBe(false);
  expect(laneRows(`select count(*)::int as n from plan_board.members where person_id='${guestId}'`)[0].n).toBe(0);
  expect(laneRows(`select board_id,kind from plan_board.activity where kind='member.removed' and before->>'person'='${guestId}' order by board_id`)).toEqual([board,companyBoard,publicBoard].sort().map(one=>({board_id:one,kind:'member.removed'})));
  expect(laneRows(`select action,actor_id from public.company_log where action like 'guest_%' order by id`)).toEqual([
   {action:'guest_link_made',actor_id:people.reviewer},{action:'guest_link_made',actor_id:people.reviewer},{action:'guest_link_used',actor_id:guestId},{action:'guest_link_made',actor_id:people.reviewer},{action:'guest_removed',actor_id:people.omar}]);
  // The link that still waited for their email is cancelled with their standing, and its invitation is gone: it brings no
  // one back. Another email's invitation stays.
  expect((await (await browser.newContext()).request.post('/join/submit',{form:{code:pending,check:'1'},maxRedirects:0})).status()).toBe(410);
  expect(laneRows('select email from plan_board.guest_invitations')).toEqual([{email:'later@example.com'}]);
  for(const path of [`${addon}`,`${addon}/b/${board}`,`${addon}/api/me`,`${frame}/b/${board}`]) expect((await guest.get(path,{maxRedirects:0})).status(),path).toBe(404);
  expect(await upgrade(`${origin()}${addon}/live`,cookie)).toBe(404);
  expect(await call(owner.request,'DELETE',`guests/${guestId}`)).toEqual({status:404,body:{error:'notFound'}});
  expect(await call(owner.request,'GET','guests')).toEqual({status:200,body:[]});
  // Someone who was a Guest and becomes a Member is a Guest no longer, so a later removal leaves them with no standing.
  query(`update public.company_guests set removed_at=null,removed_by=null where person_id='${guestId}'`);
  expect(guestStanding(email)?.active).toBe(true);
  query(`update public.members set removed_at=null where company_id='${company}' and person_id='${guestId}'`);
  expect(guestStanding(email)?.active).toBe(false);
  query(`update public.members set removed_at=now() where company_id='${company}' and person_id='${guestId}'`);
  expect(await call(owner.request,'GET','guests')).toEqual({status:200,body:[]});
  expect((await guest.get(`${addon}/api/me`,{maxRedirects:0})).status()).toBe(404);
  // A Guest link claimed while the same person becomes a Member: the claim waits for the Member's transaction and is
  // refused, so no Guest standing is left behind their Role.
  const raced='ab'.repeat(32);
  query(`select public.plan_board_guest_link('${company}','${people.reviewer}','${email}','${raced}')`);
  const joining=holding(`update public.members set removed_at=null where company_id='${company}' and person_id='${guestId}'`,2);
  await expect.poll(sleeping).toBe(true);
  expect(()=>query(`select public.claim_invite_link('${raced}','${guestId}',null,null)`)).toThrow(/alreadyMember/);
  await joining;
  expect(guestStanding(email)?.active).toBe(false);
  // A Member removed from the Company and invited back as a Guest is on the board they were invited to alone: a board they
  // were on as a Member is not theirs, and they are taken off it when they arrive.
  query(`update public.members set removed_at=now() where company_id='${company}' and person_id='${people.multi}'`);
  const back=secretOf((await call(admin.request,'POST',`boards/${companyBoard}/guests`,{email:'multi@example.com',role:'observer'})).body.link);
  query(`select public.claim_invite_link('${createHash('sha256').update(back).digest('hex')}','${people.multi}',null,null)`);
  // Their old board's row 400 microseconds before their Guest standing began, in the same millisecond: still before it.
  query(`update public.company_guests set added_at=date_trunc('milliseconds',added_at)+interval '900 microseconds' where person_id='${people.multi}';
   update public.company_links set used_at=(select added_at from public.company_guests where person_id='${people.multi}') where kind='guest' and used_by='${people.multi}';
   update plan_board.members set added_at=(select added_at from public.company_guests where person_id='${people.multi}')-interval '400 microseconds' where person_id='${people.multi}' and board_id='${board}'`);
  expect((await call(observer.request,'GET','boards')).body.map((one:{id:string})=>one.id)).toEqual([companyBoard]);
  expect((await call(observer.request,'GET',`boards/${board}`)).status).toBe(404);
  expect(laneRows(`select board_id from plan_board.members where person_id='${people.multi}' order by board_id`)).toEqual([{board_id:companyBoard}]);
  expect(laneRows(`select after is null as gone from plan_board.activity where board_id='${board}' and kind='member.removed' and before->>'person'='${people.multi}'`)).toEqual([{gone:true}]);
  // A Member again, they are a Guest no longer, and the next journey starts with no Guest.
  query(`update public.members set removed_at=null where company_id='${company}' and person_id='${people.multi}'`);
  expect(guestStanding('multi@example.com')?.active).toBe(false);
 } finally { for(const context of contexts) await context.close(); }
});

/** The browser journey, in one language: an Admin invites a Guest from the Share dialog, the Guest joins by the link and
 * works on their board alone, a Company Administrator removes them from the Guests page, and their page closes. */
async function journey(browser:Browser,language:'en'|'ar') {
 const words=language==='ar'?ar:en, own=app[language];
 const email=`guest-${language}@example.com`, name=language==='ar'?'سارة الضيفة':'Sara Guest', boardName=language==='ar'?'خطة العميل':'Client plan';
 query(`update public.people set language='${language}' where id in ('${people.reviewer}','${people.omar}')`);
 const admin=await signedIn(browser,'reviewer@example.com');
 let guestContext:BrowserContext|null=null;
 const owner=await signedIn(browser,'omar@example.com');
 try {
  // The Admin makes a private board and invites an email of nobody in the Company: the Share dialog offers a Guest.
  const board=(await call(admin.request,'POST','boards',{name:boardName,visibility:'private'})).body.id as string;
  await admin.page.goto(`${frame}/b/${board}`);
  const shared=admin.page.frameLocator('iframe');
  await expect(shared.locator('html')).toHaveAttribute('dir',language==='ar'?'rtl':'ltr');
  await shared.getByRole('button',{name:words.share,exact:true}).click();
  await shared.getByRole('textbox',{name:words.nameOrEmail,exact:true}).fill(email);
  await shared.locator('#invite-button').click();
  await expect(shared.getByText(fill(words.guestOffer,isolated(email)))).toBeVisible();
  await expect(shared.getByLabel(fill(words.guestRole,isolated(email))).locator('option')).toHaveText([words.roleMember,words.roleObserver]);
  await shared.getByRole('button',{name:words.inviteAsGuest}).click();
  await expect(shared.getByText(fill(words.guestLinkSaid,isolated(email)))).toBeVisible();
  const address=await shared.getByLabel(fill(words.guestLink,isolated(email))).inputValue();
  expect(address).toMatch(new RegExp(`^${origin()}/join#code=[a-f0-9]{64}$`));
  await admin.page.screenshot({path:test.info().outputPath(`plan-board-guest-invite-${language}.png`)});

  // The person opens the link, is told they join as a Guest, makes their account, and lands on the Plan board.
  guestContext=await browser.newContext({viewport:{width:1280,height:800}});
  const page=await guestContext.newPage();
  await page.goto(address.replace('/join#',`/join?language=${language}#`));
  await expect(page.getByText(fill(own.joinCompanyAsGuest,'RS Learning'))).toBeVisible();
  await page.getByLabel(own.yourName,{exact:true}).fill(name);
  await page.getByLabel(own.email,{exact:true}).fill(email);
  await page.getByLabel(own.password,{exact:true}).fill(password);
  await page.getByLabel(own.confirmPassword,{exact:true}).fill(password);
  await page.getByRole('button',{name:own.joinAndSignIn}).click();
  await expect(page).toHaveURL(new RegExp(`${frame}$`));
  const inside=page.frameLocator('iframe');
  await expect(inside.locator('html')).toHaveAttribute('dir',language==='ar'?'rtl':'ltr');
  await expect(inside.getByRole('heading',{name:words.planBoards})).toBeVisible();
  // Their board and no other; no form to make one; nothing of gtmworks around it: no Shell, no Agent, no Conversation.
  await expect(inside.locator('.boards li')).toHaveCount(1);
  await expect(inside.getByRole('link',{name:fill(words.openBoard,boardName)})).toBeVisible();
  await expect(inside.locator('form.make')).toHaveCount(0);
  await expect(inside.getByRole('link',{name:words.guests})).toHaveCount(0);
  await expect(page.locator('nav')).toHaveCount(0);
  for(const said of [own.agents,own.conversations,own.settings].filter(Boolean)) await expect(page.getByText(said,{exact:true})).toHaveCount(0);
  await expect(page.getByText('Lead')).toHaveCount(0);
  await inside.getByRole('link',{name:fill(words.openBoard,boardName)}).click();
  await expect(page).toHaveURL(new RegExp(`${frame}/b/${board}$`));
  await expect(inside.getByText(fill(words.yourRole,words.roleMember))).toBeVisible();
  await expect(inside.locator('#live')).toHaveText(words.live);
  const listName=language==='ar'?'أفكار سارة':'Sara’s ideas';
  await inside.getByRole('button',{name:`+ ${words.addList}`}).click();
  await inside.getByRole('textbox',{name:words.listName}).fill(listName);
  await inside.getByRole('textbox',{name:words.listName}).press('Enter');
  await expect(inside.locator('.list-name',{hasText:listName})).toBeVisible();
  await page.screenshot({path:test.info().outputPath(`plan-board-guest-board-${language}.png`)});
  // In the Share dialog they and the Admin see them marked a Guest.
  await inside.getByRole('button',{name:words.share,exact:true}).click();
  await expect(inside.locator('#share [data-member]').filter({hasText:words.guest})).toHaveCount(1);
  await inside.getByRole('button',{name:words.close}).click();

  // Anything else of gtmworks is the missing page to them.
  const missing=await guestContext.newPage();
  for(const path of ['/c/rs-learning/home','/c/rs-learning/conversations','/c/rs-learning/agents','/c/rs-learning/settings']) {
   expect((await missing.goto(path))?.status(),path).toBe(404);
  }
  await missing.close();

  // The Company Administrator opens the Guests page from the Plan board and removes them.
  await owner.page.goto(frame);
  const guests=owner.page.frameLocator('iframe');
  await guests.getByRole('link',{name:words.guests}).click();
  await expect(guests.getByRole('heading',{name:words.guestsTitle})).toBeVisible();
  const row=guests.locator('[data-guest]').filter({hasText:name});
  await expect(row.getByRole('link',{name:boardName})).toBeVisible();
  await expect(row.getByText(words.roleMember)).toBeVisible();
  await owner.page.screenshot({path:test.info().outputPath(`plan-board-guests-${language}.png`)});
  const removed=Date.now();
  await row.getByRole('button',{name:fill(words.removeGuestNamed,name)}).click();
  await expect(guests.locator('.said[role=status]')).toHaveText(fill(words.guestRemoved,name));
  await expect(guests.locator('[data-guest]')).toHaveCount(0);
  await expect(guests.getByText(words.noGuests)).toBeVisible();
  // The Guest's open board is cut off within five seconds, and loaded again it is the missing page.
  await expect(inside.locator('#live')).toHaveText(words.liveClosed,{timeout:line+2000});
  expect(Date.now()-removed).toBeLessThan(line+1000);
  expect((await page.reload())?.status()).toBe(404);
 } finally {
  query(`update public.people set language='en' where id in ('${people.reviewer}','${people.omar}')`);
  await admin.context.close(); await owner.context.close(); await guestContext?.close();
 }
}

test('an Admin invites a Guest from the Share dialog, who joins and works on that board alone, until a Company Administrator removes them, in English',async({browser})=>{ await journey(browser,'en'); });
test('an Admin invites a Guest from the Share dialog, who joins and works on that board alone, until a Company Administrator removes them, in Arabic',async({browser})=>{ await journey(browser,'ar'); });
