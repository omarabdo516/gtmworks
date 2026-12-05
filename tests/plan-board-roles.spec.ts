import { test, expect, freshSeed, laneRows } from './fresh-seed';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dbContainerOf } from './lane.mjs';
import { signIn } from './sign-in';

// #1370 (spec #1365 stories 14-16, "Board roles"): who is on a Plan board and who may see it. Each board has members with
// a role (Admin, Member, Observer) and a visibility (private, the Company, public by link, read only). A board Admin
// invites people of the Company by name or email with a role and by an invite link, answers requests to join, changes a
// member's role and removes one; a member leaves. A Company Administrator is Admin of every board; a Company Viewer is at
// most an Observer. First every refusal at the Add-on's HTTP interface through gtmworks's gate, for every role, then as a
// person sees it in the browser, in English and in Arabic.
const people={
 omar:'20000000-0000-0000-0000-000000000001', manager:'20000000-0000-0000-0000-000000000002', reviewer:'20000000-0000-0000-0000-000000000003',
 viewer:'20000000-0000-0000-0000-000000000004', multi:'20000000-0000-0000-0000-000000000005', agent1:'30000000-0000-0000-0000-000000000001',
};
const frame='/c/rs-learning/plan', addon='/c/rs-learning/plan/addon';
const en=JSON.parse(readFileSync('addons/plan-board/messages/en.json','utf8')) as Record<string,string>;
const ar=JSON.parse(readFileSync('addons/plan-board/messages/ar.json','utf8')) as Record<string,string>;
const query=(sql:string)=>execFileSync('docker',['exec','-i',dbContainerOf(),'psql','-U','supabase_admin','-d','postgres','-v','ON_ERROR_STOP=1','-qc',sql],{encoding:'utf8'});
const fill=(said:string,...values:string[])=>said.replace(/\{(\d+)\}/g,(_,index)=>values[Number(index)]??'');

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
 const answer=await request.fetch(`${addon}/api/${path}`,{method,headers:body===undefined?{}:{'content-type':'application/json'},data:body===undefined?undefined:JSON.stringify(body)});
 const text=await answer.text();
 return {status:answer.status(),body:read(text)};
}
/** An answer's JSON, or its text when it is none (the gate's missing page). */
function read(text:string) { try { return text?JSON.parse(text):null; } catch { return text; } }
const activityCount=(board:string)=>Number(laneRows(`select count(*)::int as n from plan_board.activity where board_id='${board}'`)[0].n);
const inside=(page:Page)=>page.frameLocator('iframe');

