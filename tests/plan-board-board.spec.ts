import { test, expect, freshSeed, laneRows } from './fresh-seed';
import type { APIRequestContext, Browser, FrameLocator, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dbContainerOf } from './lane.mjs';
import { signIn } from './sign-in';

// #1368 (spec #1365, stories 12, 25, 26, 30, 31): the Plan board's boards, lists and Plan cards, each change an entry of
// the board's activity. First at the Add-on's own HTTP interface, reached through gtmworks's gate as a signed-in person
// (every write, as a Member who may make it, a Viewer who may not and a Member of another Company), then as a person
// sees it in the browser, in English and in Arabic.
const reviewer='20000000-0000-0000-0000-000000000003';
const frame='/c/rs-learning/plan', addon='/c/rs-learning/plan/addon';
const en=JSON.parse(readFileSync('addons/plan-board/messages/en.json','utf8')) as Record<string,string>;
const ar=JSON.parse(readFileSync('addons/plan-board/messages/ar.json','utf8')) as Record<string,string>;
const query=(sql:string)=>execFileSync('docker',['exec','-i',dbContainerOf(),'psql','-U','supabase_admin','-d','postgres','-v','ON_ERROR_STOP=1','-qc',sql],{encoding:'utf8'});
const fill=(said:string,...values:string[])=>said.replace(/\{(\d+)\}/g,(_,index)=>values[Number(index)]??'');

test.describe.configure({mode:'serial'});
test.beforeAll(async({},testInfo)=>{ freshSeed(testInfo); });

async function signedIn(browser:Browser,email:string,path=frame,viewport={width:1280,height:800}) {
 const context=await browser.newContext({viewport});
 const page=await context.newPage();
 await signIn(page,email,path);
 return {context,page};
}
/** One call of the Add-on's API through the gate, as its page makes it. */
async function call(request:APIRequestContext,method:string,path:string,body?:unknown,prefix=addon) {
 const answer=await request.fetch(`${prefix}/api/${path}`,{method,headers:body===undefined?{}:{'content-type':'application/json'},data:body===undefined?undefined:JSON.stringify(body)});
 const text=await answer.text();
 return {status:answer.status(),body:text?JSON.parse(text):null};
}
type Entry={id:number,kind:string,at:string,list:string|null,card:string|null,before:unknown,after:unknown,person:{id:string,name:string}};
const activity=async(request:APIRequestContext,board:string)=>(await call(request,'GET',`boards/${board}/activity`)).body as Entry[];

test('through the gate, every write of a board, a list and a Plan card is made and is an activity entry with its author, time and before and after',async({browser})=>{
 const {context,page}=await signedIn(browser,'reviewer@example.com');
 const request=page.request;
 try {
  const started=Date.now();
  const made=await call(request,'POST','boards',{name:'  Content plan  '});
  expect(made.status).toBe(201);
  expect(made.body.name).toBe('Content plan');
  const board=made.body.id;
  expect((await call(request,'GET','boards')).body.map((one:{name:string})=>one.name)).toEqual(['Content plan']);
  // Lists: each added at the end.
  const ideas=(await call(request,'POST',`boards/${board}/lists`,{name:'Ideas'})).body;
  const doing=(await call(request,'POST',`boards/${board}/lists`,{name:'In progress'})).body;
  const done=(await call(request,'POST',`boards/${board}/lists`,{name:'Done'})).body;
  // Where they stand, as the REA reading records it (data-model.md): the first at 2^47, each next one 16384 on.
  expect([ideas.position,doing.position,done.position]).toEqual([2**47,2**47+16384,2**47+2*16384]);
  // Renamed, moved first, archived and restored.
  expect((await call(request,'PATCH',`lists/${doing.id}`,{name:'Doing'})).body.name).toBe('Doing');
  expect((await call(request,'PATCH',`lists/${done.id}`,{position:ideas.position/2})).status).toBe(200);
  expect((await call(request,'PATCH',`lists/${ideas.id}`,{archived:true})).body.archivedAt).not.toBeNull();
  let read=(await call(request,'GET',`boards/${board}`)).body;
  expect(read.lists.map((list:{name:string})=>list.name)).toEqual(['Done','Doing']);
  expect(read.archivedLists.map((list:{name:string})=>list.name)).toEqual(['Ideas']);
  expect((await call(request,'PATCH',`lists/${ideas.id}`,{archived:false})).body.archivedAt).toBeNull();
  // Plan cards: at the end, at the top, and at a position between two others.
  const one=(await call(request,'POST',`lists/${ideas.id}/cards`,{name:'One'})).body;
  const two=(await call(request,'POST',`lists/${ideas.id}/cards`,{name:'Two',at:'end'})).body;
  const zero=(await call(request,'POST',`lists/${ideas.id}/cards`,{name:'Zero',at:'top'})).body;
  const half=(await call(request,'POST',`lists/${ideas.id}/cards`,{name:'Half',position:(zero.position+one.position)/2})).body;
  expect(half.position).toBe((zero.position+one.position)/2);
  // A move within the list, between two others, and one to another list.
  expect((await call(request,'PATCH',`cards/${two.id}`,{position:(zero.position+half.position)/2})).status).toBe(200);
  expect((await call(request,'PATCH',`cards/${one.id}`,{list:doing.id,position:65536})).body.list).toBe(doing.id);
  read=(await call(request,'GET',`boards/${board}`)).body;
  expect(read.lists.map((list:{name:string,cards:{name:string}[]})=>[list.name,list.cards.map(card=>card.name)]))
   .toEqual([['Done',[]],['Ideas',['Zero','Two','Half']],['Doing',['One']]]);
  // Two was moved between Zero and Half, which was added between Zero and One.
  // A change to what it already is writes nothing.
  expect((await call(request,'PATCH',`lists/${doing.id}`,{name:'Doing'})).status).toBe(200);
  // Every change, newest first, by the Contributor, now, with its values before and after.
  const entries=await activity(request,board);
  expect(entries.map(entry=>[entry.kind,entry.before,entry.after])).toEqual([
   ['card.moved',{list:ideas.id,position:one.position},{list:doing.id,position:65536}],
   ['card.moved',{list:ideas.id,position:two.position},{list:ideas.id,position:(zero.position+half.position)/2}],
   ['card.created',null,{name:'Half',list:ideas.id,position:half.position}],
   ['card.created',null,{name:'Zero',list:ideas.id,position:zero.position}],
   ['card.created',null,{name:'Two',list:ideas.id,position:two.position}],
   ['card.created',null,{name:'One',list:ideas.id,position:one.position}],
   ['list.restored',{archived:true},{archived:false}],
   ['list.archived',{archived:false},{archived:true}],
   ['list.moved',{position:done.position},{position:ideas.position/2}],
   ['list.renamed',{name:'In progress'},{name:'Doing'}],
   ['list.created',null,{name:'Done',position:done.position}],
   ['list.created',null,{name:'In progress',position:doing.position}],
   ['list.created',null,{name:'Ideas',position:ideas.position}],
   ['board.created',null,{name:'Content plan',visibility:'company'}],
  ]);
  for(const entry of entries) {
   expect(entry.person).toEqual({id:reviewer,name:'مراجع'});
   expect(Date.parse(entry.at)).toBeGreaterThanOrEqual(started-2000);
   expect(Date.parse(entry.at)).toBeLessThanOrEqual(Date.now()+2000);
  }
  expect(entries.filter(entry=>entry.kind.startsWith('card.')).every(entry=>entry.card)).toBe(true);
  expect(entries.filter(entry=>entry.kind.startsWith('list.')).every(entry=>entry.list)).toBe(true);
  // The record is the Add-on's own, in its schema of gtmworks's database.
  expect(laneRows(`select count(*)::int as n from plan_board.activity where board_id='${board}'`)).toEqual([{n:14}]);
 } finally { await context.close(); }
});

test('through the gate, Plan cards dropped again and again into one gap stay where they were dropped, their list spread out again',async({browser})=>{
 const {context,page}=await signedIn(browser,'reviewer@example.com');
 const request=page.request;
 try {
  const board=(await call(request,'POST','boards',{name:'One gap'})).body.id;
  const list=(await call(request,'POST',`boards/${board}/lists`,{name:'Ideas'})).body.id;
  const first=(await call(request,'POST',`lists/${list}/cards`,{name:'First'})).body;
  const last=(await call(request,'POST',`lists/${list}/cards`,{name:'Last'})).body;
  // Each card is dropped just after the first, so the gap halves each time until two positions would come too close.
  let lower=first.position as number, upper=last.position as number, spreadOut=0;
  for(let n=1;n<=24;n++) {
   const made=(await call(request,'POST',`lists/${list}/cards`,{name:`Card ${n}`,position:(lower+upper)/2})).body;
   if(made.spreadOut) {
    // The answer says where each card of the list stands now, the dropped one included, in the order they read.
    expect(made.spreadOut.find((one:{id:string,position:number})=>one.id===made.id)?.position).toBe(made.position);
    spreadOut++;
    const cards=(await call(request,'GET',`boards/${board}`)).body.lists[0].cards as Array<{name:string,position:number}>;
    lower=cards[0].position;
   }
   upper=made.position;
  }
  expect(spreadOut).toBeGreaterThan(0);
  const cards=(await call(request,'GET',`boards/${board}`)).body.lists[0].cards as Array<{name:string,position:number}>;
  expect(cards.map(card=>card.name)).toEqual(['First',...Array.from({length:24},(_,index)=>`Card ${24-index}`),'Last']);
  expect(cards.every((card,index)=>index===0||card.position-cards[index-1].position>=1)).toBe(true);
  // Spreading is not a person's change: the activity has the cards as they were made, and nothing else.
  const entries=await activity(request,board);
  expect(entries).toHaveLength(28);
  expect(entries.filter(entry=>entry.kind==='card.created')).toHaveLength(26);
 } finally { await context.close(); }
});

