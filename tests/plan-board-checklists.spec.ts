import { test, expect, freshSeed } from './fresh-seed';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dbContainerOf } from './lane.mjs';
import { signIn } from './sign-in';

// #1374 (spec #1365, stories 43 and 44): a Plan card's checklists. First at the Add-on's own HTTP interface, reached
// through gtmworks's gate as a signed-in person: checklists added (empty, or copying another's items), renamed, reordered
// and deleted; items added, ticked, renamed, reordered (into another checklist too), given a member and a due date,
// deleted, and turned into a card in the same list; each change an activity entry; an item's due date reminded; a list's
// copy carrying its cards' checklists. Then as a person sees it in the browser, in English and in Arabic, and live on a
// second person's open card.
const reviewer='20000000-0000-0000-0000-000000000003', manager='20000000-0000-0000-0000-000000000002';
const frame='/c/rs-learning/plan', addon='/c/rs-learning/plan/addon';
const en=JSON.parse(readFileSync('addons/plan-board/messages/en.json','utf8')) as Record<string,string>;
const ar=JSON.parse(readFileSync('addons/plan-board/messages/ar.json','utf8')) as Record<string,string>;
const query=(sql:string)=>execFileSync('docker',['exec','-i',dbContainerOf(),'psql','-U','supabase_admin','-d','postgres','-v','ON_ERROR_STOP=1','-qc',sql],{encoding:'utf8'});
const fill=(said:string,...values:string[])=>said.replace(/\{(\d+)\}/g,(_,index)=>values[Number(index)]??'');
const origin=2**47, step=16384;

test.describe.configure({mode:'serial'});
test.beforeAll(async({},testInfo)=>{ freshSeed(testInfo); });

async function signedIn(browser:Browser,email:string,path=frame) {
 const context=await browser.newContext({viewport:{width:1280,height:900},timezoneId:'Africa/Cairo'});
 const page=await context.newPage();
 await signIn(page,email,path);
 return {context,page};
}
/** One call of the Add-on's API through the gate, as its page makes it. */
async function call(request:APIRequestContext,method:string,path:string,body?:unknown) {
 const answer=await request.fetch(`${addon}/api/${path}`,{method,headers:body===undefined?{}:{'content-type':'application/json'},data:body===undefined?undefined:JSON.stringify(body)});
 const text=await answer.text();
 return {status:answer.status(),body:text?JSON.parse(text):null};
}
type Entry={id:number,kind:string,card:string|null,before:unknown,after:unknown,person:{id:string}};
const activity=async(request:APIRequestContext,board:string)=>(await call(request,'GET',`boards/${board}/activity?limit=200`)).body as Entry[];
type Card={id:string,name:string,list:string,members:string[],due:string|null,checklists:{id:string,name:string,position:number,items:{id:string,name:string,position:number,checked:boolean,member:string|null,due:string|null}[]}[]};
const cardsOf=async(request:APIRequestContext,board:string)=>((await call(request,'GET',`boards/${board}`)).body.lists as {cards:Card[]}[]).flatMap(list=>list.cards);
const cardOf=async(request:APIRequestContext,board:string,id:string)=>(await cardsOf(request,board)).find(card=>card.id===id)!;