test('through the gate, every role on a board is refused what it may not do, and a refusal leaves no activity',async({browser,playwright})=>{
 const admin=await signedIn(browser,'reviewer@example.com');
 const member=await signedIn(browser,'manager@example.com');
 const observer=await signedIn(browser,'multi@example.com');
 const viewer=await signedIn(browser,'viewer@example.com');
 const owner=await signedIn(browser,'omar@example.com');
 const outsider=await signedIn(browser,'agent1@example.com');
 const visitor=await playwright.request.newContext({baseURL:new URL(admin.page.url()).origin});
 try {
  // A private board made by a Contributor, who is its Admin, with a Member and two Observers.
  const made=await call(admin.request,'POST','boards',{name:'Roles',visibility:'private'});
  expect(made.status).toBe(201);
  expect(made.body.visibility).toBe('private');
  const board=made.body.id as string;
  const list=(await call(admin.request,'POST',`boards/${board}/lists`,{name:'Ideas'})).body.id as string;
  const card=(await call(admin.request,'POST',`lists/${list}/cards`,{name:'A card'})).body.id as string;
  expect((await call(admin.request,'POST',`boards/${board}/members`,{person:people.manager,role:'member'})).status).toBe(201);
  expect((await call(admin.request,'POST',`boards/${board}/members`,{email:'MULTI@example.com',role:'observer'})).status).toBe(201);
  // A Viewer of the Company is offered Observer alone, and refused anything more.
  expect((await call(admin.request,'POST',`boards/${board}/members`,{person:people.viewer,role:'member'})).body).toEqual({error:'viewerObserverOnly'});
  expect((await call(admin.request,'POST',`boards/${board}/members`,{person:people.viewer,role:'observer'})).status).toBe(201);
  const roster=(await call(admin.request,'GET',`boards/${board}/members`)).body;
  expect(roster.members.map((one:{id:string,role:string})=>[one.id,one.role])).toEqual([[people.reviewer,'admin'],[people.manager,'member'],[people.multi,'observer'],[people.viewer,'observer']]);
  // Each member's own read says their role.
  for(const [who,role] of [[admin,'admin'],[member,'member'],[observer,'observer'],[viewer,'observer'],[owner,'admin']] as const) {
   expect((await call(who.request,'GET',`boards/${board}`)).body.you.role).toBe(role);
  }

  const before=activityCount(board);
  const changeCards:Array<[string,string,unknown]>=[
   ['POST',`boards/${board}/lists`,{name:'More'}],['PATCH',`lists/${list}`,{name:'Renamed'}],['POST',`lists/${list}/cards`,{name:'More'}],['PATCH',`cards/${card}`,{position:5}],
  ];
  const changeBoard:Array<[string,string,unknown]>=[
   ['PATCH',`boards/${board}`,{visibility:'company'}],['POST',`boards/${board}/members`,{person:people.agent1,role:'member'}],
   ['PATCH',`boards/${board}/members/${people.reviewer}`,{role:'observer'}],['DELETE',`boards/${board}/members/${people.reviewer}`,undefined],
   ['PUT',`boards/${board}/link`,{role:'member'}],['DELETE',`boards/${board}/link`,undefined],
   ['PUT',`boards/${board}/requests/${people.agent1}`,{role:'member'}],['DELETE',`boards/${board}/requests/${people.agent1}`,undefined],
  ];
  // An Observer changes nothing: its lists and cards (readOnly), its settings and its members (adminOnly).
  for(const [method,path,body] of changeCards) expect(await call(observer.request,method,path,body),`Observer ${method} ${path}`).toEqual({status:403,body:{error:'readOnly'}});
  for(const [method,path,body] of changeBoard) expect(await call(observer.request,method,path,body),`Observer ${method} ${path}`).toEqual({status:403,body:{error:'adminOnly'}});
  expect((await call(observer.request,'GET',`boards/${board}/people?q=a`)).body).toEqual({error:'adminOnly'});
  // A Company Viewer on the board as an Observer is refused every change before the board is asked, but taking someone
  // off it, which they may do to themselves alone (leaving), and which the board refuses as for any Observer.
  for(const [method,path,body] of [...changeCards,...changeBoard]) {
   expect(await call(viewer.request,method,path,body),`Viewer ${method} ${path}`).toEqual({status:403,body:{error:method==='DELETE'&&path.includes('/members/')?'adminOnly':'readOnly'}});
  }
  // A Member changes lists and Plan cards, but not the board's settings or members.
  for(const [method,path,body] of changeBoard) expect(await call(member.request,method,path,body),`Member ${method} ${path}`).toEqual({status:403,body:{error:'adminOnly'}});
  expect((await call(member.request,'GET',`boards/${board}/people?q=a`)).body).toEqual({error:'adminOnly'});
  // Who is not on a private board reads nothing of it and changes nothing: the missing page.
  for(const [method,path,body] of [['GET',`boards/${board}`,undefined],['GET',`boards/${board}/members`,undefined],['GET',`boards/${board}/activity`,undefined],...changeCards,...changeBoard] as Array<[string,string,unknown]>) {
   expect((await call(outsider.request,method,path,body)).status,`not on the board: ${method} ${path}`).toBe(404);
  }
  expect((await call(outsider.request,'GET','boards')).body.map((one:{id:string})=>one.id)).not.toContain(board);
  // Nor does someone signed out, nor through the board's address.
  for(const path of [`boards/${board}`,`boards/${board}/members`]) expect((await visitor.get(`${addon}/api/${path}`)).status(),path).toBe(404);
  expect(activityCount(board)).toBe(before);

  // A Member makes the changes a Member may.
  expect((await call(member.request,'POST',`boards/${board}/lists`,{name:'Member list'})).status).toBe(201);
  expect((await call(member.request,'PATCH',`cards/${card}`,{position:7})).status).toBe(200);
  // A Company Administrator who is not on the private board reads it and acts as its Admin.
  expect((await call(owner.request,'GET','boards')).body.map((one:{id:string})=>one.id)).toContain(board);
  expect((await call(owner.request,'GET',`boards/${board}/members`)).body.you).toEqual({id:people.omar,role:'admin',member:false,asked:false});
  expect((await call(owner.request,'POST',`boards/${board}/lists`,{name:'Owner list'})).status).toBe(201);
  expect((await call(owner.request,'PUT',`boards/${board}/link`,{role:'observer'})).body.role).toBe('observer');
  expect((await call(owner.request,'PATCH',`boards/${board}/members/${people.manager}`,{role:'observer'})).body).toEqual({id:people.manager,role:'observer'});
  expect((await call(member.request,'POST',`boards/${board}/lists`,{name:'Now refused'})).body).toEqual({error:'readOnly'});
  expect((await call(owner.request,'PATCH',`boards/${board}`,{visibility:'company'})).body).toEqual({id:board,visibility:'company'});

  // A Company board: every Member of the Company reads it; who is not on it changes nothing and asks to join.
  expect((await call(outsider.request,'GET',`boards/${board}`)).body.you).toEqual({role:null,member:false});
  expect((await call(outsider.request,'GET','boards')).body.map((one:{id:string})=>one.id)).toContain(board);
  for(const [method,path,body] of changeCards) expect(await call(outsider.request,method,path,body),`reader ${method} ${path}`).toEqual({status:403,body:{error:'readOnly'}});
  for(const [method,path,body] of changeBoard) expect(await call(outsider.request,method,path,body),`reader ${method} ${path}`).toEqual({status:403,body:{error:'adminOnly'}});
  // Still nothing for someone signed out.
  expect((await visitor.get(`${addon}/api/boards/${board}`)).status()).toBe(404);

  // A public board: read by its address, read only, signed out; nothing else of it or the Company.
  expect((await call(admin.request,'PATCH',`boards/${board}`,{visibility:'public'})).status).toBe(200);
  const read=await visitor.get(`${addon}/api/boards/${board}`);
  expect(read.status()).toBe(200);
  expect((await read.json()).lists.map((one:{name:string})=>one.name)).toContain('Ideas');
  expect((await visitor.get(`${frame}/b/${board}`)).status()).toBe(200);
  for(const path of ['','boards',`boards/${board}/members`,`boards/${board}/activity`,'me']) expect((await visitor.get(`${addon}/api/${path}`)).status(),path).toBe(404);
  for(const [method,path,body] of [...changeCards,...changeBoard,['POST',`boards/${board}/requests`,undefined]] as Array<[string,string,unknown]>) {
   const answer=await visitor.fetch(`${addon}/api/${path}`,{method,headers:{'content-type':'application/json',origin:new URL(admin.page.url()).origin},data:JSON.stringify(body??{})});
   expect(answer.status(),`signed out ${method} ${path}`).toBe(404);
  }
  expect((await visitor.get(`${addon}/`)).status()).toBe(404);
  // A Company the Add-on is not on has no public board either.
  expect((await visitor.get(`/c/aleem/plan/addon/api/boards/${board}`)).status()).toBe(404);
 } finally {
  await Promise.all([admin,member,observer,viewer,owner,outsider].map(one=>one.context.close()));
  await visitor.dispose();
 }
});