test('the database keeps each Company to its own boards too: the Add-on\'s role reaches only the Company its transaction names',async({browser})=>{
 const {context,page}=await signedIn(browser,'reviewer@example.com');
 try {
  const board=(await call(page.request,'POST','boards',{name:'Ours alone'})).body.id;
  await call(page.request,'POST',`boards/${board}/lists`,{name:'Ideas'});
  const rs='10000000-0000-0000-0000-000000000001', aleem='10000000-0000-0000-0000-000000000003';
  /** One statement as the Add-on's own role, in a transaction that names a Company (or none). */
  const asAddon=(company:string|null,sql:string)=>execFileSync('docker',['exec','-i',dbContainerOf(),'psql','-U','supabase_admin','-d','postgres','-v','ON_ERROR_STOP=1','-qtA'],
   {encoding:'utf8',stdio:['pipe','pipe','pipe'],input:`begin; set local role plan_board;${company?` select set_config('plan_board.company','${company}',true);`:''}\n${sql};\nrollback;`}).trim().split('\n').at(-1);
  const seen=`select (select count(*) from plan_board.boards where id='${board}')||'/'||(select count(*) from plan_board.lists where board_id='${board}')||'/'||(select count(*) from plan_board.activity where board_id='${board}')`;
  expect(asAddon(rs,seen)).toBe('1/1/2');
  expect(asAddon(aleem,seen)).toBe('0/0/0');
  expect(asAddon(null,seen)).toBe('0/0/0');
  // gtmworks's people too: the view shows only the Company the transaction names.
  const people=`select (select count(*) from plan_board.people)||'/'||(select count(*) from plan_board.people where company_id<>'${rs}')`;
  expect(asAddon(rs,people)).toMatch(/^[1-9]\d*\/0$/);
  expect(asAddon(aleem,people)).toMatch(/^[1-9]\d*\/\d+$/);
  expect(asAddon(aleem,`select count(*) from plan_board.people where company_id='${rs}'`)).toBe('0');
  expect(asAddon(null,people)).toBe('0/0');
  // Nor can it write a row of another Company than the one it named.
  expect(()=>asAddon(aleem,`insert into plan_board.boards(company_id,name,made_by) values ('${rs}','Theirs','${reviewer}')`)).toThrow(/row-level security/);
 } finally { await context.close(); }
});

test('through the gate, a write that cannot be made is refused, and refused writes leave no activity',async({browser})=>{
 const {context,page}=await signedIn(browser,'reviewer@example.com');
 const viewer=await signedIn(browser,'viewer@example.com');
 const other=await signedIn(browser,'multi@example.com','/c/aleem/home');
 try {
  const board=(await call(page.request,'POST','boards',{name:'Refusals'})).body.id;
  const list=(await call(page.request,'POST',`boards/${board}/lists`,{name:'Ideas'})).body.id;
  const shut=(await call(page.request,'POST',`boards/${board}/lists`,{name:'Shut'})).body.id;
  const card=(await call(page.request,'POST',`lists/${list}/cards`,{name:'A card'})).body.id;
  const kept=(await call(page.request,'POST',`lists/${shut}/cards`,{name:'Kept'})).body.id;
  await call(page.request,'PATCH',`lists/${shut}`,{archived:true});
  const before=(await activity(page.request,board)).length;
  // Names: missing, empty, too long; a body that is not JSON.
  for(const [path,body,reason] of [
   ['boards',{},'nameMissing'],[`boards/${board}/lists`,{name:'   '},'nameMissing'],[`boards/${board}/lists`,{name:'x'.repeat(513)},'nameTooLong'],
   [`lists/${list}/cards`,{name:'x'.repeat(16385)},'nameTooLong'],[`lists/${list}/cards`,{name:'A',at:'middle'},'atInvalid'],
   [`lists/${list}/cards`,{name:'A',at:'top',position:5},'oneChange'],[`lists/${list}/cards`,{name:'A',position:-5},'positionInvalid'],
  ] as const) expect(await call(page.request,'POST',path,body),path).toEqual({status:400,body:{error:reason}});
  const notJson=await page.request.fetch(`${addon}/api/boards`,{method:'POST',headers:{'content-type':'text/plain'},data:'name=x'});
  expect(notJson.status()).toBe(415);
  // A body past 64 KiB is answered, not cut off.
  const tooLarge=await page.request.fetch(`${addon}/api/boards`,{method:'POST',headers:{'content-type':'application/json'},data:JSON.stringify({name:'x'.repeat(70000)})});
  expect([tooLarge.status(),await tooLarge.json()]).toEqual([413,{error:'tooLarge'}]);
  // One change at a time to a list; a position must be a number above nothing.
  expect((await call(page.request,'PATCH',`lists/${list}`,{name:'A',archived:true})).body).toEqual({error:'oneChange'});
  for(const position of [0,-1,'1',null]) expect((await call(page.request,'PATCH',`cards/${card}`,{position})).body,String(position)).toEqual({error:'positionInvalid'});
  // A Plan card goes into no archived list, and into no list of another board.
  const elsewhere=(await call(page.request,'POST','boards',{name:'Elsewhere'})).body.id;
  const theirs=(await call(page.request,'POST',`boards/${elsewhere}/lists`,{name:'Theirs'})).body.id;
  expect((await call(page.request,'PATCH',`cards/${card}`,{list:shut,position:1})).body).toEqual({error:'listInvalid'});
  expect((await call(page.request,'PATCH',`cards/${card}`,{list:theirs,position:1})).body).toEqual({error:'listInvalid'});
  expect((await call(page.request,'POST',`lists/${shut}/cards`,{name:'No'})).status).toBe(404);
  // Nor does one leave an archived list: it is out of the board until its list comes back.
  expect((await call(page.request,'PATCH',`cards/${kept}`,{list,position:1})).status).toBe(404);
  // Nothing that does not exist.
  const none='0b0a0000-0000-4000-8000-00000000dead';
  for(const [method,path] of [['GET',`boards/${none}`],['POST',`boards/${none}/lists`],['PATCH',`lists/${none}`],['POST',`lists/${none}/cards`],['PATCH',`cards/${none}`]]) {
   expect((await call(page.request,method,path,method==='GET'?undefined:{name:'A',position:1})).status,`${method} ${path}`).toBe(404);
  }
  // A Viewer reads the board and changes nothing.
  expect((await call(viewer.page.request,'GET',`boards/${board}`)).status).toBe(200);
  for(const [method,path] of [['POST','boards'],['POST',`boards/${board}/lists`],['PATCH',`lists/${list}`],['POST',`lists/${list}/cards`],['PATCH',`cards/${card}`]]) {
   expect(await call(viewer.page.request,method,path,{name:'Mine',position:5}),`${method} ${path}`).toEqual({status:403,body:{error:'readOnly'}});
  }
  // A Member of another Company (Aleem), through that Company's gate (the Add-on on for it too, #1367), reaches nothing
  // of this one.
  query(`insert into public.company_addons(company_id,addon,turned_on) values ('10000000-0000-0000-0000-000000000003','plan-board',true)
   on conflict (company_id,addon) do update set turned_on=true`);
  expect((await call(other.page.request,'GET','boards',undefined,'/c/aleem/plan/addon')).body).toEqual([]);
  for(const [method,path] of [['GET',`boards/${board}`],['GET',`boards/${board}/activity`],['POST',`boards/${board}/lists`],['PATCH',`lists/${list}`],['POST',`lists/${list}/cards`],['PATCH',`cards/${card}`]]) {
   expect((await call(other.page.request,method,path,method==='GET'?undefined:{name:'Mine',position:5},'/c/aleem/plan/addon')).status,`${method} ${path}`).toBe(404);
  }
  expect((await activity(page.request,board)).length).toBe(before);
 } finally { await Promise.all([context.close(),viewer.context.close(),other.context.close()]); }
});