test('through the gate, a Plan card\'s checklists and their items are added, copied, renamed, reordered, ticked, given a member and a due date, deleted and turned into a card, each an activity entry (#1374)',async({browser})=>{
 const {context,page}=await signedIn(browser,'reviewer@example.com');
 const viewer=await signedIn(browser,'viewer@example.com');
 const request=page.request;
 try {
  const board=(await call(request,'POST','boards',{name:'Checklists'})).body.id as string;
  const ideas=(await call(request,'POST',`boards/${board}/lists`,{name:'Ideas'})).body.id as string;
  const brief=(await call(request,'POST',`lists/${ideas}/cards`,{name:'Brief'})).body as Card;
  const other=(await call(request,'POST',`lists/${ideas}/cards`,{name:'Other'})).body.id as string;
  // A card starts with none.
  expect(brief.checklists).toEqual([]);
  const since=(await activity(request,board))[0].id;

  // A checklist, by its name, at the end of the card; its items at the end of it.
  const added=await call(request,'POST',`cards/${brief.id}/checklists`,{name:'  Launch steps '});
  expect(added.status).toBe(201);
  expect(added.body.checklists).toEqual([{id:added.body.made.id,name:'Launch steps',position:origin,items:[]}]);
  const launch=added.body.made.id as string;
  const item=async(checklist:string,name:string)=>{ const made=await call(request,'POST',`checklists/${checklist}/items`,{name}); expect(made.status).toBe(201); return made.body.made.id as string; };
  const a=await item(launch,'Write brief'), b=await item(launch,'Shoot video'), c=await item(launch,'Publish');
  const review=(await call(request,'POST',`cards/${brief.id}/checklists`,{name:'Review'})).body.made.id as string;
  // Renamed, and moved before the first; an item moved within its checklist, and one into the other checklist.
  expect((await call(request,'PATCH',`checklists/${review}`,{name:'Sign-off'})).status).toBe(200);
  expect((await call(request,'PATCH',`checklists/${review}`,{position:origin/2})).status).toBe(200);
  expect((await call(request,'PATCH',`items/${c}`,{position:origin+step/2})).status).toBe(200);
  expect((await call(request,'PATCH',`items/${b}`,{checklist:review,position:origin})).status).toBe(200);
  // Ticked, ticked and unticked; given its own member and due date; its text changed.
  await call(request,'PATCH',`items/${a}`,{checked:true});
  await call(request,'PATCH',`items/${c}`,{checked:true});
  await call(request,'PATCH',`items/${c}`,{checked:false});
  await call(request,'PATCH',`items/${a}`,{member:manager});
  await call(request,'PATCH',`items/${a}`,{due:'2027-05-01T12:00:00+03:00'});
  const renamed=await call(request,'PATCH',`items/${a}`,{name:'Write the brief'});
  // A change to what it already is writes nothing.
  await call(request,'PATCH',`items/${a}`,{checked:true});
  await call(request,'PATCH',`checklists/${review}`,{name:'Sign-off'});
  // The card as the board reads it: its checklists in order, each with its items in order.
  const due='2027-05-01T09:00:00.000Z';
  const checklists=[
   {id:review,name:'Sign-off',position:origin/2,items:[{id:b,name:'Shoot video',position:origin,checked:false,member:null,due:null}]},
   {id:launch,name:'Launch steps',position:origin,items:[{id:a,name:'Write the brief',position:origin,checked:true,member:manager,due},{id:c,name:'Publish',position:origin+step/2,checked:false,member:null,due:null}]},
  ];
  expect(renamed.body.checklists).toEqual(checklists);
  expect((await cardOf(request,board,brief.id)).checklists).toEqual(checklists);

  // Items copied from another checklist of the board: their text, none ticked, with no member or due date.
  const copied=await call(request,'POST',`cards/${other}/checklists`,{name:'Copied',copyFrom:launch});
  expect(copied.status).toBe(201);
  const [x,y]=copied.body.made.items as string[];
  expect(copied.body.checklists).toEqual([{id:copied.body.made.id,name:'Copied',position:origin,items:[
   {id:x,name:'Write the brief',position:origin,checked:false,member:null,due:null},{id:y,name:'Publish',position:origin+step/2,checked:false,member:null,due:null}]}]);

  // An item deleted; an item turned into a card, at the end of the same list, with its member and due date, and gone from
  // its checklist; a checklist deleted with its items.
  expect((await call(request,'DELETE',`items/${c}`)).status).toBe(200);
  const converted=await call(request,'POST',`items/${a}/card`);
  expect(converted.status).toBe(201);
  const made=converted.body.made as Card;
  expect(made).toMatchObject({name:'Write the brief',list:ideas,members:[manager],due,checklists:[]});
  expect(converted.body.checklists.find((one:{id:string})=>one.id===launch).items).toEqual([]);
  expect((await cardsOf(request,board)).map(card=>card.name)).toEqual(['Brief','Other','Write the brief']);
  expect((await call(request,'DELETE',`checklists/${launch}`)).status).toBe(200);
  expect((await cardOf(request,board,brief.id)).checklists.map(one=>one.name)).toEqual(['Sign-off']);
  expect((await call(request,'PATCH',`items/${a}`,{checked:true})).status).toBe(404);

  // Every change, newest first, by the person who made it, with its values before and after, on its card.
  const entries=(await activity(request,board)).filter(entry=>entry.id>since);
  expect(entries.map(entry=>[entry.kind,entry.before,entry.after])).toEqual([
   ['checklist.deleted',{checklist:launch,name:'Launch steps'},null],
   ['card.created',null,{name:'Write the brief',list:ideas,position:origin+2*step,fromItem:a,members:[manager],due}],
   ['item.converted',{item:a,checklist:launch,name:'Write the brief'},{card:made.id}],
   ['item.deleted',{item:c,checklist:launch,name:'Publish'},null],
   ['checklist.added',null,{checklist:copied.body.made.id,name:'Copied',position:origin,copiedFrom:launch,
    items:[{item:x,name:'Write the brief',position:origin},{item:y,name:'Publish',position:origin+step/2}]}],
   ['item.renamed',{item:a,name:'Write brief'},{item:a,name:'Write the brief'}],
   ['item.due_changed',{item:a,due:null},{item:a,due}],
   ['item.member_changed',{item:a,member:null},{item:a,member:manager}],
   ['item.unchecked',{item:c,checked:true},{item:c,checked:false}],
   ['item.checked',{item:c,checked:false},{item:c,checked:true}],
   ['item.checked',{item:a,checked:false},{item:a,checked:true}],
   ['item.moved',{item:b,checklist:launch,position:origin+step},{item:b,checklist:review,position:origin}],
   ['item.moved',{item:c,checklist:launch,position:origin+2*step},{item:c,checklist:launch,position:origin+step/2}],
   ['checklist.moved',{checklist:review,position:origin+step},{checklist:review,position:origin/2}],
   ['checklist.renamed',{checklist:review,name:'Review'},{checklist:review,name:'Sign-off'}],
   ['checklist.added',null,{checklist:review,name:'Review',position:origin+step,items:[]}],
   ['item.added',null,{checklist:launch,item:c,name:'Publish',position:origin+2*step}],
   ['item.added',null,{checklist:launch,item:b,name:'Shoot video',position:origin+step}],
   ['item.added',null,{checklist:launch,item:a,name:'Write brief',position:origin}],
   ['checklist.added',null,{checklist:launch,name:'Launch steps',position:origin,items:[]}],
  ]);
  for(const entry of entries) expect(entry.person.id).toBe(reviewer);
  expect(entries.map(entry=>entry.card)).toEqual([brief.id,made.id,brief.id,brief.id,other,...Array(15).fill(brief.id)]);

  // An item's due date is a dated thing of the board: its reminder is recorded a day before, once for that due date, for
  // its member, or for the card's members when it has none.
  const soon=new Date(Date.now()+20*60*60_000).toISOString().replace(/\.\d+Z$/,'.000Z');
  const mine=await item(review,'Approve'), nobodys=await item(review,'Archive');
  await call(request,'PATCH',`items/${mine}`,{member:reviewer});
  await call(request,'POST',`cards/${brief.id}/members`,{person:manager});
  for(const one of [mine,nobodys]) await call(request,'PATCH',`items/${one}`,{due:soon});
  // A ticked item is not reminded of.
  const ticked=await item(review,'Done already');
  await call(request,'PATCH',`items/${ticked}`,{checked:true});
  await call(request,'PATCH',`items/${ticked}`,{due:soon});
  await expect.poll(async()=>((await call(request,'GET',`cards/${brief.id}/reminders`)).body as {item:string}[]).map(one=>one.item).sort(),{timeout:15000})
   .toEqual([mine,nobodys].sort());
  const reminders=(await call(request,'GET',`cards/${brief.id}/reminders`)).body as {item:string,due:string,reminder:number,people:string[]}[];
  expect(reminders.find(one=>one.item===mine)).toMatchObject({due:soon,reminder:1440,people:[reviewer]});
  expect(reminders.find(one=>one.item===nobodys)).toMatchObject({due:soon,reminder:1440,people:[manager]});

  // A list's copy carries its cards' checklists, each item as it is.
  await call(request,'PATCH',`items/${b}`,{checked:true});
  const copy=(await call(request,'POST',`lists/${ideas}/copy`,{name:'Ideas again'})).body;
  const briefCopy=copy.cards.find((card:Card)=>card.name==='Brief') as Card;
  expect(briefCopy.checklists.map(one=>[one.name,one.items.map(each=>[each.name,each.checked,each.member,each.due])])).toEqual([
   ['Sign-off',[['Shoot video',true,null,null],['Approve',false,reviewer,soon],['Archive',false,null,soon],['Done already',true,null,soon]]]]);
  expect(briefCopy.checklists[0].id).not.toBe(review);
  // A reminder recorded stays recorded once its item is deleted.
  expect((await call(request,'DELETE',`items/${nobodys}`)).status).toBe(200);
  expect(((await call(request,'GET',`cards/${brief.id}/reminders`)).body as {item:string}[]).map(one=>one.item).sort()).toEqual([mine,nobodys].sort());

  // Refused: an empty or too long text, a copy from another board's checklist, two changes at once, a tick that is not
  // one, a member who is nobody of the Company, a due date without its offset, a move to another card's checklist.
  const otherBoard=(await call(request,'POST','boards',{name:'Elsewhere'})).body.id as string;
  const elsewhere=(await call(request,'POST',`boards/${otherBoard}/lists`,{name:'There'})).body.id as string;
  const theirCard=(await call(request,'POST',`lists/${elsewhere}/cards`,{name:'Theirs'})).body.id as string;
  const theirs=(await call(request,'POST',`cards/${theirCard}/checklists`,{name:'Theirs'})).body.made.id as string;
  const copiedChecklist=copied.body.made.id as string;
  for(const [method,path,body,reason] of [
   ['POST',`cards/${brief.id}/checklists`,{name:'  '},'nameMissing'],
   ['POST',`cards/${brief.id}/checklists`,{name:'x'.repeat(513)},'nameTooLong'],
   ['POST',`cards/${brief.id}/checklists`,{name:'Copy',copyFrom:theirs},'checklistInvalid'],
   ['POST',`checklists/${review}/items`,{name:''},'nameMissing'],
   ['PATCH',`checklists/${review}`,{name:'A',position:1},'oneChange'],
   ['PATCH',`items/${b}`,{name:'A',checked:true},'oneChange'],
   ['PATCH',`items/${b}`,{checked:'yes'},'checkedInvalid'],
   ['PATCH',`items/${b}`,{member:'20000000-0000-0000-0000-00000000dead'},'personInvalid'],
   ['PATCH',`items/${b}`,{due:'2027-05-01T09:00:00'},'dueInvalid'],
   ['PATCH',`items/${b}`,{checklist:copiedChecklist,position:1},'checklistInvalid'],
   ['PATCH',`items/${b}`,{checklist:theirs,position:1},'checklistInvalid'],
  ] as const) expect(await call(request,method,path,body),`${method} ${path} ${JSON.stringify(body)}`).toEqual({status:400,body:{error:reason}});
  // A Viewer changes nothing of a checklist, and reads it.
  for(const [method,path] of [['POST',`cards/${brief.id}/checklists`],['PATCH',`checklists/${review}`],['DELETE',`checklists/${review}`],
   ['POST',`checklists/${review}/items`],['PATCH',`items/${b}`],['DELETE',`items/${b}`],['POST',`items/${b}/card`]] as const) {
   expect(await call(viewer.page.request,method,path,method==='DELETE'?undefined:{name:'A'}),`${method} ${path}`).toEqual({status:403,body:{error:'readOnly'}});
  }
  expect((await cardOf(viewer.page.request,board,brief.id)).checklists.map(one=>one.name)).toEqual(['Sign-off']);
 } finally { await Promise.all([context.close(),viewer.context.close()]); }
});

