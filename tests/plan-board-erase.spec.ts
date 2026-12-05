import { test, expect, freshSeed, laneRows } from './fresh-seed';
import type { APIRequestContext, Browser } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { createServer, connect, type Socket } from 'node:net';
import { dbContainerOf, portOf } from './lane.mjs';
import { signIn } from './sign-in';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// #1628: a Plan board write that gtmworks's gate let through before an Administrator turned the Add-on off can no longer
// land after the Company's data is erased (addons/plan-board/db.mjs, erase): erase takes the Company's lock alone, every
// person's transaction takes it shared and goes on only while the Plan board is still on. A write already holding it is
// waited for and erased with the rest; one that comes after is refused. Either way the Company's data is gone, and a
// reinstall starts empty.
const rsLearning='10000000-0000-0000-0000-000000000001', omar='20000000-0000-0000-0000-000000000001';
const addon='/c/rs-learning/plan/addon';
const psql=['exec','-i',dbContainerOf(),'psql','-U','supabase_admin','-d','postgres','-v','ON_ERROR_STOP=1'];
const query=(sql:string)=>execFileSync('docker',[...psql,'-Atqc',sql],{encoding:'utf8'}).trim();

test.describe.configure({mode:'serial'});
test.beforeAll(async({},testInfo)=>{ freshSeed(testInfo); });

async function signedIn(browser:Browser) {
 const context=await browser.newContext();
 const page=await context.newPage();
 await signIn(page,'omar@example.com','/c/rs-learning/plan');
 const origin=new URL(page.url()).origin;
 const cookie=(await context.cookies()).map(one=>`${one.name}=${one.value}`).join('; ');
 return {context,request:page.request,origin,cookie};
}
/** One call of the Add-on's API through the gate. */
async function call(request:APIRequestContext,method:string,path:string,body?:unknown) {
 const answer=await request.fetch(`${addon}/api/${path}`,{method,headers:body===undefined?{}:{'content-type':'application/json'},data:body===undefined?undefined:JSON.stringify(body)});
 return {status:answer.status(),text:await answer.text()};
}
/**
 * A way to the lane's database that can be held: what the Add-on's store sends while it is held waits here, and goes on
 * when it is let go. A store connected through it is the Add-on's program after gtmworks's gate let a request through,
 * with the request held on its way to the database (the gate reads the whole body before it passes a request on, so a
 * request cannot be held inside the Add-on any other way).
 */