test('through the gate, a Plan card\'s title, members, labels and dates are set, changed and removed, each an activity entry, and its reminder is recorded for its members (#1372)',async({browser})=>{
 const {context,page}=await signedIn(browser,'reviewer@example.com');
 const viewer=await signedIn(browser,'viewer@example.com');
 const request=page.request;
 const manager='20000000-0000-0000-0000-000000000002';
 try {
  const board=(await call(request,'POST','boards',{name:'Open cards'})).body.id;
  // A board starts with six unnamed labels, as recorded.
  let read=(await call(request,'GET',`boards/${board}`)).body;
  expect(read.labels.map((label:{name:string,colour:string})=>[label.name,label.colour]))
   .toEqual([['','green'],['','yellow'],['','orange'],['','red'],['','purple'],['','blue']]);
  // The people a card's members are picked from: the Company's Members.
  expect(read.people.map((one:{id:string})=>one.id)).toEqual(expect.arrayContaining([reviewer,manager]));
  const list=(await call(request,'POST',`boards/${board}/lists`,{name:'Ideas'})).body.id;
  const card=(await call(request,'POST',`lists/${list}/cards`,{name:'Brief'})).body;
  expect(card).toMatchObject({name:'Brief',start:null,due:null,complete:false,repeat:null,reminder:null,members:[],labels:[]});
  const since=(await activity(request,board))[0].id;
  // The title, edited in place.
  expect((await call(request,'PATCH',`cards/${card.id}`,{name:'  Launch\nbrief '})).body.name).toBe('Launch brief');
  // Members: added, joined, removed; adding one already on it writes nothing.
  expect((await call(request,'POST',`cards/${card.id}/members`,{person:manager})).body.members).toEqual([manager]);
  expect((await call(request,'POST',`cards/${card.id}/members`,{person:reviewer})).body.members).toEqual([manager,reviewer]);
  expect((await call(request,'POST',`cards/${card.id}/members`,{person:reviewer})).body.members).toEqual([manager,reviewer]);
  expect((await call(request,'DELETE',`cards/${card.id}/members/${manager}`)).body.members).toEqual([reviewer]);
  // Labels: one of the board's put on, a new one made with an empty name, one changed, one taken off, one deleted.
  const green=read.labels[0].id, red=read.labels[3].id;
  expect((await call(request,'POST',`cards/${card.id}/labels`,{label:green})).body.labels).toEqual([green]);
  const made=await call(request,'POST',`boards/${board}/labels`,{name:'',colour:'sky_bold'});
  expect(made).toMatchObject({status:201,body:{name:'',colour:'sky_bold'}});
  const sky=made.body.id;
  expect((await call(request,'PATCH',`labels/${sky}`,{name:'Video',colour:'pink_subtle'})).body).toEqual({id:sky,name:'Video',colour:'pink_subtle'});
  expect((await call(request,'POST',`cards/${card.id}/labels`,{label:sky})).body.labels).toEqual([green,sky]);
  expect((await call(request,'POST',`cards/${card.id}/labels`,{label:red})).body.labels).toEqual([green,red,sky]);
  expect((await call(request,'DELETE',`cards/${card.id}/labels/${green}`)).body.labels).toEqual([red,sky]);
  expect((await call(request,'DELETE',`labels/${red}`)).status).toBe(200);
  read=(await call(request,'GET',`boards/${board}`)).body;
  expect(read.lists[0].cards[0].labels).toEqual([sky]);
  expect(read.labels).toHaveLength(6);
  // Dates: a start, a due date and time with a reminder and a weekly repeat, then changed, then taken off.
  const dates=(over:Record<string,unknown>)=>({dates:{start:null,due:null,repeat:null,reminder:null,...over}});
  let changed=(await call(request,'PATCH',`cards/${card.id}`,dates({start:'2027-01-04T07:00:00.000Z',due:'2027-01-07T08:30:00.000Z',repeat:'weekly',reminder:60,zone:'Africa/Cairo'}))).body;
  expect(changed).toMatchObject({start:'2027-01-04T07:00:00.000Z',due:'2027-01-07T08:30:00.000Z',repeat:'weekly',reminder:60,complete:false});
  // Marked done, a repeating card's dates move on a week, on Cairo's clock.
  changed=(await call(request,'PATCH',`cards/${card.id}`,{complete:true,due:'2027-01-07T08:30:00.000Z'})).body;
  expect(changed).toMatchObject({start:'2027-01-11T07:00:00.000Z',due:'2027-01-14T08:30:00.000Z',complete:false});
  // The same mark again (a second Member who saw that due date, or a retry) names a due date the card no longer has: no
  // occurrence is skipped.
  changed=(await call(request,'PATCH',`cards/${card.id}`,{complete:true,due:'2027-01-07T08:30:00.000Z'})).body;
  expect(changed).toMatchObject({due:'2027-01-14T08:30:00.000Z',complete:false});
  // Saved again from a browser in another zone with its repeat unchanged, the repeat keeps Cairo's clock.
  changed=(await call(request,'PATCH',`cards/${card.id}`,dates({start:'2027-01-11T07:00:00.000Z',due:'2027-01-14T08:30:00.000Z',repeat:'weekly',reminder:60,zone:'America/New_York'}))).body;
  expect(laneRows(`select repeat_zone from plan_board.cards where id='${card.id}'`)).toEqual([{repeat_zone:'Africa/Cairo'}]);
  changed=(await call(request,'PATCH',`cards/${card.id}`,dates({due:'2027-01-14T08:30:00.000Z',reminder:1440}))).body;
  expect(changed).toMatchObject({start:null,due:'2027-01-14T08:30:00.000Z',repeat:null,reminder:1440});
  // Not repeating, done stays done.
  expect((await call(request,'PATCH',`cards/${card.id}`,{complete:true,due:'2027-01-14T08:30:00.000Z'})).body.complete).toBe(true);
  expect((await call(request,'PATCH',`cards/${card.id}`,dates({}))).body).toMatchObject({due:null,reminder:null,complete:false});
  // Each change, newest first, by the Contributor, with its values before and after.
  const entries=(await activity(request,board)).filter(entry=>entry.id>since);
  expect(entries.map(entry=>[entry.kind,entry.before,entry.after])).toEqual([
   ['card.reminder_changed',{reminder:1440},null],
   ['card.due_changed',{due:'2027-01-14T08:30:00.000Z'},null],
   ['card.completed',{complete:false},{complete:true}],
   ['card.reminder_changed',{reminder:60},{reminder:1440}],
   ['card.repeat_changed',{repeat:'weekly'},null],
   ['card.start_changed',{start:'2027-01-11T07:00:00.000Z'},null],
   ['card.repeated',{start:'2027-01-04T07:00:00.000Z',due:'2027-01-07T08:30:00.000Z'},{start:'2027-01-11T07:00:00.000Z',due:'2027-01-14T08:30:00.000Z',repeat:'weekly'}],
   ['card.reminder_changed',null,{reminder:60}],
   ['card.repeat_changed',null,{repeat:'weekly'}],
   ['card.due_changed',null,{due:'2027-01-07T08:30:00.000Z'}],
   ['card.start_changed',null,{start:'2027-01-04T07:00:00.000Z'}],
   ['label.deleted',{label:red,name:'',colour:'red'},null],
   ['card.label_removed',{label:green,name:'',colour:'green'},null],
   ['card.label_added',null,{label:red,name:'',colour:'red'}],
   ['card.label_added',null,{label:sky,name:'Video',colour:'pink_subtle'}],
   ['label.changed',{label:sky,name:'',colour:'sky_bold'},{label:sky,name:'Video',colour:'pink_subtle'}],
   ['label.created',null,{label:sky,name:'',colour:'sky_bold'}],
   ['card.label_added',null,{label:green,name:'',colour:'green'}],
   ['card.member_removed',{person:manager},null],
   ['card.member_added',null,{person:reviewer}],
   ['card.member_added',null,{person:manager}],
   ['card.renamed',{name:'Brief'},{name:'Launch brief'}],
  ]);
  for(const entry of entries) expect(entry.person.id).toBe(reviewer);
  expect(entries.filter(entry=>entry.kind.startsWith('card.')).every(entry=>entry.card===card.id)).toBe(true);
  // A reminder whose time has come is recorded once for that due date, for the card's members.
  const soon=new Date(Date.now()+3*60_000).toISOString();
  await call(request,'POST',`cards/${card.id}/members`,{person:manager});
  await call(request,'PATCH',`cards/${card.id}`,dates({due:soon,reminder:5}));
  await expect.poll(async()=>(await call(request,'GET',`cards/${card.id}/reminders`)).body,{timeout:15000})
   .toEqual([expect.objectContaining({due:soon,reminder:5,people:[reviewer,manager]})]);
  // A new due date gets its own reminder, while the one before stays one, however often the loop looked meanwhile.
  const later=new Date(Date.now()+4*60_000).toISOString();
  await call(request,'PATCH',`cards/${card.id}`,dates({due:later,reminder:5}));
  await expect.poll(async()=>(await call(request,'GET',`cards/${card.id}/reminders`)).body,{timeout:15000})
   .toEqual([expect.objectContaining({due:later}),expect.objectContaining({due:soon})]);
  // Refused: a reminder or a repeat without a due date, a start after the due, a repeat without its zone, a date without
  // its offset, a mark of done that names no due date, a colour not of the thirty, a label of another board, a person not of the Company, two changes at once.
  const other=(await call(request,'POST','boards',{name:'Other labels'})).body.id;
  const theirs=(await call(request,'GET',`boards/${other}`)).body.labels[0].id;
  for(const [method,path,body,reason] of [
   ['PATCH',`cards/${card.id}`,dates({reminder:5}),'dueMissing'],['PATCH',`cards/${card.id}`,dates({repeat:'daily'}),'dueMissing'],
   ['PATCH',`cards/${card.id}`,dates({start:'2027-02-02T00:00:00Z',due:'2027-02-01T00:00:00Z'}),'startAfterDue'],
   ['PATCH',`cards/${card.id}`,dates({due:'2027-02-01T00:00:00Z',repeat:'daily'}),'zoneInvalid'],
   ['PATCH',`cards/${card.id}`,dates({due:'2027-02-01T00:00:00Z',reminder:7}),'reminderInvalid'],
   ['PATCH',`cards/${card.id}`,dates({due:'tomorrow'}),'dueInvalid'],
   ['PATCH',`cards/${card.id}`,dates({due:'2027-02-01T09:00:00'}),'dueInvalid'],
   ['PATCH',`cards/${card.id}`,{complete:true},'dueInvalid'],
   ['PATCH',`cards/${card.id}`,{name:'A',complete:true},'oneChange'],
   ['POST',`boards/${board}/labels`,{name:'A',colour:'gold'},'colourInvalid'],
   ['POST',`cards/${card.id}/labels`,{label:theirs},'labelInvalid'],
   ['POST',`cards/${card.id}/members`,{person:'20000000-0000-0000-0000-00000000dead'},'personInvalid'],
  ] as const) expect(await call(request,method,path,body),`${method} ${path} ${JSON.stringify(body)}`).toEqual({status:400,body:{error:reason}});
  // A Viewer changes nothing of a card, and sets their own colour-blind mode.
  for(const [method,path] of [['POST',`cards/${card.id}/members`],['DELETE',`cards/${card.id}/members/${reviewer}`],['POST',`cards/${card.id}/labels`],
   ['POST',`boards/${board}/labels`],['PATCH',`labels/${sky}`],['DELETE',`labels/${sky}`]]) {
   expect(await call(viewer.page.request,method,path,method==='DELETE'?undefined:{person:reviewer}),`${method} ${path}`).toEqual({status:403,body:{error:'readOnly'}});
  }
  expect((await call(viewer.page.request,'PUT','me/settings',{colourBlind:true})).body).toEqual({colourBlind:true});
  expect((await call(viewer.page.request,'PUT','me/settings',{colourBlind:'yes'})).body).toEqual({error:'colourBlindInvalid'});
  // A card opens at its own address, and none that is not one.
  expect((await page.request.get(`${addon}/c/${card.id}`)).status()).toBe(200);
  expect((await page.request.get(`${addon}/c/0b0a0000-0000-4000-8000-00000000dead`)).status()).toBe(404);
 } finally {
  query(`delete from plan_board.person_settings where person_id='20000000-0000-0000-0000-000000000004'`);
  await Promise.all([context.close(),viewer.context.close()]);
 }
});