// ---------- in the browser ----------
const inside=(page:Page)=>page.frameLocator('iframe');

for(const [language,t] of [['en',en],['ar',ar]] as const) {
 test(`a Member adds checklists to an open card, copies, ticks, hides, reorders, assigns, dates, converts and deletes their items, in ${language==='en'?'English':'Arabic'} (#1374)`,async({browser})=>{
  query(`update public.people set language='${language}' where id='${reviewer}'`);
  const {context,page}=await signedIn(browser,'reviewer@example.com');
  const request=page.request;
  try {
   const board=(await call(request,'POST','boards',{name:`Checklists ${language}`})).body.id as string;
   const ideas=(await call(request,'POST',`boards/${board}/lists`,{name:'Ideas'})).body.id as string;
   const launch=(await call(request,'POST',`lists/${ideas}/cards`,{name:'Launch'})).body.id as string;
   // Another card with a checklist to copy items from.
   const template=(await call(request,'POST',`lists/${ideas}/cards`,{name:'Template'})).body.id as string;
   const steps=(await call(request,'POST',`cards/${template}/checklists`,{name:'Steps'})).body.made.id as string;
   for(const name of ['Draft','Review']) await call(request,'POST',`checklists/${steps}/items`,{name});
   await page.goto(`${frame}/c/${launch}`);
   const inner=inside(page);
   await expect(inner.locator('html')).toHaveAttribute('dir',language==='ar'?'rtl':'ltr');
   const open=inner.getByRole('dialog',{name:'Launch'});
   await expect(open).toBeVisible();
   const front=inner.locator(`#canvas [data-card="${launch}"]`);
   await expect(front.locator('.checklist-badge')).toHaveCount(0);

   // A checklist added from the card's Checklist button, its title as typed, copying the items of another.
   await open.getByRole('button',{name:t.checklist,exact:true}).click();
   const adding=open.getByRole('dialog',{name:t.addChecklist});
   await expect(adding.getByRole('textbox',{name:t.checklistTitle})).toHaveValue(t.checklistDefault);
   await adding.getByRole('textbox',{name:t.checklistTitle}).fill('Shoot');
   await adding.getByRole('combobox',{name:t.copyItemsFrom}).selectOption({label:'Steps'});
   await adding.getByRole('button',{name:t.addChecklistButton}).click();
   const shoot=open.locator('.checklist',{has:inner.locator('.checklist-title',{hasText:'Shoot'})});
   await expect(shoot.getByRole('checkbox')).toHaveCount(2);
   // The item composer opens in it: Enter adds an item and keeps it open for the next.
   const composer=shoot.getByRole('textbox',{name:t.addItemPlaceholder});
   await expect(composer).toBeFocused();
   await composer.fill('Edit');
   await composer.press('Enter');
   await expect(composer).toBeFocused();
   await composer.fill('Post');
   await composer.press('Enter');
   await expect(shoot.getByRole('checkbox')).toHaveCount(4);
   await composer.press('Escape');
   await expect(composer).toHaveCount(0);
   const progress=shoot.getByRole('progressbar',{name:fill(t.checklistProgress,'Shoot')});
   await expect(progress).toHaveAttribute('aria-valuenow','0');

   // Ticking moves the progress bar and the card front's badge, done of total.
   await shoot.getByRole('checkbox',{name:'Draft'}).check();
   await shoot.getByRole('checkbox',{name:'Review'}).check();
   await expect(progress).toHaveAttribute('aria-valuenow','50');
   await expect(front.locator('.checklist-badge')).toHaveAttribute('aria-label',fill(t.checklistBadge,'2','4'));
   await expect(front.locator('.checklist-badge')).toContainText(fill(t.cardCount,'2','4'));
   // Checked items hidden, and shown again.
   await shoot.getByRole('button',{name:t.hideCheckedItems}).click();
   await expect(shoot.getByRole('checkbox')).toHaveCount(2);
   await shoot.getByRole('button',{name:fill(t.showCheckedItems,'2')}).click();
   await expect(shoot.getByRole('checkbox')).toHaveCount(4);

   // An item's text changed in place.
   await shoot.getByRole('button',{name:fill(t.editItem,'Edit')}).click();
   await shoot.getByRole('textbox',{name:t.itemText}).fill('Edit the cut');
   await shoot.getByRole('textbox',{name:t.itemText}).press('Enter');
   await expect(shoot.getByRole('checkbox',{name:'Edit the cut'})).toBeVisible();
   // Reordered from the keyboard: Alt+↑ takes Post to the top.
   await shoot.getByRole('button',{name:fill(t.editItem,'Post')}).focus();
   // Each move waits for the one before it to be saved, so each is its own entry.
   for(let n=0;n<3;n++) {
    const moved=page.waitForResponse(answer=>answer.request().method()==='PATCH'&&/\/items\/[^/]+$/.test(answer.url()));
    await page.keyboard.press('Alt+ArrowUp');
    await moved;
   }
   await expect.poll(async()=>(await shoot.locator('.item .item-name').allTextContents())).toEqual(['Post','Draft','Review','Edit the cut']);

   // A second checklist, empty, dragged by its head above the first.
   await open.getByRole('button',{name:t.checklist,exact:true}).click();
   await adding.getByRole('textbox',{name:t.checklistTitle}).fill('Later');
   await adding.getByRole('button',{name:t.addChecklistButton}).click();
   await open.getByRole('textbox',{name:t.addItemPlaceholder}).press('Escape');
   const later=open.locator('.checklist',{has:inner.locator('.checklist-title',{hasText:'Later'})});
   await later.locator('.checklist-mark').dragTo(shoot.locator('.checklist-head'),{targetPosition:{x:20,y:4}});
   await expect.poll(async()=>(await open.locator('.checklist-title').allTextContents())).toEqual(['Later','Shoot']);
   // An item dragged into the other checklist.
   await shoot.locator('.item',{hasText:'Review'}).locator('.item-handle').dragTo(later.locator('.progress'));
   await expect.poll(async()=>(await later.locator('.item .item-name').allTextContents())).toEqual(['Review']);
   await expect(front.locator('.checklist-badge')).toHaveAttribute('aria-label',fill(t.checklistBadge,'2','4'));

   // An item given its own member and its own due date.
   await shoot.getByRole('button',{name:fill(t.itemMember,'Post')}).click();
   const assign=open.getByRole('dialog',{name:t.assignItem});
   await assign.getByRole('searchbox',{name:t.searchMembers}).fill('مدير');
   await assign.getByRole('button',{name:'مدير'}).click();
   await expect(shoot.getByRole('button',{name:fill(t.itemMemberIs,'Post','مدير')})).toBeVisible();
   await shoot.getByRole('button',{name:fill(t.itemDue,'Post')}).click();
   const dating=open.getByRole('dialog',{name:t.itemDueTitle});
   await dating.getByLabel(t.dueDateDay).fill('2027-02-01');
   await dating.getByLabel(t.dueDateTime).fill('09:00');
   await dating.getByRole('button',{name:t.save}).click();
   await expect(shoot.getByRole('button',{name:new RegExp(`^${fill(t.itemDueIs,'Post','.*')}$`)})).toBeVisible();
   await expect.poll(async()=>(await cardOf(request,board,launch)).checklists[1].items[0]).toMatchObject({name:'Post',member:manager,due:'2027-02-01T07:00:00.000Z'});

   // An item turned into a card: the card is in the same list, and the item is gone.
   await shoot.getByRole('button',{name:fill(t.itemActions,'Edit the cut')}).click();
   await open.getByRole('dialog',{name:t.itemActionsTitle}).getByRole('button',{name:t.convertToCard}).click();
   await expect(shoot.getByRole('checkbox',{name:'Edit the cut'})).toHaveCount(0);
   await expect(inner.locator('#canvas .card .card-name')).toHaveText(['Launch','Template','Edit the cut']);
   // An item deleted, and the empty checklist deleted once confirmed.
   await shoot.getByRole('button',{name:fill(t.itemActions,'Draft')}).click();
   await open.getByRole('dialog',{name:t.itemActionsTitle}).getByRole('button',{name:t.deleteItem}).click();
   await expect(shoot.getByRole('checkbox')).toHaveCount(1);
   await later.getByRole('button',{name:fill(t.deleteChecklistNamed,'Later')}).click();
   await open.getByRole('dialog',{name:fill(t.deleteChecklistTitle,'Later')}).getByRole('button',{name:t.deleteChecklist}).click();
   await expect(open.locator('.checklist')).toHaveCount(1);
   await expect(front.locator('.checklist-badge')).toHaveAttribute('aria-label',fill(t.checklistBadge,'0','1'));
   // Every item ticked: the bar and the badge say all are done.
   await shoot.getByRole('checkbox',{name:'Post'}).check();
   await expect(progress).toHaveAttribute('aria-valuenow','100');
   await expect(shoot.locator('.progress')).toHaveClass(/all-done/);
   await expect(front.locator('.checklist-badge')).toHaveClass(/all-done/);
   await page.screenshot({path:test.info().outputPath(`plan-board-checklists-${language}.png`)});

   // After a reload, everything is where it was put.
   await page.reload();
   const again=inside(page).getByRole('dialog',{name:'Launch'});
   await expect(again.locator('.checklist-title')).toHaveText(['Shoot']);
   await expect(again.getByRole('checkbox',{name:'Post'})).toBeChecked();
   await expect(inside(page).locator(`#canvas [data-card="${launch}"] .checklist-badge`)).toHaveAttribute('aria-label',fill(t.checklistBadge,'1','1'));
   const kinds=(await activity(request,board)).map(entry=>entry.kind);
   expect(kinds.slice(0,21)).toEqual(['item.checked','checklist.deleted','item.deleted','card.created','item.converted','item.due_changed','item.member_changed',
    'item.moved','checklist.moved','checklist.added','item.moved','item.moved','item.moved','item.renamed','item.checked','item.checked','item.added','item.added',
    'checklist.added','item.added','item.added']);

   // A shared link opens the card for the Company's Viewer: the checklist reads, and nothing changes it.
   const viewer=await signedIn(browser,'viewer@example.com',`${frame}/c/${launch}`);
   try {
    const seen=inside(viewer.page).getByRole('dialog',{name:'Launch'});
    await expect(seen.getByRole('checkbox',{name:'Post'})).toBeDisabled();
    await expect(seen.getByRole('button',{name:t.addItem})).toHaveCount(0);
    await expect(seen.getByRole('button',{name:t.checklist,exact:true})).toHaveCount(0);
   } finally { await viewer.context.close(); }
  } finally {
   query(`update public.people set language='en' where id='${reviewer}'`);
   await context.close();
  }
 });
}