async function heldWay() {
 let held=false;
 const waiting:Array<()=>void>=[];
 const sockets=new Set<Socket>();
 const server=createServer(client=>{
  const database=connect(portOf('db'),'127.0.0.1');
  sockets.add(client).add(database);
  client.on('data',part=>{ if(held) { client.pause(); waiting.push(()=>{ database.write(part); client.resume(); }); } else database.write(part); });
  database.pipe(client);
  for(const end of [client,database]) end.on('error',()=>{ client.destroy(); database.destroy(); }).on('close',()=>{ client.destroy(); database.destroy(); });
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const {port}=server.address() as {port:number};
 return {
  url:`postgresql://plan_board:plan-board-local@127.0.0.1:${port}/postgres`,
  hold:()=>{ held=true; },
  letGo:()=>{ held=false; for(const go of waiting.splice(0)) go(); },
  close:()=>{ for(const socket of sockets) socket.destroy(); server.close(); },
 };
}
/** What the Company has in the Add-on's schema: its boards, its people's settings and its activity. */
const held=()=>laneRows(`select (select count(*) from plan_board.boards where company_id='${rsLearning}')::int as boards,
 (select count(*) from plan_board.person_settings where company_id='${rsLearning}')::int as settings,
 (select count(*) from plan_board.activity where company_id='${rsLearning}')::int as activity`)[0];
/**
 * The Plan board turned off for the Company, then its data asked to be deleted, each in its own transaction, as the
 * Add-ons page does it (public.remove_addon, then public.delete_addon_data, which refuses while it is on).
 */
function turnOffAndDelete() {
 query(`update public.company_addons set turned_on=false,changed_at=now() where company_id='${rsLearning}' and addon='plan-board'`);
 query(`insert into public.addon_erasures(company_id,addon,requested_by) values('${rsLearning}','plan-board','${omar}')`);
}
/** Whether the Add-on has erased the Company's data (it looks every two seconds, scripts/web.sh). */
const erased=()=>query(`select erased_at is not null from public.addon_erasures where company_id='${rsLearning}' order by id desc limit 1`)==='t';
/** The Add-on's store (addons/plan-board/db.mjs), an ES module of the Add-on's own, read as one. */
const storeAt=async(url:string)=>(await import(pathToFileURL(resolve('addons/plan-board/db.mjs')).href) as typeof import('../addons/plan-board/db.mjs')).boardStore(url);
const turnOn=()=>query(`update public.company_addons set turned_on=true,changed_at=now() where company_id='${rsLearning}' and addon='plan-board'`);

test('writes the gate let through before the Plan board was turned off, reaching the database after its data was erased, are refused and leave nothing; a reinstall starts empty',async({browser})=>{
 const at=await signedIn(browser);
 const way=await heldWay();
 const store=await storeAt(way.url);
 try {
  // A board with a list, and colour-blind mode on: the Company's data.
  const board=JSON.parse((await call(at.request,'POST','boards',{name:'Launch'})).text).id as string;
  expect((await call(at.request,'POST',`boards/${board}/lists`,{name:'Ideas'})).status).toBe(201);
  expect((await call(at.request,'PUT','me/settings',{colourBlind:true})).status).toBe(200);
  // Two writes the gate let through while it is on, held on their way to the database: a new board, and colour-blind
  // mode set again. Before #1628 both landed after the erasure, dated after its request, and stayed.
  const by={person:omar,company:rsLearning,role:'owner'};
  await store.settings(by);
  way.hold();
  const making=store.make(by,'Late board').then(()=>'made',error=>error);
  const setting=store.changeSettings(by,{colourBlind:true}).then(()=>'set',error=>error);
  turnOffAndDelete();
  await expect.poll(erased,{timeout:15000}).toBe(true);
  expect(held()).toEqual({boards:0,settings:0,activity:0});
  // They reach the database now, after the erasure was acknowledged: each is refused as the gate now refuses it, and
  // neither leaves a board, a setting or an activity entry.
  way.letGo();
  for(const write of [await making,await setting]) expect(write).toMatchObject({status:404,reason:'notFound'});
  expect(held()).toEqual({boards:0,settings:0,activity:0});
  // Installed again, the Plan board starts empty: no board, and no colour-blind setting (the store's default, off).
  turnOn();
  expect(await (await at.request.get(`${addon}/`)).text()).toContain('No Plan boards yet.');
  expect(await store.settings(by)).toEqual({colourBlind:false});
  expect(held()).toEqual({boards:0,settings:0,activity:0});
 } finally { way.letGo(); await store.end(); way.close(); await at.context.close(); }
});

test('a write already under way when the erase runs is waited for and erased with the rest; a reinstall starts empty',async({browser})=>{
 const at=await signedIn(browser);
 try {
  const board=JSON.parse((await call(at.request,'POST','boards',{name:'Launch'})).text).id as string;
  expect((await call(at.request,'POST',`boards/${board}/lists`,{name:'Ideas'})).status).toBe(201);
  expect((await call(at.request,'PUT','me/settings',{colourBlind:false})).status).toBe(200);
  // The person's setting held by another transaction: the write below starts and waits on it, inside its own.
  const holder=spawn('docker',[...psql,'-At'],{stdio:['pipe','pipe','inherit']});
  let said='';
  holder.stdout.setEncoding('utf8').on('data',part=>{ said+=part; });
  holder.stdin.write(`begin;\nselect 1 from plan_board.person_settings where company_id='${rsLearning}' and person_id='${omar}' for update;\nselect 'held';\n`);
  await expect.poll(()=>said.includes('held')).toBe(true);
  const setting=at.request.fetch(`${addon}/api/me/settings`,{method:'PUT',headers:{'content-type':'application/json'},data:JSON.stringify({colourBlind:true})});
  const waiting=()=>Number(query(`select count(*) from pg_stat_activity where usename='plan_board' and wait_event_type='Lock' and wait_event='transactionid'`));
  await expect.poll(waiting).toBe(1);
  turnOffAndDelete();
  // The erase waits for the write: nothing is acknowledged while it is under way.
  await expect.poll(()=>Number(query(`select count(*) from pg_stat_activity where usename='plan_board' and wait_event='advisory'`)),{timeout:10000}).toBe(1);
  expect(erased()).toBe(false);
  holder.stdin.end('commit;\n');
  expect((await setting).status()).toBe(200);
  await expect.poll(erased,{timeout:15000}).toBe(true);
  expect(held()).toEqual({boards:0,settings:0,activity:0});
  turnOn();
  expect(await (await at.request.get(`${addon}/`)).text()).toContain('No Plan boards yet.');
  expect(held()).toEqual({boards:0,settings:0,activity:0});
 } finally { await at.context.close(); }
});