// ---------- in the browser ----------
const inside=(page:Page)=>page.frameLocator('iframe');
/** A drag with the mouse from the middle of one element to a point, in steps, as a person drags. */
async function drag(page:Page,from:{x:number,y:number},to:{x:number,y:number}) {
 await page.mouse.move(from.x,from.y);
 await page.mouse.down();
 for(let step=1;step<=12;step++) await page.mouse.move(from.x+(to.x-from.x)*step/12,from.y+(to.y-from.y)*step/12);
 await page.mouse.up();
}
const middle=async(locator:ReturnType<FrameLocator['locator']>)=>{ const box=(await locator.boundingBox())!; return {x:box.x+box.width/2,y:box.y+box.height/2,box}; };
const listNames=(board:FrameLocator)=>board.locator('.list .list-name').allTextContents();
const cardNames=(board:FrameLocator,list:string)=>board.locator('.list',{has:board.locator(`.list-name:text-is("${list}")`)}).locator('.card').allTextContents();
const scrollLeft=(board:FrameLocator)=>board.locator('#canvas').evaluate(canvas=>canvas.scrollLeft);

for(const [language,t] of [['en',en],['ar',ar]] as const) {
 test(`a Member makes a board, its lists and its Plan cards, drags them, and moves sideways through it, in ${language==='en'?'English':'Arabic'}`,async({browser})=>{
  query(`update public.people set language='${language}' where id='${reviewer}'`);
  const {context,page}=await signedIn(browser,'reviewer@example.com');
  const board=inside(page);
  try {
   await expect(board.locator('html')).toHaveAttribute('dir',language==='ar'?'rtl':'ltr');
   // Making a board.
   await board.getByLabel(t.boardName).fill(`${t.planBoards} ${language}`);
   await board.getByRole('button',{name:t.makeBoard}).click();
   await expect(board.getByRole('heading',{level:1,name:`${t.planBoards} ${language}`})).toBeVisible();
   await expect(page).toHaveURL(new RegExp(`${frame}/b/[0-9a-f-]{36}$`));
   const boardId=page.url().split('/b/')[1];
   // Lists: Enter adds and keeps the composer open for the next; Escape closes it.
   await board.getByRole('button',{name:`+ ${t.addList}`}).click();
   const listName=board.getByRole('textbox',{name:t.listName});
   for(const name of ['Ideas','In progress','Done','Later']) { await listName.fill(name); await listName.press('Enter'); await expect(board.locator('.list-name',{hasText:name})).toBeVisible(); }
   await expect(listName).toBeFocused();
   await listName.press('Escape');
   await expect(board.getByRole('button',{name:`+ ${t.addAnotherList}`})).toBeVisible();
   expect(await listNames(board)).toEqual(['Ideas','In progress','Done','Later']);
   // In Arabic the first list is on the right.
   const [first,second]=await Promise.all([0,1].map(index=>board.locator('.list').nth(index).boundingBox()));
   expect(language==='ar'?first!.x>second!.x:first!.x<second!.x).toBe(true);
   // Renamed in place.
   await board.getByRole('button',{name:fill(t.renameList,'In progress')}).click();
   await board.getByRole('textbox',{name:t.listName}).fill('Doing');
   await board.getByRole('textbox',{name:t.listName}).press('Enter');
   await expect(board.getByRole('button',{name:fill(t.renameList,'Doing')})).toBeVisible();
   // Dragged by its head to the board's start: Done goes before Ideas.
   const done=await middle(board.locator('.list',{has:board.locator('.list-name:text-is("Done")')}).locator('.list-head'));
   const ideas=await middle(board.locator('.list',{has:board.locator('.list-name:text-is("Ideas")')}).locator('.list-head'));
   await drag(page,done,{x:language==='ar'?ideas.box.x+ideas.box.width-10:ideas.box.x+10,y:ideas.y});
   await expect.poll(()=>listNames(board)).toEqual(['Done','Ideas','Doing','Later']);
   // Archived from its menu, and restored from Archived items.
   await board.getByRole('button',{name:fill(t.listActions,'Later')}).click();
   await board.getByRole('menuitem',{name:t.archiveList}).click();
   await expect.poll(()=>listNames(board)).toEqual(['Done','Ideas','Doing']);
   await board.getByRole('button',{name:t.boardMenu,exact:true}).click();
   await board.getByRole('button',{name:t.archivedItems,exact:true}).click();
   await board.getByRole('tab',{name:t.archivedLists}).click();
   await board.getByRole('button',{name:fill(t.restoreList,'Later')}).click();
   await expect(board.getByText(t.noArchivedLists)).toBeVisible();
   await board.getByRole('button',{name:t.close,exact:true}).click();
   await expect.poll(()=>listNames(board)).toEqual(['Done','Ideas','Doing','Later']);
   // Plan cards at the end of Ideas, Enter adding each and keeping the composer open; then one at its top.
   const ideasList=board.locator('.list',{has:board.locator('.list-name:text-is("Ideas")')});
   await ideasList.getByRole('button',{name:`+ ${t.addCard}`}).click();
   const cardName=ideasList.getByRole('textbox',{name:t.cardName});
   for(const name of ['One','Two','Three']) { await cardName.fill(name); await cardName.press('Enter'); await expect(ideasList.locator('.card',{hasText:name})).toBeVisible(); }
   await expect(cardName).toBeFocused();
   await cardName.press('Escape');
   await ideasList.getByRole('button',{name:fill(t.listActions,'Ideas')}).click();
   await board.getByRole('menuitem',{name:t.menuAddCard}).click();
   await ideasList.getByRole('textbox',{name:t.cardName}).fill('Zero');
   await ideasList.getByRole('textbox',{name:t.cardName}).press('Enter');
   // The top composer stays below the card just added.
   await ideasList.getByRole('textbox',{name:t.cardName}).fill('Half');
   await ideasList.getByRole('textbox',{name:t.cardName}).press('Enter');
   await ideasList.getByRole('textbox',{name:t.cardName}).press('Escape');
   await expect.poll(()=>cardNames(board,'Ideas')).toEqual(['Zero','Half','One','Two','Three']);
   // Three dropped between Zero and Half; Two dropped into Doing.
   const three=await middle(ideasList.locator('.card',{hasText:'Three'}));
   const half=await middle(ideasList.locator('.card',{hasText:'Half'}));
   await drag(page,three,{x:half.x,y:half.box.y+4});
   await expect.poll(()=>cardNames(board,'Ideas')).toEqual(['Zero','Three','Half','One','Two']);
   const two=await middle(ideasList.locator('.card',{hasText:'Two'}));
   const doing=await middle(board.locator('.list',{has:board.locator('.list-name:text-is("Doing")')}).locator('.cards'));
   await drag(page,two,doing);
   await expect.poll(()=>cardNames(board,'Doing')).toEqual(['Two']);
   // After a reload every change is where it was put.
   await expect.poll(async()=>(await activity(page.request,boardId)).map(entry=>entry.kind)).toEqual(['card.moved','card.moved',
    'card.created','card.created','card.created','card.created','card.created','list.restored','list.archived','list.moved','list.renamed',
    'list.created','list.created','list.created','list.created','board.created']);
   await page.reload();
   await expect(board.locator('.card',{hasText:'Two'})).toBeVisible();
   expect(await listNames(board)).toEqual(['Done','Ideas','Doing','Later']);
   expect(await cardNames(board,'Ideas')).toEqual(['Zero','Three','Half','One']);
   expect(await cardNames(board,'Doing')).toEqual(['Two']);
   await page.screenshot({path:test.info().outputPath(`plan-board-board-${language}.png`)});
   // The board is wider than its page: Shift and the wheel move it toward its end, and dragging its background moves it
   // the way the pointer goes.
   const canvas=await middle(board.locator('#canvas'));
   const empty={x:canvas.x,y:canvas.box.y+canvas.box.height-20};
   await page.mouse.move(empty.x,empty.y);
   await page.keyboard.down('Shift');
   await page.mouse.wheel(0,300);
   await page.keyboard.up('Shift');
   const forward=language==='ar'?-1:1;
   await expect.poll(async()=>forward*await scrollLeft(board)).toBeGreaterThan(100);
   // Back at its start, the background dragged toward the board's start shows more of its end.
   await board.locator('#canvas').evaluate(canvas=>{ canvas.scrollLeft=0; });
   await drag(page,empty,{x:empty.x-forward*150,y:empty.y});
   await expect.poll(async()=>forward*await scrollLeft(board)).toBeGreaterThan(100);
  } finally {
   query(`update public.people set language='en' where id='${reviewer}'`);
   await context.close();
  }
 });
}