test('one person\'s checklist changes appear on another\'s open card and card front within a second, without a reload (#1374)',async({browser})=>{
 const one=await signedIn(browser,'reviewer@example.com');
 const other=await signedIn(browser,'manager@example.com');
 const request=one.page.request;
 try {
  const board=(await call(request,'POST','boards',{name:'Checklists live'})).body.id as string;
  const list=(await call(request,'POST',`boards/${board}/lists`,{name:'Ideas'})).body.id as string;
  const card=(await call(request,'POST',`lists/${list}/cards`,{name:'Brief'})).body.id as string;
  expect((await call(request,'POST',`boards/${board}/members`,{person:manager,role:'member'})).status).toBe(201);
  await other.page.goto(`${frame}/c/${card}`);
  const theirs=inside(other.page);
  const open=theirs.getByRole('dialog',{name:'Brief'});
  await expect(open).toBeVisible();
  await expect(theirs.locator('#live')).toHaveAttribute('data-live','open');
  // A mark on the page inside the frame: it is still there at the end, so the page was never loaded again.
  await theirs.locator('body').evaluate(()=>{ (window as unknown as {kept:boolean}).kept=true; });
  const checklist=(await call(request,'POST',`cards/${card}/checklists`,{name:'Steps'})).body.made.id as string;
  const first=(await call(request,'POST',`checklists/${checklist}/items`,{name:'First'})).body.made.id as string;
  const second=(await call(request,'POST',`checklists/${checklist}/items`,{name:'Second'})).body.made.id as string;
  await expect(open.locator('.checklists').getByRole('checkbox')).toHaveCount(2,{timeout:1000});
  await call(request,'PATCH',`items/${second}`,{checked:true});
  await expect(open.getByRole('checkbox',{name:'Second'})).toBeChecked({timeout:1000});
  await expect(theirs.locator(`#canvas [data-card="${card}"] .checklist-badge`)).toHaveAttribute('aria-label',fill(en.checklistBadge,'1','2'),{timeout:1000});
  await call(request,'PATCH',`items/${second}`,{position:2**46});
  await call(request,'PATCH',`items/${first}`,{name:'First draft'});
  await call(request,'PATCH',`items/${first}`,{member:reviewer});
  await expect(open.locator('.item .item-name')).toHaveText(['Second','First draft'],{timeout:1000});
  await expect(open.getByRole('button',{name:fill(en.itemMemberIs,'First draft','مراجع')})).toBeVisible({timeout:1000});
  // Turned into a card: the item leaves the checklist, and the card is on the list, with the item's member.
  const made=(await call(request,'POST',`items/${first}/card`)).body.made.id as string;
  await expect(open.locator('.checklists').getByRole('checkbox')).toHaveCount(1,{timeout:1000});
  await expect(theirs.locator(`#canvas [data-card="${made}"]`)).toHaveText('First draft',{timeout:1000});
  await call(request,'DELETE',`checklists/${checklist}`);
  await expect(open.locator('.checklist')).toHaveCount(0,{timeout:1000});
  await expect(theirs.locator(`#canvas [data-card="${card}"] .checklist-badge`)).toHaveCount(0);
  expect(await theirs.locator('body').evaluate(()=>(window as unknown as {kept?:boolean}).kept)).toBe(true);
 } finally { await Promise.all([one.context.close(),other.context.close()]); }
});