test('through the gate, a list moves to another board only when the person is a Member or Admin of both, and a refused move leaves no activity',async({browser})=>{
 const admin=await signedIn(browser,'reviewer@example.com');
 const member=await signedIn(browser,'manager@example.com');
 try {
  const board=async(name:string,visibility:string)=>(await call(admin.request,'POST','boards',{name,visibility})).body.id as string;
  const from=await board('Move from','private'), mine=await board('Move to mine','private');
  const hidden=await board('Move to hidden','private'), seen=await board('Move to seen','company');
  expect((await call(admin.request,'POST',`boards/${from}/members`,{person:people.manager,role:'member'})).status).toBe(201);
  expect((await call(admin.request,'POST',`boards/${mine}/members`,{person:people.manager,role:'member'})).status).toBe(201);
  const list=(await call(admin.request,'POST',`boards/${from}/lists`,{name:'Moving'})).body.id as string;
  const counts=()=>[from,mine,hidden,seen].map(activityCount);
  const before=counts();
  // A private board they are not on is no board they may name; a Company board they read but are not on, they may not change.
  expect(await call(member.request,'PATCH',`lists/${list}`,{board:hidden,position:1})).toEqual({status:400,body:{error:'boardInvalid'}});
  expect(await call(member.request,'PATCH',`lists/${list}`,{board:seen,position:1})).toEqual({status:403,body:{error:'readOnly'}});
  // An Observer of the board the list is on may not move it away, even to a board they are a Member of.
  expect((await call(admin.request,'PATCH',`boards/${from}/members/${people.manager}`,{role:'observer'})).status).toBe(200);
  const observing=counts();
  expect(await call(member.request,'PATCH',`lists/${list}`,{board:mine,position:1})).toEqual({status:403,body:{error:'readOnly'}});
  expect(counts()).toEqual(observing);
  expect(observing.slice(1)).toEqual(before.slice(1));
  // A Member of both moves it.
  expect((await call(admin.request,'PATCH',`boards/${from}/members/${people.manager}`,{role:'member'})).status).toBe(200);
  expect((await call(member.request,'PATCH',`lists/${list}`,{board:mine,position:1})).status).toBe(200);
  expect(laneRows(`select board_id from plan_board.lists where id='${list}'`)).toEqual([{board_id:mine}]);
 } finally { await Promise.all([admin.context.close(),member.context.close()]); }
});