for(const [language,t] of [['en',en],['ar',ar]] as const) {
 test(`a Member opens a Plan card at its own address and sets its title, list, members, labels and dates, in ${language==='en'?'English':'Arabic'} (#1372)`,async({browser})=>{
  query(`update public.people set language='${language}' where id='${reviewer}'`);
  const context=await browser.newContext({viewport:{width:1280,height:900},timezoneId:'Africa/Cairo'});
  const page=await context.newPage();
  await signIn(page,'reviewer@example.com',frame);
  const request=page.request;
  try {
   const board=(await call(request,'POST','boards',{name:`Open card ${language}`})).body.id;
   const ideas=(await call(request,'POST',`boards/${board}/lists`,{name:'Ideas'})).body.id;
   await call(request,'POST',`boards/${board}/lists`,{name:'Doing'});
   const cards:Record<string,string>={};
   for(const name of ['One','Two','Three']) cards[name]=(await call(request,'POST',`lists/${ideas}/cards`,{name})).body.id;
   await page.goto(`${frame}/b/${board}`);
   const inner=inside(page);
   await expect(inner.locator('html')).toHaveAttribute('dir',language==='ar'?'rtl':'ltr');
   // A card front opens the card at its own address.
   await inner.locator(`[data-card="${cards.Two}"]`).click();
   const card=inner.getByRole('dialog',{name:'Two'});
   await expect(card).toBeVisible();
   await expect(page).toHaveURL(`${frame}/c/${cards.Two}`);
   // The title, edited in place: Enter saves it, and the card front shows it.
   await card.getByRole('textbox',{name:t.cardTitle}).fill('Two drafts');
   await card.getByRole('textbox',{name:t.cardTitle}).press('Enter');
   await expect(inner.locator(`[data-card="${cards.Two}"]`)).toHaveText('Two drafts');
   // The arrow keys go to the next and the previous card of its list.
   await page.keyboard.press('ArrowDown');
   await expect(page).toHaveURL(`${frame}/c/${cards.Three}`);
   await expect(inner.getByRole('dialog',{name:'Three'})).toBeVisible();
   await page.keyboard.press('ArrowUp');
   await page.keyboard.press('ArrowUp');
   await expect(page).toHaveURL(`${frame}/c/${cards.One}`);
   await page.keyboard.press('ArrowDown');
   // Sideways, the arrow toward the end of the line is next: right in English, left in Arabic.
   const [next,previous]=language==='ar'?['ArrowLeft','ArrowRight']:['ArrowRight','ArrowLeft'];
   await page.keyboard.press(next);
   await expect(page).toHaveURL(`${frame}/c/${cards.Three}`);
   await page.keyboard.press(previous);
   await expect(page).toHaveURL(`${frame}/c/${cards.Two}`);
   const open=inner.getByRole('dialog',{name:'Two drafts'});
   await expect(open).toBeVisible();
   // The arrows walk in place of the card's address: the browser's back closes the card, and forward opens it again.
   await page.goBack();
   await expect(open).toHaveCount(0);
   await expect(page).toHaveURL(`${frame}/b/${board}`);
   await page.goForward();
   await expect(open).toBeVisible();
   // While it is open the board behind is inert, and Tab and Shift+Tab go round the card's own controls.
   await expect(inner.locator('#canvas')).toHaveJSProperty('inert',true);
   await page.keyboard.press('Shift+Tab');
   await expect(open.locator(':focus')).toHaveCount(1);
   await page.keyboard.press('Tab');
   await expect(open.getByRole('button',{name:fill(t.moveFromList,'Ideas')})).toBeFocused();
   await open.focus();
   // Space joins the card; the Members popover adds another and the face removes them.
   await page.keyboard.press(' ');
   await expect(open.getByRole('button',{name:t.leave})).toBeVisible();
   await open.getByRole('button',{name:t.addMembers}).click();
   await open.getByRole('searchbox',{name:t.searchMembers}).fill('مدير');
   await open.getByRole('button',{name:'مدير'}).click();
   await expect(open.getByRole('button',{name:fill(t.removeCardMember,'مدير')})).toBeVisible();
   await open.getByRole('button',{name:fill(t.removeCardMember,'مدير')}).click();
   await expect(open.getByRole('button',{name:fill(t.removeCardMember,'مدير')})).toHaveCount(0);
   await expect(open.getByRole('button',{name:fill(t.removeCardMember,'مراجع')})).toBeVisible();
   // Labels: the board's six unnamed ones, one picked; a new one made with a name and a colour, then changed.
   await open.getByRole('button',{name:t.addLabels}).click();
   const labels=open.getByRole('dialog',{name:t.labels});
   await expect(labels.locator('.picks').getByRole('checkbox')).toHaveCount(6);
   await labels.getByRole('checkbox',{name:t.hueGreen}).check();
   await labels.getByRole('button',{name:t.createLabel}).click();
   await open.getByRole('textbox',{name:t.labelTitle,exact:true}).fill('Video');
   await open.getByRole('radio',{name:fill(t.shadeBold,t.hueSky)}).click();
   await open.getByRole('button',{name:t.create}).click();
   await expect(labels.getByRole('checkbox',{name:'Video'})).toBeChecked();
   await labels.getByRole('searchbox',{name:t.searchLabels}).fill('vid');
   await expect(labels.locator('.picks').getByRole('checkbox')).toHaveCount(1);
   await labels.getByRole('button',{name:fill(t.editLabel,'Video')}).click();
   await open.getByRole('textbox',{name:t.labelTitle,exact:true}).fill('Videos');
   await open.getByRole('radio',{name:fill(t.shadeSubtle,t.huePink)}).click();
   await open.getByRole('button',{name:t.save}).click();
   await expect(labels.getByRole('checkbox',{name:'Videos'})).toBeChecked();
   // Colour-blind mode: every label carries its hue's pattern, and it stays the person's after a reload.
   await labels.getByRole('checkbox',{name:t.colourBlind}).check();
   await expect(inner.locator('#board')).toHaveClass(/colour-blind/);
   await labels.getByRole('button',{name:t.close}).click();
   const chips=open.locator('.chip.label');
   await expect(chips).toHaveCount(2);
   expect(await chips.first().evaluate(chip=>getComputedStyle(chip).backgroundImage)).toMatch(/gradient/);
   // Dates: a start, a due date and time, a weekly repeat and a reminder a day before.
   await open.getByRole('button',{name:t.dates,exact:true}).click();
   const dates=open.getByRole('dialog',{name:t.dates});
   await dates.getByRole('checkbox',{name:t.startDate,exact:true}).check();
   await dates.getByLabel(t.startDateDay).fill('2027-01-04');
   await dates.getByRole('checkbox',{name:t.dueDate,exact:true}).check();
   await dates.getByLabel(t.dueDateDay).fill('2027-01-07');
   await dates.getByLabel(t.dueDateTime).fill('10:30');
   await dates.getByRole('combobox',{name:t.repeat}).selectOption({label:t.repeatWeekly});
   await dates.getByRole('combobox',{name:t.setReminder}).selectOption({label:t.reminderDay});
   await dates.getByRole('button',{name:t.save}).click();
   await expect(open.getByText(t.repeatWeekly)).toBeVisible();
   await expect(open.getByText(t.reminderDay)).toBeVisible();
   await expect.poll(async()=>(await call(request,'GET',`boards/${board}`)).body.lists[0].cards[1]).toMatchObject({
    start:'2027-01-03T22:00:00.000Z',due:'2027-01-07T08:30:00.000Z',repeat:'weekly',reminder:1440,members:[reviewer]});
   // Marked done, the weekly card's due date moves on a week. Clicked once, as a person does: the mark does not stay, as
   // the card is not left done (its next due date is not), so `check()` would click again until it saw it checked.
   const marked=page.waitForResponse(answer=>answer.request().method()==='PATCH'&&answer.url().endsWith(`/cards/${cards.Two}`));
   await open.getByRole('checkbox',{name:t.markDueComplete}).click();
   await marked;
   await expect.poll(async()=>(await call(request,'GET',`boards/${board}`)).body.lists[0].cards[1].due).toBe('2027-01-14T08:30:00.000Z');
   // Moved by pressing its list's name: to Doing.
   await open.getByRole('button',{name:fill(t.moveFromList,'Ideas')}).click();
   await open.getByRole('combobox',{name:t.list}).selectOption({label:'Doing'});
   await open.getByRole('button',{name:t.move,exact:true}).click();
   await expect(open.getByRole('button',{name:fill(t.moveFromList,'Doing')})).toBeVisible();
   await expect.poll(()=>cardNames(inner,'Doing')).toEqual(['Two drafts']);
   await page.screenshot({path:test.info().outputPath(`plan-board-open-card-${language}.png`)});
   // Escape closes it, back to the board's address; the browser's back opens it again.
   await page.keyboard.press('Escape');
   await expect(open).toHaveCount(0);
   await expect(page).toHaveURL(`${frame}/b/${board}`);
   await expect(inner.locator(`[data-card="${cards.Two}"]`)).toBeFocused();
   await page.goBack();
   await expect(inner.getByRole('dialog',{name:'Two drafts'})).toBeVisible();
   // A shared link opens the card for anyone who may see its board: here the Company's Viewer, who changes nothing.
   const viewer=await signedIn(browser,'viewer@example.com',`${frame}/c/${cards.Two}`);
   try {
    const seen=inside(viewer.page).getByRole('dialog',{name:'Two drafts'});
    await expect(seen).toBeVisible();
    await expect(seen.locator('.chip.label')).toHaveCount(2);
    await expect(seen.getByRole('button',{name:t.join})).toHaveCount(0);
    await expect(seen.getByRole('textbox')).toHaveCount(0);
   } finally { await viewer.context.close(); }
   // After a reload, everything is where it was put, and colour-blind mode stays on.
   await page.reload();
   const again=inside(page).getByRole('dialog',{name:'Two drafts'});
   await expect(again.locator('.chip.label')).toHaveCount(2);
   await expect(inside(page).locator('#board')).toHaveClass(/colour-blind/);
   // A title changed and left by pressing Close is saved, and the press closes the card.
   await again.getByRole('textbox',{name:t.cardTitle}).fill('Two final');
   const renamed=inside(page).getByRole('dialog',{name:'Two final'});
   await renamed.getByRole('button',{name:t.closeCard}).click();
   await expect(renamed).toHaveCount(0);
   await expect(inside(page).locator(`#canvas [data-card="${cards.Two}"]`)).toHaveText('Two final');
   await expect(inside(page).locator('#canvas')).toHaveJSProperty('inert',false);
   const kinds=(await activity(request,board)).map(entry=>entry.kind);
   expect(kinds.slice(0,17)).toEqual(['card.renamed','card.moved','card.repeated','card.reminder_changed','card.repeat_changed','card.due_changed','card.start_changed',
    'label.changed','card.label_added','label.created','card.label_added','card.member_removed','card.member_added','card.member_added','card.renamed',
    'card.created','card.created']);
  } finally {
   query(`update public.people set language='en' where id='${reviewer}'`);
   query(`delete from plan_board.person_settings where person_id='${reviewer}'`);
   await context.close();
  }
 });
}

test('through the gate, a Plan card keeps its members, labels and dates when its list is copied or moved to another board, a label taking the one of its name and colour there (#1372, #1380)',async({browser})=>{
 const {context,page}=await signedIn(browser,'reviewer@example.com');
 const request=page.request;
 try {
  const from=(await call(request,'POST','boards',{name:'Carried from'})).body.id as string;
  const to=(await call(request,'POST','boards',{name:'Carried to'})).body.id as string;
  const list=(await call(request,'POST',`boards/${from}/lists`,{name:'Carried'})).body.id as string;
  await call(request,'POST',`boards/${to}/lists`,{name:'There'});
  const card=(await call(request,'POST',`lists/${list}/cards`,{name:'Brief'})).body.id as string;
  const labelsOf=async(board:string)=>(await call(request,'GET',`boards/${board}`)).body.labels as {id:string,name:string,colour:string}[];
  // A green label without a name (each board has one), and one named Video that only the first board has.
  const green=(await labelsOf(from)).find(label=>label.colour==='green')!;
  const video=(await call(request,'POST',`boards/${from}/labels`,{name:'Video',colour:'sky_bold'})).body.id as string;
  for(const label of [green.id,video]) expect((await call(request,'POST',`cards/${card}/labels`,{label})).status).toBe(200);
  expect((await call(request,'POST',`cards/${card}/members`,{person:reviewer})).status).toBe(200);
  const due='2027-03-01T10:00:00.000Z';
  expect((await call(request,'PATCH',`cards/${card}`,{dates:{start:'2027-02-27T10:00:00.000Z',due,repeat:'weekly',reminder:60,zone:'Africa/Cairo'}})).status).toBe(200);
  const kept={start:'2027-02-27T10:00:00.000Z',due,repeat:'weekly',reminder:60,members:[reviewer]};

  // Copied on its board: the copy is the card again, with the same labels.
  const copy=(await call(request,'POST',`lists/${list}/copy`,{name:'Carried again'})).body;
  expect(copy.cards).toHaveLength(1);
  expect(copy.cards[0]).toMatchObject({...kept,labels:[green.id,video]});

  // Moved to the other board: its members and dates come with it; its labels are the other board's of the same name and
  // colour, the green one it has and a Video made there.
  expect((await call(request,'PATCH',`lists/${list}`,{board:to,position:2**47})).status).toBe(200);
  const there=await labelsOf(to);
  const theirGreen=there.find(label=>label.colour==='green'&&label.name==='')!, theirVideo=there.find(label=>label.name==='Video')!;
  expect(theirVideo).toMatchObject({colour:'sky_bold'});
  const read=(await call(request,'GET',`boards/${to}`)).body.lists.find((one:{id:string})=>one.id===list).cards[0];
  expect(read).toMatchObject({...kept,id:card,labels:[theirGreen.id,theirVideo.id]});
  expect((await activity(request,to)).filter(entry=>entry.kind==='label.created').map(entry=>entry.after)).toEqual([{label:theirVideo.id,name:'Video',colour:'sky_bold'}]);
  // The labels of the board it left are that board's still, and on no card of the other.
  expect((await labelsOf(from)).map(label=>label.id)).toContain(video);
  // Changed there as any card of that board.
  expect((await call(request,'DELETE',`cards/${card}/labels/${theirVideo.id}`)).status).toBe(200);
  expect((await call(request,'DELETE',`cards/${card}/members/${reviewer}`)).status).toBe(200);
 } finally { await context.close(); }
});

test('through the gate, a private board\'s Plan cards take as members only people who read the board, and only its Members and Admins change them (#1370, #1372)',async({browser})=>{
 const admin=await signedIn(browser,'reviewer@example.com');
 const other=await signedIn(browser,'manager@example.com');
 const manager='20000000-0000-0000-0000-000000000002';
 try {
  const board=(await call(admin.page.request,'POST','boards',{name:'Ours alone',visibility:'private'})).body.id as string;
  const list=(await call(admin.page.request,'POST',`boards/${board}/lists`,{name:'Ideas'})).body.id as string;
  const card=(await call(admin.page.request,'POST',`lists/${list}/cards`,{name:'Brief'})).body.id as string;
  const people=async()=>((await call(admin.page.request,'GET',`boards/${board}`)).body.people as {id:string}[]).map(person=>person.id);
  // Not on the private board: not offered, refused as a member of its card, and the board and the card's reminders are
  // the missing page to them.
  expect(await people()).toContain(reviewer);
  expect(await people()).not.toContain(manager);
  expect(await call(admin.page.request,'POST',`cards/${card}/members`,{person:manager})).toEqual({status:400,body:{error:'personInvalid'}});
  expect((await call(other.page.request,'GET',`cards/${card}/reminders`)).status).toBe(404);
  expect((await call(other.page.request,'POST',`cards/${card}/members`,{person:manager})).status).toBe(404);
  // An Observer of it reads it and may be on its cards, but changes none of them.
  expect((await call(admin.page.request,'POST',`boards/${board}/members`,{person:manager,role:'observer'})).status).toBe(201);
  expect(await people()).toContain(manager);
  expect((await call(admin.page.request,'POST',`cards/${card}/members`,{person:manager})).body.members).toEqual([manager]);
  expect((await call(other.page.request,'GET',`cards/${card}/reminders`)).status).toBe(200);
  for(const [method,path,body] of [['DELETE',`cards/${card}/members/${manager}`,undefined],['POST',`cards/${card}/labels`,{label:board}],
   ['PATCH',`cards/${card}`,{dates:{start:null,due:null,repeat:null,reminder:null}}],['POST',`boards/${board}/labels`,{name:'X',colour:'green'}]] as const) {
   expect(await call(other.page.request,method,path,body),`${method} ${path}`).toEqual({status:403,body:{error:'readOnly'}});
  }
 } finally { await Promise.all([admin.context.close(),other.context.close()]); }
});