// #1642: the Move list panel offers a board only to who may change its lists (a Member or Admin of it, or a Company
// Administrator); a board they read or observe, which would refuse the move, is not offered. The listing gives each board
// the person's role, as one board's read does.
/** Opens the Move list panel of the list "Moving" on a board; the names of the boards its picker offers. */
async function openMovePicker(page:Page,board:string,t:Record<string,string>) {
 await page.goto(`${frame}/b/${board}`);
 const inner=inside(page);
 await inner.getByRole('button',{name:fill(t.listActions,'Moving'),exact:true}).click();
 await inner.getByRole('menu',{name:fill(t.listActions,'Moving'),exact:true}).getByRole('menuitem',{name:t.moveList}).click();
 const picker=inner.getByRole('dialog',{name:t.moveList.replace(/…$/,'')}).getByRole('combobox',{name:t.boardLabel});
 return ()=>picker.locator('option').allTextContents();
}
for(const [language,t] of [['en',en],['ar',ar]] as const) {
 test(`the Move list panel offers only the boards the person may change, in ${language==='en'?'English':'Arabic'}`,async({browser})=>{
  query(`update public.people set language='${language}' where id='${people.manager}'`);
  const admin=await signedIn(browser,'reviewer@example.com');
  const member=await signedIn(browser,'manager@example.com');
  const owner=await signedIn(browser,'omar@example.com');
  const viewer=await signedIn(browser,'viewer@example.com');
  try {
   const board=async(name:string,visibility:string)=>(await call(admin.request,'POST','boards',{name,visibility})).body.id as string;
   const from=await board(`Picker from ${language}`,'company'), mine=await board(`Picker mine ${language}`,'private'), led=await board(`Picker led ${language}`,'company');
   const seen=await board(`Picker seen ${language}`,'company'), observed=await board(`Picker observed ${language}`,'company'), hidden=await board(`Picker hidden ${language}`,'private');
   for(const [id,role] of [[from,'member'],[mine,'member'],[led,'admin'],[observed,'observer']] as const)
    expect((await call(admin.request,'POST',`boards/${id}/members`,{person:people.manager,role})).status).toBe(201);
   // A Company Viewer given Member by a row the API would refuse acts as the Observer they are at most.
   query(`insert into plan_board.members(company_id,board_id,person_id,role,added_by) values ('10000000-0000-0000-0000-000000000001','${mine}','${people.viewer}','member','${people.reviewer}')`);
   await call(admin.request,'POST',`boards/${from}/lists`,{name:'Moving'});
   // Through the gate, each board the person reads carries their role on it: none on a board they only read.
   const listed=new Map(((await call(member.request,'GET','boards')).body as Array<{id:string,role:string|null}>).map(one=>[one.id,one.role]));
   expect([from,mine,led,seen,observed].map(id=>listed.get(id))).toEqual(['member','member','admin',null,'observer']);
   expect(listed.has(hidden)).toBe(false);
   const ownerListed=new Map(((await call(owner.request,'GET','boards')).body as Array<{id:string,role:string|null}>).map(one=>[one.id,one.role]));
   expect([from,mine,led,seen,observed,hidden].map(id=>ownerListed.get(id))).toEqual(Array(6).fill('admin'));
   const viewerListed=new Map(((await call(viewer.request,'GET','boards')).body as Array<{id:string,role:string|null}>).map(one=>[one.id,one.role]));
   expect([mine,seen].map(id=>viewerListed.get(id))).toEqual(['observer',null]);
   // In the browser, the picker offers the board itself and the boards they are a Member or Admin of, and no other.
   const offered=await openMovePicker(member.page,from,t);
   await expect(inside(member.page).locator('html')).toHaveAttribute('dir',language==='ar'?'rtl':'ltr');
   await expect.poll(offered).toEqual(expect.arrayContaining([fill(t.currentBoard,`Picker from ${language}`),`Picker mine ${language}`,`Picker led ${language}`]));
   const names=await offered();
   for(const name of [`Picker seen ${language}`,`Picker observed ${language}`,`Picker hidden ${language}`]) expect(names).not.toContain(name);
   await member.page.screenshot({path:test.info().outputPath(`plan-board-move-picker-${language}.png`)});
   // A Company Administrator may change every board: each is offered.
   await expect.poll(await openMovePicker(owner.page,from,en))
    .toEqual(expect.arrayContaining([`Picker mine ${language}`,`Picker led ${language}`,`Picker seen ${language}`,`Picker observed ${language}`,`Picker hidden ${language}`]));
  } finally {
   query(`update public.people set language='en' where id='${people.manager}'`);
   await Promise.all([admin,member,owner,viewer].map(one=>one.context.close()));
  }
 });
}