test('moves made while an earlier write is still on its way are each saved where they were dropped',async({browser})=>{
 query(`update public.people set language='en' where id='${reviewer}'`);
 const {context,page}=await signedIn(browser,'reviewer@example.com',frame,{width:2200,height:800});
 try {
  const board=(await call(page.request,'POST','boards',{name:'Queued moves'})).body.id;
  for(const name of ['A','B','C','D','E','F']) await call(page.request,'POST',`boards/${board}/lists`,{name});
  await page.goto(`${frame}/b/${board}`);
  const inner=inside(page);
  await expect.poll(()=>listNames(inner)).toEqual(['A','B','C','D','E','F']);
  // Every list change is held back until both moves are made, so the moves below wait behind the rename.
  let release=()=>{};
  const held=new Promise<void>(resolve=>{ release=resolve; });
  await context.route('**/plan/addon/api/lists/**',async route=>{ if(route.request().method()==='PATCH') await held; await route.continue(); });
  await inner.getByRole('button',{name:fill(en.renameList,'D')}).click();
  await inner.getByRole('textbox',{name:en.listName}).fill('D2');
  await inner.getByRole('textbox',{name:en.listName}).press('Enter');
  const head=(name:string)=>middle(inner.locator('.list',{has:inner.locator(`.list-name:text-is("${name}")`)}).locator('.list-head'));
  // F between A and B, then B after E, both before the rename is saved.
  const b=await head('B');
  await drag(page,await head('F'),{x:b.box.x+10,y:b.y});
  await expect.poll(()=>listNames(inner)).toEqual(['A','F','B','C','D2','E']);
  const e=await head('E');
  await drag(page,await head('B'),{x:e.box.x+e.box.width-10,y:e.y});
  await expect.poll(()=>listNames(inner)).toEqual(['A','F','C','D2','E','B']);
  release();
  await expect.poll(async()=>(await call(page.request,'GET',`boards/${board}`)).body.lists.map((list:{name:string})=>list.name),{timeout:20000})
   .toEqual(['A','F','C','D2','E','B']);
  await context.unroute('**/plan/addon/api/lists/**');
  await page.reload();
  await expect.poll(()=>listNames(inside(page))).toEqual(['A','F','C','D2','E','B']);
 } finally { await context.close(); }
});

test('a label made on an open card while a member change is still on its way stays on the card, and taking it off then is saved (#1372)',async({browser})=>{
 query(`update public.people set language='en' where id='${reviewer}'`);
 const {context,page}=await signedIn(browser,'reviewer@example.com',frame,{width:1280,height:900});
 try {
  const board=(await call(page.request,'POST','boards',{name:'Queued label'})).body.id;
  const list=(await call(page.request,'POST',`boards/${board}/lists`,{name:'Ideas'})).body.id;
  const card=(await call(page.request,'POST',`lists/${list}/cards`,{name:'Brief'})).body.id;
  // The member change and the new label's putting on are each held back until let go.
  const gate=()=>{ let open=()=>{}; const held=new Promise<void>(resolve=>{ open=resolve; }); return {held,open:()=>open()}; };
  const members=gate(), labels=gate();
  await context.route('**/plan/addon/api/cards/*/members',async route=>{ if(route.request().method()==='POST') await members.held; await route.continue(); });
  await context.route('**/plan/addon/api/cards/*/labels',async route=>{ if(route.request().method()==='POST') await labels.held; await route.continue(); });
  await page.goto(`${frame}/c/${card}`);
  const open=inside(page).getByRole('dialog',{name:'Brief'});
  await open.getByRole('button',{name:en.join}).click();
  await open.getByRole('button',{name:en.labels,exact:true}).click();
  await open.getByRole('button',{name:en.createLabel}).click();
  await open.getByRole('textbox',{name:en.labelTitle,exact:true}).fill('Urgent');
  await open.getByRole('button',{name:en.create,exact:true}).click();
  await expect(open.getByRole('checkbox',{name:'Urgent'})).toBeChecked();
  // The member change's answer comes first; it knows nothing of the label, and does not take it off the page.
  const answered=page.waitForResponse(response=>response.url().endsWith('/members')&&response.request().method()==='POST');
  members.open();
  await answered;
  await expect(open.getByRole('button',{name:en.leave})).toBeVisible();
  await expect(open.getByRole('checkbox',{name:'Urgent'})).toBeChecked();
  // Taken off before its putting on is saved, the label ends off the card: both writes are answered, in order, and the
  // board as saved has it off.
  const putOn=page.waitForResponse(response=>/\/cards\/[^/]+\/labels$/.test(response.url())&&response.request().method()==='POST');
  const takenOff=page.waitForResponse(response=>/\/cards\/[^/]+\/labels\/[^/]+$/.test(response.url())&&response.request().method()==='DELETE');
  await open.getByRole('checkbox',{name:'Urgent'}).uncheck();
  labels.open();
  expect((await putOn).ok()).toBe(true);
  expect((await takenOff).ok()).toBe(true);
  expect((await call(page.request,'GET',`boards/${board}`)).body.lists[0].cards[0].labels).toEqual([]);
  await expect.poll(async()=>(await call(page.request,'GET',`boards/${board}`)).body.lists[0].cards[0].members).toEqual([reviewer]);
  await expect(open.getByRole('checkbox',{name:'Urgent'})).not.toBeChecked();
 } finally { await context.close(); }
});

test('a Dates or Move form being filled in on an open card is kept when an earlier change is refused and the board read again (#1372)',async({browser})=>{
 query(`update public.people set language='en' where id='${reviewer}'`);
 const {context,page}=await signedIn(browser,'reviewer@example.com',frame,{width:1280,height:900});
 try {
  const board=(await call(page.request,'POST','boards',{name:'Kept forms'})).body.id;
  const ideas=(await call(page.request,'POST',`boards/${board}/lists`,{name:'Ideas'})).body.id;
  const doing=(await call(page.request,'POST',`boards/${board}/lists`,{name:'Doing'})).body.id;
  const card=(await call(page.request,'POST',`lists/${ideas}/cards`,{name:'Brief'})).body.id;
  // Each member change is held until let go, then refused; the page reads the board again once no write waits.
  let open=()=>{};
  await context.route('**/plan/addon/api/cards/*/members',async route=>{
   await new Promise<void>(resolve=>{ open=resolve; });
   await route.fulfill({status:500,json:{error:'failed'}});
  });
  await page.goto(`${frame}/c/${card}`);
  const dialog=inside(page).getByRole('dialog',{name:'Brief'});
  // The refusal is given and the board drawn again from its new read: the lists drawn before are gone from the page.
  const refusedAndReadAgain=async()=>{
   const before=await inside(page).locator('#canvas .lists').elementHandle();
   open();
   await expect.poll(()=>before!.evaluate(element=>element.isConnected)).toBe(false);
   await expect(inside(page).locator('#status')).toHaveText(en.saveFailed);
  };
  // The Dates form: a due date typed while Join waits stays typed after the refusal, and Save saves it.
  await dialog.getByRole('button',{name:en.join}).click();
  await dialog.getByRole('button',{name:en.dates,exact:true}).click();
  await dialog.getByRole('checkbox',{name:en.dueDate,exact:true}).check();
  await dialog.getByLabel(en.dueDateDay).fill('2027-03-10');
  await dialog.getByLabel(en.dueDateTime).fill('15:45');
  await refusedAndReadAgain();
  await expect(dialog.getByLabel(en.dueDateDay)).toHaveValue('2027-03-10');
  await expect(dialog.getByLabel(en.dueDateTime)).toHaveValue('15:45');
  await dialog.getByRole('button',{name:en.save,exact:true}).click();
  await expect.poll(async()=>(await call(page.request,'GET',`boards/${board}`)).body.lists[0].cards[0].due).toBe(new Date('2027-03-10T15:45:00').toISOString());
  // The Move form: a list chosen while Join waits stays chosen after the refusal, and Move moves the card there.
  await dialog.getByRole('button',{name:en.join}).click();
  await dialog.getByRole('button',{name:fill(en.moveFromList,'Ideas')}).click();
  await dialog.getByLabel(en.list,{exact:true}).selectOption(doing);
  await refusedAndReadAgain();
  await expect(dialog.getByLabel(en.list,{exact:true})).toHaveValue(doing);
  await dialog.getByRole('button',{name:en.move,exact:true}).click();
  await expect.poll(async()=>(await call(page.request,'GET',`boards/${board}`)).body.lists[1].cards.map((one:{id:string})=>one.id)).toEqual([card]);
  await expect(dialog.getByRole('button',{name:fill(en.moveFromList,'Doing')})).toBeVisible();
  expect((await call(page.request,'GET',`boards/${board}`)).body.lists[1].cards[0].members).toEqual([]);
 } finally { await context.close(); }
});

test('the Dates form open on a repeating card shows the dates a mark of done saved meanwhile moved it to (#1372)',async({browser})=>{
 query(`update public.people set language='en' where id='${reviewer}'`);
 const context=await browser.newContext({viewport:{width:1280,height:900},timezoneId:'Africa/Cairo'});
 const page=await context.newPage();
 await signIn(page,'reviewer@example.com',frame);
 try {
  const board=(await call(page.request,'POST','boards',{name:'Moved on'})).body.id;
  const list=(await call(page.request,'POST',`boards/${board}/lists`,{name:'Ideas'})).body.id;
  const card=(await call(page.request,'POST',`lists/${list}/cards`,{name:'Weekly'})).body.id;
  // Due Thursday 7 January 2027 at 10:30 in Cairo, every week.
  await call(page.request,'PATCH',`cards/${card}`,{dates:{start:null,due:'2027-01-07T08:30:00.000Z',repeat:'weekly',reminder:null,zone:'Africa/Cairo'}});
  // The mark of done is held until the Dates form is open.
  let open=()=>{}, held=false;
  await context.route('**/plan/addon/api/cards/*',async route=>{
   if(route.request().method()==='PATCH'&&!held) { held=true; await new Promise<void>(resolve=>{ open=resolve; }); }
   await route.continue();
  });
  await page.goto(`${frame}/c/${card}`);
  const dialog=inside(page).getByRole('dialog',{name:'Weekly'});
  // Clicked once: a repeating card is not left marked done.
  await dialog.getByRole('checkbox',{name:en.markDueComplete}).click();
  await dialog.getByRole('button',{name:en.dates,exact:true}).click();
  await expect(dialog.getByLabel(en.dueDateDay)).toHaveValue('2027-01-07');
  const answered=page.waitForResponse(response=>response.url().endsWith(`/cards/${card}`)&&response.request().method()==='PATCH');
  open();
  await answered;
  // The form shows the week on, as the card has it, and saving a new time keeps that day.
  await expect(dialog.getByLabel(en.dueDateDay)).toHaveValue('2027-01-14');
  await dialog.getByLabel(en.dueDateTime).fill('09:00');
  await dialog.getByRole('button',{name:en.save,exact:true}).click();
  await expect.poll(async()=>(await call(page.request,'GET',`boards/${board}`)).body.lists[0].cards[0].due).toBe('2027-01-14T07:00:00.000Z');
 } finally { await context.close(); }
});

test('a list restored while an earlier move is still on its way goes back where the board will have it',async({browser})=>{
 query(`update public.people set language='en' where id='${reviewer}'`);
 const {context,page}=await signedIn(browser,'reviewer@example.com',frame,{width:2200,height:800});
 try {
  const board=(await call(page.request,'POST','boards',{name:'Queued restore'})).body.id;
  for(const name of ['A','B','C','D']) await call(page.request,'POST',`boards/${board}/lists`,{name});
  await page.goto(`${frame}/b/${board}`);
  const inner=inside(page);
  await expect.poll(()=>listNames(inner)).toEqual(['A','B','C','D']);
  // Every list change is held back until the moves below are made, so each waits behind the one before it.
  let release=()=>{};
  const held=new Promise<void>(resolve=>{ release=resolve; });
  await context.route('**/plan/addon/api/lists/**',async route=>{ if(route.request().method()==='PATCH') await held; await route.continue(); });
  const head=(name:string)=>middle(inner.locator('.list',{has:inner.locator(`.list-name:text-is("${name}")`)}).locator('.list-head'));
  // D to the start, then B archived and restored, all before D's move is saved.
  const a=await head('A');
  await drag(page,await head('D'),{x:a.box.x+10,y:a.y});
  await expect.poll(()=>listNames(inner)).toEqual(['D','A','B','C']);
  await inner.getByRole('button',{name:fill(en.listActions,'B')}).click();
  await inner.getByRole('menuitem',{name:en.archiveList}).click();
  await expect.poll(()=>listNames(inner)).toEqual(['D','A','C']);
  await inner.getByRole('button',{name:en.boardMenu,exact:true}).click();
  await inner.getByRole('button',{name:en.archivedItems,exact:true}).click();
  await inner.getByRole('tab',{name:en.archivedLists}).click();
  await inner.getByRole('button',{name:fill(en.restoreList,'B')}).click();
  await inner.getByRole('button',{name:en.close,exact:true}).click();
  await expect.poll(()=>listNames(inner)).toEqual(['D','A','B','C']);
  // C to the start, between nothing and D.
  const d=await head('D');
  await drag(page,await head('C'),{x:d.box.x+10,y:d.y});
  await expect.poll(()=>listNames(inner)).toEqual(['C','D','A','B']);
  release();
  await expect.poll(async()=>(await call(page.request,'GET',`boards/${board}`)).body.lists.map((list:{name:string})=>list.name),{timeout:20000})
   .toEqual(['C','D','A','B']);
  await context.unroute('**/plan/addon/api/lists/**');
  await page.reload();
  await expect.poll(()=>listNames(inside(page))).toEqual(['C','D','A','B']);
 } finally { await context.close(); }
});

test('a press that closes a list menu or ends a rename still does what was pressed, and authored names keep their own direction',async({browser})=>{
 query(`update public.people set language='ar' where id='${reviewer}'`);
 const {context,page}=await signedIn(browser,'reviewer@example.com');
 try {
  const board=(await call(page.request,'POST','boards',{name:'Presses'})).body.id;
  for(const name of ['Ideas','Doing']) await call(page.request,'POST',`boards/${board}/lists`,{name});
  const ideas=(await call(page.request,'GET',`boards/${board}`)).body.lists[0].id;
  await call(page.request,'POST',`lists/${ideas}/cards`,{name:'Launch (Q3)!'});
  await page.goto(`${frame}/b/${board}`);
  const inner=inside(page);
  // An English name on the Arabic page reads left to right.
  await expect(inner.locator('.card',{hasText:'Launch (Q3)!'})).toHaveAttribute('dir','auto');
  expect(await inner.locator('.card',{hasText:'Launch (Q3)!'}).evaluate(card=>getComputedStyle(card).direction)).toBe('ltr');
  // With Ideas's menu open, one press on Doing's "Add a card" closes the menu and opens the composer.
  await inner.getByRole('button',{name:fill(ar.listActions,'Ideas')}).click();
  await expect(inner.getByRole('menu')).toBeVisible();
  await inner.locator('[data-list] .add-card').nth(1).click();
  await expect(inner.getByRole('menu')).toHaveCount(0);
  await expect(inner.getByRole('textbox',{name:ar.cardName})).toBeFocused();
  await inner.getByRole('textbox',{name:ar.cardName}).press('Escape');
  // Renaming Ideas, one press on Doing's "Add a card" saves the name and opens the composer.
  await inner.getByRole('button',{name:fill(ar.renameList,'Ideas')}).click();
  await inner.getByRole('textbox',{name:ar.listName}).fill('Ideas later');
  await inner.locator('[data-list] .add-card').nth(1).click();
  await expect(inner.getByRole('textbox',{name:ar.cardName})).toBeFocused();
  await expect(inner.locator('.list-name',{hasText:'Ideas later'})).toBeVisible();
  await expect.poll(async()=>(await call(page.request,'GET',`boards/${board}`)).body.lists[0].name).toBe('Ideas later');
 } finally {
  query(`update public.people set language='en' where id='${reviewer}'`);
  await context.close();
 }
});

test('a Viewer sees a board as it is and is offered nothing that changes it',async({browser})=>{
 const maker=await signedIn(browser,'reviewer@example.com');
 const board=(await call(maker.page.request,'POST','boards',{name:'Looked at'})).body.id;
 const list=(await call(maker.page.request,'POST',`boards/${board}/lists`,{name:'Ideas'})).body.id;
 await call(maker.page.request,'POST',`lists/${list}/cards`,{name:'A card'});
 await maker.context.close();
 const {context,page}=await signedIn(browser,'viewer@example.com',`${frame}/b/${board}`);
 try {
  const inner=inside(page);
  await expect(inner.locator('.card',{hasText:'A card'})).toBeVisible();
  await expect(inner.getByText(en.readOnly)).toBeVisible();
  await expect(inner.getByRole('button',{name:`+ ${en.addCard}`})).toHaveCount(0);
  await expect(inner.getByRole('button',{name:`+ ${en.addAnotherList}`})).toHaveCount(0);
  await expect(inner.getByRole('button',{name:fill(en.listActions,'Ideas')})).toHaveCount(0);
  await page.goto(frame);
  await expect(inner.getByRole('link',{name:fill(en.openBoard,'Looked at')})).toBeVisible();
  await expect(inner.getByRole('button',{name:en.makeBoard})).toHaveCount(0);
 } finally { await context.close(); }
});