test('through the gate, an Admin invites by name or email, changes roles, removes, keeps an invite link and answers requests; a member leaves; a board keeps an Admin',async({browser})=>{
 const admin=await signedIn(browser,'reviewer@example.com');
 const manager=await signedIn(browser,'manager@example.com');
 const viewer=await signedIn(browser,'viewer@example.com');
 const outsider=await signedIn(browser,'agent1@example.com');
 try {
  const board=(await call(admin.request,'POST','boards',{name:'People',visibility:'private'})).body.id as string;
  // Looking for people: by a part of their name, or by their whole email, never by part of it; nobody on the board yet.
  const names=async(q:string)=>(await call(admin.request,'GET',`boards/${board}/people?q=${encodeURIComponent(q)}`)).body.map((one:{name:string})=>one.name);
  expect(await names('مدي')).toEqual(['مدير']);
  expect(await names('manager@example.com')).toEqual(['مدير']);
  expect(await names('manager@')).toEqual([]);
  expect(await names('مراجع')).toEqual([]);
  const found=(await call(admin.request,'GET',`boards/${board}/people?q=${encodeURIComponent('مشاهد')}`)).body;
  expect(found).toEqual([{id:people.viewer,name:'مشاهد',companyRole:'viewer'}]);
  expect(JSON.stringify(found)).not.toContain('@');
  // Invited by name (its id) and by email; a person of no Company of theirs, or already on it, is refused.
  expect((await call(admin.request,'POST',`boards/${board}/members`,{person:people.manager,role:'admin'})).body).toEqual({id:people.manager,name:'مدير',role:'admin',companyRole:'manager'});
  expect((await call(admin.request,'POST',`boards/${board}/members`,{email:'nobody@example.com',role:'member'})).body).toEqual({error:'noSuchPerson'});
  expect((await call(admin.request,'POST',`boards/${board}/members`,{person:people.manager,role:'member'})).body).toEqual({error:'alreadyMember'});
  expect((await call(admin.request,'POST',`boards/${board}/members`,{person:people.agent1,role:'owner'})).body).toEqual({error:'roleInvalid'});
  // Roles changed; a Viewer only to Observer; the last Admin is never demoted, removed or let go.
  expect((await call(admin.request,'POST',`boards/${board}/members`,{email:'viewer@example.com',role:'observer'})).status).toBe(201);
  expect((await call(admin.request,'PATCH',`boards/${board}/members/${people.viewer}`,{role:'admin'})).body).toEqual({error:'viewerObserverOnly'});
  expect((await call(manager.request,'PATCH',`boards/${board}/members/${people.reviewer}`,{role:'member'})).body).toEqual({id:people.reviewer,role:'member'});
  expect((await call(manager.request,'PATCH',`boards/${board}/members/${people.manager}`,{role:'member'})).body).toEqual({error:'lastAdmin'});
  expect((await call(manager.request,'DELETE',`boards/${board}/members/${people.manager}`)).body).toEqual({error:'lastAdmin'});
  expect((await call(manager.request,'PATCH',`boards/${board}/members/${people.reviewer}`,{role:'admin'})).status).toBe(200);
  // A member leaves; an Admin removes another.
  expect((await call(manager.request,'DELETE',`boards/${board}/members/${people.manager}`)).body).toEqual({id:people.manager});
  expect((await call(manager.request,'GET',`boards/${board}`)).status).toBe(404);
  expect((await call(viewer.request,'DELETE',`boards/${board}/members/${people.viewer}`)).status,'a Viewer may leave').toBe(200);
  expect((await call(admin.request,'POST',`boards/${board}/members`,{person:people.manager,role:'member'})).status).toBe(201);
  expect((await call(admin.request,'DELETE',`boards/${board}/members/${people.manager}`)).body).toEqual({id:people.manager});

  // The invite link: made with its role (never Admin), its role changed, its address kept; a Viewer joins by it as an
  // Observer, one on it keeps their role; deleted, its address leads nowhere.
  expect((await call(admin.request,'PUT',`boards/${board}/link`,{role:'admin'})).body).toEqual({error:'roleInvalid'});
  const link=(await call(admin.request,'PUT',`boards/${board}/link`,{role:'member'})).body;
  expect(link.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect((await call(admin.request,'PUT',`boards/${board}/link`,{role:'observer'})).body).toEqual({token:link.token,role:'observer'});
  await call(admin.request,'PUT',`boards/${board}/link`,{role:'member'});
  const joined=await manager.request.post(`${addon}/join/${link.token}`,{maxRedirects:0,headers:{origin:new URL(admin.page.url()).origin}});
  expect(joined.status()).toBe(303);
  expect(joined.headers().location).toBe(`${addon}/b/${board}`);
  const viewerPage=await (await viewer.request.get(`${addon}/join/${link.token}`)).text();
  expect(viewerPage).toContain(fill(en.invitedAs,en.roleObserver));
  await viewer.request.post(`${addon}/join/${link.token}`,{maxRedirects:0,headers:{origin:new URL(admin.page.url()).origin}});
  expect((await call(admin.request,'GET',`boards/${board}/members`)).body.members.map((one:{id:string,role:string})=>[one.id,one.role]))
   .toEqual([[people.reviewer,'admin'],[people.manager,'member'],[people.viewer,'observer']]);
  expect((await call(admin.request,'DELETE',`boards/${board}/link`)).status).toBe(200);
  expect((await outsider.request.get(`${addon}/join/${link.token}`)).status()).toBe(404);
  expect((await outsider.request.post(`${addon}/join/${link.token}`,{maxRedirects:0,headers:{origin:new URL(admin.page.url()).origin}})).status()).toBe(404);
  expect((await call(admin.request,'GET',`boards/${board}/members`)).body.link).toBeNull();

  // Requests to join: one asked by the private board's address; seen by its Admins alone; approved with a role, and
  // another declined.
  expect((await call(outsider.request,'POST',`boards/${board}/requests`)).body).toEqual({asked:true});
  expect((await call(manager.request,'POST',`boards/${board}/requests`)).body).toEqual({error:'alreadyMember'});
  expect((await call(manager.request,'GET',`boards/${board}/members`)).body.requests).toBeUndefined();
  const requests=(await call(admin.request,'GET',`boards/${board}/members`)).body.requests;
  expect(requests.map((one:{id:string,name:string})=>[one.id,one.name])).toEqual([[people.agent1,'وكيل المحتوى']]);
  expect((await call(admin.request,'PUT',`boards/${board}/requests/${people.agent1}`,{role:'observer'})).body).toMatchObject({id:people.agent1,role:'observer'});
  expect((await call(outsider.request,'GET',`boards/${board}`)).body.you).toEqual({role:'observer',member:true});
  expect((await call(admin.request,'PUT',`boards/${board}/requests/${people.agent1}`,{role:'observer'})).status).toBe(404);
  // Declined, the request is gone and nobody is added.
  expect((await call(admin.request,'DELETE',`boards/${board}/members/${people.agent1}`)).status).toBe(200);
  await call(outsider.request,'POST',`boards/${board}/requests`);
  expect((await call(admin.request,'DELETE',`boards/${board}/requests/${people.agent1}`)).status).toBe(200);
  expect((await call(admin.request,'GET',`boards/${board}/members`)).body.requests).toEqual([]);
  expect((await call(outsider.request,'GET',`boards/${board}`)).status).toBe(404);

  // Every one of these is in the board's activity, with its author.
  const kinds=laneRows(`select kind,person_id as person from plan_board.activity where board_id='${board}' order by id`) as Array<{kind:string,person:string}>;
  expect(kinds.map(one=>one.kind)).toEqual(['board.created','member.added','member.added','member.role','member.role','member.left','member.left','member.added',
   'member.removed','link.made','link.made','link.made','member.joined','member.joined','link.deleted','join.asked','member.added','member.removed','join.asked','join.declined']);
  expect(kinds.find(one=>one.kind==='member.left')?.person).toBe(people.manager);
  // The board's invite links and requests to join are its Admins' alone: the activity its Member and its Observer read
  // holds every other entry, and none of those.
  const adminsAlone=['link.made','link.deleted','join.asked','join.declined'];
  const read=async(who:APIRequestContext)=>((await call(who,'GET',`boards/${board}/activity`)).body as Array<{kind:string}>).map(one=>one.kind).reverse();
  expect(await read(admin.request)).toEqual(kinds.map(one=>one.kind));
  for(const who of [manager.request,viewer.request]) expect(await read(who)).toEqual(kinds.map(one=>one.kind).filter(kind=>!adminsAlone.includes(kind)));

  // Only who acts as Admin keeps a board its Admin: a Company Viewer given Admin before they were one acts as an
  // Observer, is listed so, and does not let the last real Admin go. A Company Administrator on the board acts as its
  // Admin whatever they were given, is listed so, and lets the other Admin go; they leave no board they are not on.
  query(`update plan_board.members set role='admin' where board_id='${board}' and person_id='${people.viewer}'`);
  expect((await call(admin.request,'PATCH',`boards/${board}/members/${people.reviewer}`,{role:'member'})).body).toEqual({error:'lastAdmin'});
  expect((await call(admin.request,'DELETE',`boards/${board}/members/${people.reviewer}`)).body).toEqual({error:'lastAdmin'});
  query(`insert into plan_board.members(company_id,board_id,person_id,role,added_by) values ('10000000-0000-0000-0000-000000000001','${board}','${people.omar}','observer','${people.reviewer}')`);
  const listed=(await call(admin.request,'GET',`boards/${board}/members`)).body.members;
  expect(listed.map((one:{id:string,role:string})=>[one.id,one.role])).toEqual([[people.reviewer,'admin'],[people.manager,'member'],[people.viewer,'observer'],[people.omar,'admin']]);
  expect((await call(admin.request,'PATCH',`boards/${board}/members/${people.reviewer}`,{role:'member'})).body).toEqual({id:people.reviewer,role:'member'});
  const owner=await signedIn(browser,'omar@example.com');
  try {
   const elsewhere=(await call(admin.request,'POST','boards',{name:'Not Omar\'s'})).body.id;
   expect((await call(owner.request,'DELETE',`boards/${elsewhere}/members/${people.omar}`)).status).toBe(404);
   expect((await call(owner.request,'POST',`boards/${elsewhere}/requests`)).body).toEqual({asked:true});
  } finally { await owner.context.close(); }
 } finally { await Promise.all([admin,manager,viewer,outsider].map(one=>one.context.close())); }
});

for(const [language,t] of [['en',en],['ar',ar]] as const) {
 test(`an Admin shares a private board by name, by invite link and by a request, and makes it public, in ${language==='en'?'English':'Arabic'}`,async({browser})=>{
  for(const person of [people.reviewer,people.viewer,people.agent1,people.manager]) query(`update public.people set language='${language}' where id='${person}'`);
  const admin=await signedIn(browser,'reviewer@example.com');
  const viewer=await signedIn(browser,'viewer@example.com');
  const asker=await signedIn(browser,'agent1@example.com');
  const stranger=await browser.newContext({viewport:{width:1280,height:800}});
  try {
   const board=inside(admin.page);
   await expect(board.locator('html')).toHaveAttribute('dir',language==='ar'?'rtl':'ltr');
   // Made private from its form.
   await board.getByLabel(t.boardName).fill(`Share ${language}`);
   await board.getByLabel(t.visibility).selectOption('private');
   await board.getByRole('button',{name:t.makeBoard}).click();
   await expect(board.getByRole('heading',{level:1,name:`Share ${language}`})).toBeVisible();
   await expect(board.getByText(fill(t.yourRole,t.roleAdmin))).toBeVisible();
   await expect(board.getByRole('button',{name:fill(t.visibilityIs,t.visibilityPrivate)})).toBeVisible();
   const boardId=new URL(admin.page.url()).pathname.split('/').at(-1)!;
   // Shared by name, as a Member.
   await board.getByRole('button',{name:t.share,exact:true}).first().click();
   const dialog=board.getByRole('dialog',{name:t.shareTitle});
   await expect(dialog).toBeVisible();
   await dialog.getByRole('textbox',{name:t.nameOrEmail}).fill('مدي');
   await dialog.getByRole('option',{name:'مدير'}).click();
   await dialog.getByLabel(t.role,{exact:true}).selectOption('member');
   await dialog.locator('#invite-button').click();
   await expect(dialog.locator('[data-member]',{hasText:'مدير'})).toBeVisible();
   // A Viewer of the Company is offered Observer alone.
   await dialog.getByRole('textbox',{name:t.nameOrEmail}).fill('viewer@example.com');
   await expect(dialog.getByRole('option',{name:/مشاهد/})).toContainText(t.viewerObserverOnly);
   await dialog.getByRole('option',{name:/مشاهد/}).click();
   await expect(dialog.getByLabel(t.role,{exact:true}).locator('option')).toHaveText([t.roleObserver]);
   await dialog.getByRole('textbox',{name:t.nameOrEmail}).fill('');
   // An invite link, joining as an Observer.
   await dialog.locator('#link-role').selectOption('observer');
   await dialog.getByRole('button',{name:t.makeLink}).click();
   const address=await dialog.getByRole('textbox',{name:t.inviteLink}).inputValue();
   expect(address).toMatch(new RegExp(`${frame}/join/[A-Za-z0-9_-]{43}$`));
   await admin.page.screenshot({path:test.info().outputPath(`plan-board-share-${language}.png`)});
   // The Viewer opens it, is told the role it gives, joins, and reads the board as an Observer, changing nothing.
   await viewer.page.goto(address);
   const invited=inside(viewer.page);
   await expect(invited.getByText(fill(t.invitedAs,t.roleObserver))).toBeVisible();
   await invited.getByRole('button',{name:t.joinBoard}).click();
   await expect(invited.getByRole('heading',{level:1,name:`Share ${language}`})).toBeVisible();
   await expect(viewer.page).toHaveURL(new RegExp(`${frame}/b/${boardId}$`));
   await expect(invited.getByText(fill(t.yourRole,t.roleObserver))).toBeVisible();
   await expect(invited.getByText(t.readOnly)).toBeVisible();
   await expect(invited.getByRole('button',{name:t.addList})).toHaveCount(0);
   await expect(invited.getByRole('button',{name:fill(t.visibilityIs,t.visibilityPrivate)})).toHaveCount(0);
   // Someone of the Company not on the private board sees nothing of it, and asks to join.
   await asker.page.goto(`${frame}/b/${boardId}`);
   const closed=inside(asker.page);
   await expect(closed.getByRole('heading',{level:1,name:t.privateBoard})).toBeVisible();
   await expect(closed.getByText(`Share ${language}`)).toHaveCount(0);
   await closed.getByRole('button',{name:t.askToJoin}).click();
   await expect(closed.getByText(t.askedToJoin)).toBeVisible();
   // The Admin answers: approved as a Member.
   await admin.page.reload();
   await board.getByRole('button',{name:t.share,exact:true}).first().click();
   await dialog.getByRole('tab',{name:new RegExp(t.joinRequests)}).click();
   const request=dialog.locator('[data-request]',{hasText:'وكيل المحتوى'});
   await request.getByLabel(fill(t.approveAs,'وكيل المحتوى')).selectOption('member');
   await request.getByRole('button',{name:t.approve}).click();
   await expect(dialog.getByText(t.noJoinRequests)).toBeVisible();
   await dialog.getByRole('tab',{name:new RegExp(t.boardMembers)}).click();
   await expect(dialog.locator('[data-member]')).toHaveCount(4);
   // The Admin changes the Member's role, then makes the board public.
   await dialog.getByLabel(fill(t.roleOf,'مدير')).selectOption('observer');
   await expect.poll(()=>laneRows(`select role from plan_board.members where board_id='${boardId}' and person_id='${people.manager}'`)).toEqual([{role:'observer'}]);
   await dialog.getByRole('button',{name:t.close}).click();
   await board.getByRole('button',{name:fill(t.visibilityIs,t.visibilityPrivate)}).click();
   await board.getByRole('menuitemradio',{name:new RegExp(t.visibilityPublic)}).click();
   await expect(board.getByRole('button',{name:fill(t.visibilityIs,t.visibilityPublic)})).toBeVisible();
   await expect.poll(()=>laneRows(`select visibility from plan_board.boards where id='${boardId}'`)).toEqual([{visibility:'public'}]);
   // Someone signed out opens its address: the board, read only, with nothing of the Company around it.
   const visitorPage=await stranger.newPage();
   await visitorPage.goto(`${frame}/b/${boardId}`);
   await expect(visitorPage).toHaveURL(new RegExp(`${frame}/b/${boardId}$`));
   const shown=inside(visitorPage);
   await expect(shown.getByRole('heading',{level:1,name:`Share ${language}`})).toBeVisible();
   await expect(shown.getByText(en.publicReadOnly)).toBeVisible();
   await expect(shown.getByRole('button',{name:en.share})).toHaveCount(0);
   await expect(shown.getByRole('button',{name:en.addList})).toHaveCount(0);
   // The asker, now a Member, leaves the board from the Share dialog.
   await asker.page.goto(`${frame}/b/${boardId}`);
   await expect(closed.getByText(fill(t.yourRole,t.roleMember))).toBeVisible();
   await closed.getByRole('button',{name:t.share,exact:true}).click();
   await closed.getByRole('button',{name:t.leaveBoard}).click();
   await expect(closed.getByText(t.notOnBoard)).toBeVisible();
   expect(laneRows(`select count(*)::int as n from plan_board.members where board_id='${boardId}' and person_id='${people.agent1}'`)).toEqual([{n:0}]);
   await asker.page.screenshot({path:test.info().outputPath(`plan-board-left-${language}.png`)});
   // Made private again, the signed-out visitor's address goes to sign-in and back, as any board's does.
   await board.getByRole('button',{name:fill(t.visibilityIs,t.visibilityPublic)}).click();
   await board.getByRole('menuitemradio',{name:new RegExp(t.visibilityPrivate)}).click();
   await expect.poll(()=>laneRows(`select visibility from plan_board.boards where id='${boardId}'`)).toEqual([{visibility:'private'}]);
   await visitorPage.reload();
   await expect(visitorPage).toHaveURL(new RegExp(`/sign-in\\?next=${encodeURIComponent(`${frame}/b/${boardId}`)}$`));
  } finally {
   for(const person of [people.reviewer,people.viewer,people.agent1,people.manager]) query(`update public.people set language='en' where id='${person}'`);
   await Promise.all([admin.context.close(),viewer.context.close(),asker.context.close(),stranger.close()]);
  }
 });
}

// A members read the Share dialog makes is held and answered after a visibility change is saved, with what it read
// (private): whether it set out before the change was sent or while it was on its way, the control still says Public.
for(const when of ['before the change was sent','while the change was on its way'] as const) {
 test(`a read of the board's members that set out ${when} does not draw the visibility it read`,async({browser})=>{
  const owner=await signedIn(browser,'omar@example.com');
  try {
   const boardId=(await call(owner.request,'POST','boards',{name:'Held read',visibility:'private'})).body.id as string;
   let releaseRead:()=>void=()=>{}, releaseChange:()=>void=()=>{};
   const readHeld=new Promise<void>(done=>{ releaseRead=done; });
   const changeHeld=new Promise<void>(done=>{ releaseChange=done; });
   let readSent=false, readBody='';
   await owner.page.route(`**/api/boards/${boardId}/members`,async route=>{
    if(readSent) return route.continue();
    readSent=true;
    const answer=await route.fetch();
    const body=await answer.text();
    readBody=body;
    await readHeld;
    await route.fulfill({response:answer,body});
   });
   // Before: the change is answered at once. While: it waits until the read has set out and read private.
   if(when==='while the change was on its way') await owner.page.route(`**/api/boards/${boardId}`,async route=>{
    if(route.request().method()!=='PATCH') return route.continue();
    await changeHeld;
    await route.continue();
   });
   await owner.page.goto(`${frame}/b/${boardId}`);
   const board=inside(owner.page);
   const changeTo=async()=>{
    await board.getByRole('button',{name:fill(en.visibilityIs,en.visibilityPrivate)}).click();
    await board.getByRole('menuitemradio',{name:new RegExp(en.visibilityPublic)}).click();
   };
   // The held read has read the board as it was (private) before the change is saved.
   const readPrivate=()=>expect.poll(()=>readBody&&JSON.parse(readBody).visibility).toBe('private');
   if(when==='before the change was sent') {
    await board.getByRole('button',{name:en.share}).click();
    await readPrivate();
    // Opened over the Share dialog, every choice of the menu is on top where the two overlap, so it can be picked.
    await board.getByRole('button',{name:fill(en.visibilityIs,en.visibilityPrivate)}).click();
    expect(await board.locator('.visibility-menu').evaluate(menu=>[...menu.querySelectorAll('button')].map(choice=>{
     const box=choice.getBoundingClientRect();
     return choice.contains(document.elementFromPoint(box.left+box.width/2,box.top+box.height/2));
    }))).toEqual([true,true,true]);
    await board.getByRole('menuitemradio',{name:new RegExp(en.visibilityPublic)}).click();
   } else {
    await changeTo();
    await board.getByRole('button',{name:en.share}).click();
    await readPrivate();
    releaseChange();
   }
   await expect.poll(()=>laneRows(`select visibility from plan_board.boards where id='${boardId}'`)).toEqual([{visibility:'public'}]);
   // The change has been answered (the control no longer busy) before the held read is.
   await expect(board.locator('#visibility-button')).toHaveAttribute('aria-busy','false');
   await expect(board.getByRole('button',{name:fill(en.visibilityIs,en.visibilityPublic)})).toBeVisible();
   // Once the held read is answered and drawn (its members listed), the control still says what was saved.
   await expect(board.locator('#share ul.people li')).toHaveCount(0);
   releaseRead();
   await expect(board.locator('#share ul.people li')).not.toHaveCount(0);
   await expect(board.getByRole('button',{name:fill(en.visibilityIs,en.visibilityPublic)})).toBeVisible();
  } finally { await owner.context.close(); }
 });
}
