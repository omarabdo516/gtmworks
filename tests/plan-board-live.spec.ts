import { test, expect, freshSeed, laneRows } from './fresh-seed';
import type { APIRequestContext, Browser, FrameLocator, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dbContainerOf } from './lane.mjs';
import { signIn } from './sign-in';

// #1369 (spec #1365, "Live changes", story 31): every open board holds one socket to the Add-on, carried by gtmworks's
// web server, and every change by anyone (a new Plan card, a move, a rename, an archive) appears for every other person
// on the board within a second, without a reload. A change is written and in the board's activity before it is sent;
// a person whose connection dropped sees every change made meanwhile once it is back. (The socket closing within five
// seconds of a Role, membership or session ending is plan-board.spec.ts's, for the board's socket too.)
const reviewer='20000000-0000-0000-0000-000000000003', manager='20000000-0000-0000-0000-000000000002';
const frame='/c/rs-learning/plan', addon='/c/rs-learning/plan/addon';
const en=JSON.parse(readFileSync('addons/plan-board/messages/en.json','utf8')) as Record<string,string>;
const ar=JSON.parse(readFileSync('addons/plan-board/messages/ar.json','utf8')) as Record<string,string>;
const query=(sql:string)=>execFileSync('docker',['exec','-i',dbContainerOf(),'psql','-U','supabase_admin','-d','postgres','-v','ON_ERROR_STOP=1','-qc',sql],{encoding:'utf8'});
const fill=(said:string,...values:string[])=>said.replace(/\{(\d+)\}/g,(_,index)=>values[Number(index)]??'');
// The line: a change made by one person is on the other's board within a second of being saved.
const second=1000;

test.describe.configure({mode:'serial'});
test.beforeAll(async({},testInfo)=>{ freshSeed(testInfo); });
const speaking=(language:'en'|'ar')=>query(`update public.people set language='${language}' where id in ('${reviewer}','${manager}')`);
test.afterEach(()=>{ speaking('en'); });

async function signedIn(browser:Browser,email:string,path=frame) {
 const context=await browser.newContext({viewport:{width:1600,height:800}});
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
type Entry={id:number,kind:string,list:string|null,card:string|null,before:unknown,after:unknown,person:{id:string,name:string}};
/** A board made through the gate, with its lists and a Plan card in the first. */
async function boardWith(request:APIRequestContext,name:string,lists:string[]) {
 const board=(await call(request,'POST','boards',{name})).body.id as string;
 const ids:Record<string,string>={};
 for(const list of lists) ids[list]=(await call(request,'POST',`boards/${board}/lists`,{name:list})).body.id;
 const card=(await call(request,'POST',`lists/${ids[lists[0]]}/cards`,{name:'One'})).body.id as string;
 // The second person writes to it as a Member of the board (a Company Member not on a board only reads it, #1370).
 expect((await call(request,'POST',`boards/${board}/members`,{person:manager,role:'member'})).status).toBe(201);
 return {board,lists:ids,card};
}

const inside=(page:Page)=>page.frameLocator('iframe');
async function drag(page:Page,from:{x:number,y:number},to:{x:number,y:number}) {
 await page.mouse.move(from.x,from.y);
 await page.mouse.down();
 for(let step=1;step<=12;step++) await page.mouse.move(from.x+(to.x-from.x)*step/12,from.y+(to.y-from.y)*step/12);
 await page.mouse.up();
}
const middle=async(locator:ReturnType<FrameLocator['locator']>)=>{ const box=(await locator.boundingBox())!; return {x:box.x+box.width/2,y:box.y+box.height/2,box}; };
const listNames=(board:FrameLocator)=>board.locator('.list .list-name').allTextContents();
const listOf=(board:FrameLocator,name:string)=>board.locator('.list',{has:board.locator(`.list-name:text-is("${name}")`)});
const cardNames=(board:FrameLocator,list:string)=>listOf(board,list).locator('.card').allTextContents();
/** Every list's name and its Plan cards' names, in order, as the page shows them. */
const shown=(board:FrameLocator)=>board.locator('.list').evaluateAll(lists=>lists.map(list=>[list.querySelector('.list-name')?.textContent,[...list.querySelectorAll('.card')].map(card=>card.textContent)]));
/** The same, as the store holds the board. */
const held=async(request:APIRequestContext,board:string)=>(await call(request,'GET',`boards/${board}`)).body.lists.map((list:{name:string,cards:{name:string}[]})=>[list.name,list.cards.map(card=>card.name)]);
/** A mark on the Add-on's page, gone if the page is loaded again. */
const mark=(page:Page)=>inside(page).locator('body').evaluate(()=>{ (window as unknown as {stayed:boolean}).stayed=true; });
const stayed=(page:Page)=>inside(page).locator('body').evaluate(()=>(window as unknown as {stayed?:boolean}).stayed===true);
/** The answer to the next write of the Add-on's API this page makes, by its method and the start of its path. */
const saved=(page:Page,method:string,path:string)=>page.waitForResponse(answer=>answer.request().method()===method&&new URL(answer.url()).pathname.startsWith(`${addon}/api/${path}`)&&answer.ok());

test('through the gate, a Plan card is renamed, an activity entry with its name before and after, and a rename that cannot be made is refused',async({browser})=>{
 const {context,page}=await signedIn(browser,'reviewer@example.com');
 const viewer=await signedIn(browser,'viewer@example.com');
 try {
  const {board,lists,card}=await boardWith(page.request,'Renames',['Ideas','Doing']);
  expect((await call(page.request,'PATCH',`cards/${card}`,{name:'  Brief\nfor May  '})).body).toMatchObject({id:card,name:'Brief for May',list:lists.Ideas});
  // The same name again writes nothing.
  expect((await call(page.request,'PATCH',`cards/${card}`,{name:'Brief for May'})).status).toBe(200);
  for(const [body,reason] of [[{name:'  '},'nameMissing'],[{name:'x'.repeat(16385)},'nameTooLong'],[{name:'B',position:5},'oneChange'],[{name:'B',list:lists.Doing},'oneChange'],[{name:5},'nameMissing']] as const) {
   expect(await call(page.request,'PATCH',`cards/${card}`,body),JSON.stringify(body).slice(0,40)).toEqual({status:400,body:{error:reason}});
  }
  expect(await call(viewer.page.request,'PATCH',`cards/${card}`,{name:'Mine'})).toEqual({status:403,body:{error:'readOnly'}});
  // A Plan card of an archived list is out of the board: it is not renamed.
  await call(page.request,'PATCH',`lists/${lists.Ideas}`,{archived:true});
  expect((await call(page.request,'PATCH',`cards/${card}`,{name:'Hidden'})).status).toBe(404);
  const entries=(await call(page.request,'GET',`boards/${board}/activity`)).body as Entry[];
  expect(entries.slice(0,2).map(entry=>[entry.kind,entry.card,entry.list,entry.before,entry.after,entry.person.id])).toEqual([
   ['list.archived',null,lists.Ideas,{archived:false},{archived:true},reviewer],
   ['card.renamed',card,lists.Ideas,{name:'One'},{name:'Brief for May'},reviewer],
  ]);
  expect(entries.filter(entry=>entry.kind==='card.renamed')).toHaveLength(1);
 } finally { await Promise.all([context.close(),viewer.context.close()]); }
});

for(const [language,t] of [['en',en],['ar',ar]] as const) {
 test(`two people on one board: what one adds, moves, renames or archives appears for the other within a second, without a reload, in ${language==='en'?'English':'Arabic'}`,async({browser})=>{
  speaking(language);
  const one=await signedIn(browser,'reviewer@example.com');
  const other=await signedIn(browser,'manager@example.com');
  try {
   const {board}=await boardWith(one.page.request,`Together ${language}`,['Ideas','Doing','Done']);
   for(const {page} of [one,other]) {
    await page.goto(`${frame}/b/${board}`);
    await expect(inside(page).locator('html')).toHaveAttribute('dir',language==='ar'?'rtl':'ltr');
    await expect(inside(page).locator('#live')).toHaveText(t.live);
    await expect.poll(()=>listNames(inside(page))).toEqual(['Ideas','Doing','Done']);
    await mark(page);
   }
   const mine=inside(one.page), theirs=inside(other.page);
   // A Plan card added at the end of Ideas.
   await listOf(mine,'Ideas').getByRole('button',{name:`+ ${t.addCard}`}).click();
   let answer=saved(one.page,'POST','lists/');
   await listOf(mine,'Ideas').getByRole('textbox',{name:t.cardName}).fill('Brief');
   await listOf(mine,'Ideas').getByRole('textbox',{name:t.cardName}).press('Enter');
   const brief=(await (await answer).json()).id as string;
   await expect.poll(()=>cardNames(theirs,'Ideas'),{timeout:second}).toEqual(['One','Brief']);
   await listOf(mine,'Ideas').getByRole('textbox',{name:t.cardName}).press('Escape');
   // Dragged into Doing.
   answer=saved(one.page,'PATCH','cards/');
   await drag(one.page,await middle(listOf(mine,'Ideas').locator('.card',{hasText:'Brief'})),await middle(listOf(mine,'Doing').locator('.cards')));
   await answer;
   await expect.poll(()=>cardNames(theirs,'Doing'),{timeout:second}).toEqual(['Brief']);
   expect(await cardNames(theirs,'Ideas')).toEqual(['One']);
   // Renamed (the open card's title editor is #1372's; the rename goes through the same API it will use).
   expect((await call(one.page.request,'PATCH',`cards/${brief}`,{name:'Brief for May'})).status).toBe(200);
   await expect.poll(()=>cardNames(theirs,'Doing'),{timeout:second}).toEqual(['Brief for May']);
   // A list renamed in place.
   await mine.getByRole('button',{name:fill(t.renameList,'Doing')}).click();
   answer=saved(one.page,'PATCH','lists/');
   await mine.getByRole('textbox',{name:t.listName}).fill('In review');
   await mine.getByRole('textbox',{name:t.listName}).press('Enter');
   await answer;
   await expect.poll(()=>listNames(theirs),{timeout:second}).toEqual(['Ideas','In review','Done']);
   // A list added, archived, and restored from Archived items.
   await mine.getByRole('button',{name:`+ ${t.addAnotherList}`}).click();
   answer=saved(one.page,'POST',`boards/${board}/lists`);
   await mine.getByRole('textbox',{name:t.listName}).fill('Later');
   await mine.getByRole('textbox',{name:t.listName}).press('Enter');
   await answer;
   await expect.poll(()=>listNames(theirs),{timeout:second}).toEqual(['Ideas','In review','Done','Later']);
   await mine.getByRole('textbox',{name:t.listName}).press('Escape');
   await mine.getByRole('button',{name:fill(t.listActions,'Later')}).click();
   answer=saved(one.page,'PATCH','lists/');
   await mine.getByRole('menuitem',{name:t.archiveList}).click();
   await answer;
   await expect.poll(()=>listNames(theirs),{timeout:second}).toEqual(['Ideas','In review','Done']);
   await theirs.getByRole('button',{name:t.archivedItems}).click();
   await expect(theirs.getByRole('complementary').getByText('Later')).toBeVisible();
   await theirs.getByRole('button',{name:t.close,exact:true}).click();
   await mine.getByRole('button',{name:t.archivedItems}).click();
   answer=saved(one.page,'PATCH','lists/');
   await mine.getByRole('button',{name:fill(t.restoreList,'Later')}).click();
   await answer;
   await expect.poll(()=>listNames(theirs),{timeout:second}).toEqual(['Ideas','In review','Done','Later']);
   await mine.getByRole('button',{name:t.close,exact:true}).click();
   // And the other way: a Plan card the second person adds reaches the first.
   await listOf(theirs,'Done').getByRole('button',{name:`+ ${t.addCard}`}).click();
   answer=saved(other.page,'POST','lists/');
   await listOf(theirs,'Done').getByRole('textbox',{name:t.cardName}).fill('Published');
   await listOf(theirs,'Done').getByRole('textbox',{name:t.cardName}).press('Enter');
   await answer;
   await expect.poll(()=>cardNames(mine,'Done'),{timeout:second}).toEqual(['Published']);
   // Both show the board as the store holds it, and neither page was loaded again.
   const store=await held(one.page.request,board);
   expect(store).toEqual([['Ideas',['One']],['In review',['Brief for May']],['Done',['Published']],['Later',[]]]);
   for(const {page} of [one,other]) {
    expect(await shown(inside(page))).toEqual(store);
    expect(await stayed(page)).toBe(true);
   }
   await other.page.screenshot({path:test.info().outputPath(`plan-board-live-${language}.png`)});
  } finally { await Promise.all([one.context.close(),other.context.close()]); }
 });
}

test('every change reaches the board\'s socket only once it is written and in the activity, and a refused write sends nothing',async({browser})=>{
 const one=await signedIn(browser,'reviewer@example.com');
 const other=await signedIn(browser,'manager@example.com');
 try {
  const {board,lists,card}=await boardWith(one.page.request,'Recorded first',['Ideas','Doing']);
  // What the second person's board is sent, each checked against the database the moment it arrives.
  const arrived:Array<{id:number,kind:string,inActivity:boolean,written:boolean}>=[];
  other.page.on('websocket',socket=>{
   if(!socket.url().includes(`${addon}/live?board=${board}`)) return;
   socket.on('framereceived',({payload})=>{
    const message=JSON.parse(String(payload));
    if(message.kind!=='change') return;
    const {entry}=message;
    const [row]=laneRows(`select kind,after from plan_board.activity where id=${Number(entry.id)} and board_id='${board}'`) as Array<{kind:string,after:Record<string,unknown>}>;
    const [state]=entry.card
     ? laneRows(`select name,list_id as list,position from plan_board.cards where id='${entry.card}'`) as Array<Record<string,unknown>>
     : laneRows(`select name,position,archived_at is not null as archived from plan_board.lists where id='${entry.list}'`) as Array<Record<string,unknown>>;
    const after=entry.after as Record<string,unknown>;
    arrived.push({id:entry.id,kind:entry.kind,inActivity:row?.kind===entry.kind&&JSON.stringify(row.after)===JSON.stringify(after),
     written:Boolean(state)&&Object.keys(after).every(field=>(field==='archived'?state.archived:state[field])===after[field])});
   });
  });
  await other.page.goto(`${frame}/b/${board}`);
  await expect(inside(other.page).locator('#live')).toHaveText(en.live);
  await call(one.page.request,'POST',`lists/${lists.Ideas}/cards`,{name:'Two'});
  await call(one.page.request,'PATCH',`cards/${card}`,{list:lists.Doing,position:2**47});
  await call(one.page.request,'PATCH',`cards/${card}`,{name:'One, renamed'});
  await call(one.page.request,'PATCH',`lists/${lists.Doing}`,{name:'Doing now'});
  await call(one.page.request,'PATCH',`lists/${lists.Ideas}`,{archived:true});
  // Refused, and so neither written nor sent: the next change sent is the one made after it.
  expect((await call(one.page.request,'PATCH',`cards/${card}`,{name:'x'.repeat(16385)})).status).toBe(400);
  // Doing is renamed again only once its first rename has been checked against the database.
  await expect.poll(()=>arrived.length,{timeout:5000}).toBe(5);
  await call(one.page.request,'PATCH',`lists/${lists.Doing}`,{name:'Doing, after'});
  await expect.poll(()=>arrived.length,{timeout:5000}).toBe(6);
  expect(arrived.map(({kind})=>kind)).toEqual(['card.created','card.moved','card.renamed','list.renamed','list.archived','list.renamed']);
  expect(arrived.every(({inActivity,written})=>inActivity&&written)).toBe(true);
  // In the order they were made.
  expect(arrived.map(({id})=>id)).toEqual([...arrived.map(({id})=>id)].sort((a,b)=>a-b));
  await expect.poll(()=>shown(inside(other.page))).toEqual([['Doing, after',['One, renamed']]]);
  expect(arrived).toHaveLength(6);
 } finally { await Promise.all([one.context.close(),other.context.close()]); }
});

for(const [language,t] of [['en',en],['ar',ar]] as const) {
 test(`a person whose connection dropped sees, once it is back, every change made meanwhile, in ${language==='en'?'English':'Arabic'}`,async({browser})=>{
  speaking(language);
  const one=await signedIn(browser,'reviewer@example.com');
  const other=await signedIn(browser,'manager@example.com');
  try {
   const {board,lists,card}=await boardWith(one.page.request,`Dropped ${language}`,['Ideas','Doing']);
   // The second person's connection to the board's socket, held here so it can be dropped and kept down.
   let down=false;
   const open:Array<{close:()=>Promise<void>}>=[];
   await other.context.routeWebSocket(/\/plan\/addon\/live\?board=/,socket=>{
    if(down) { void socket.close().catch(()=>{}); return; }
    const server=socket.connectToServer();
    open.push({close:async()=>{ await server.close().catch(()=>{}); await socket.close().catch(()=>{}); }});
   });
   await other.page.goto(`${frame}/b/${board}`);
   const theirs=inside(other.page);
   await expect(theirs.locator('#live')).toHaveText(t.live);
   await expect.poll(()=>shown(theirs)).toEqual([['Ideas',['One']],['Doing',[]]]);
   await mark(other.page);
   // Dropped, and kept down while the first person changes the board.
   down=true;
   await Promise.all(open.splice(0).map(socket=>socket.close()));
   await expect(theirs.locator('#live')).toHaveText(t.liveReconnecting);
   await call(one.page.request,'POST',`lists/${lists.Ideas}/cards`,{name:'Two'});
   await call(one.page.request,'PATCH',`cards/${card}`,{list:lists.Doing,position:2**47});
   await call(one.page.request,'PATCH',`cards/${card}`,{name:'One, renamed'});
   await call(one.page.request,'PATCH',`lists/${lists.Doing}`,{name:'Doing now'});
   const later=(await call(one.page.request,'POST',`boards/${board}/lists`,{name:'Later'})).body.id;
   await call(one.page.request,'PATCH',`lists/${later}`,{archived:true});
   // Nothing of it reached the board while it was down.
   expect(await shown(theirs)).toEqual([['Ideas',['One']],['Doing',[]]]);
   await expect(theirs.locator('#live')).toHaveText(t.liveReconnecting);
   await other.page.screenshot({path:test.info().outputPath(`plan-board-reconnecting-${language}.png`)});
   // Back: every change made meanwhile is on the board, without a reload, and later ones come as they happen.
   down=false;
   await expect(theirs.locator('#live')).toHaveText(t.live,{timeout:20000});
   await expect.poll(()=>shown(theirs),{timeout:second}).toEqual([['Ideas',['Two']],['Doing now',['One, renamed']]]);
   await theirs.getByRole('button',{name:t.archivedItems}).click();
   await expect(theirs.getByRole('complementary').getByText('Later')).toBeVisible();
   await call(one.page.request,'POST',`lists/${lists.Ideas}/cards`,{name:'Three'});
   await expect.poll(()=>cardNames(theirs,'Ideas'),{timeout:second}).toEqual(['Two','Three']);
   expect(await stayed(other.page)).toBe(true);
  } finally { await Promise.all([one.context.close(),other.context.close()]); }
 });
}

test('a person typing a list\'s new name or a Plan card keeps what they type while others\' changes arrive, and sees them all once done',async({browser})=>{
 const one=await signedIn(browser,'reviewer@example.com');
 const other=await signedIn(browser,'manager@example.com');
 try {
  const {board,lists,card}=await boardWith(one.page.request,'Typing',['Ideas','Doing']);
  // The changes that reached the second person's page.
  let changes=0;
  other.page.on('websocket',socket=>socket.on('framereceived',({payload})=>{ if(String(payload).includes('"kind":"change"')) changes++; }));
  await other.page.goto(`${frame}/b/${board}`);
  const theirs=inside(other.page);
  await expect(theirs.locator('#live')).toHaveText(en.live);
  await expect.poll(()=>shown(theirs)).toEqual([['Ideas',['One']],['Doing',[]]]);
  // Typing a Plan card: others' changes are put on the board around the composer, which keeps its words and its caret.
  await listOf(theirs,'Doing').getByRole('button',{name:`+ ${en.addCard}`}).click();
  const composer=listOf(theirs,'Doing').getByRole('textbox',{name:en.cardName});
  await composer.pressSequentially('Half a tit');
  await call(one.page.request,'POST',`lists/${lists.Ideas}/cards`,{name:'Two'});
  await expect.poll(()=>cardNames(theirs,'Ideas'),{timeout:second}).toEqual(['One','Two']);
  await expect(composer).toBeFocused();
  await composer.pressSequentially('le');
  await expect(composer).toHaveValue('Half a title');
  await composer.press('Escape');
  // Renaming a list: what arrives meanwhile waits until the name is saved, then the board holds both.
  await theirs.getByRole('button',{name:fill(en.renameList,'Ideas')}).click();
  const name=theirs.getByRole('textbox',{name:en.listName});
  await name.fill('Ideas for');
  await call(one.page.request,'PATCH',`cards/${card}`,{list:lists.Doing,position:2**47});
  await call(one.page.request,'PATCH',`lists/${lists.Doing}`,{name:'Doing now'});
  // Both have reached the page, and wait there: the name being typed stays as it is.
  await expect.poll(()=>changes).toBe(3);
  expect(await listNames(theirs)).toEqual(['Doing']);
  await expect(name).toBeFocused();
  await name.pressSequentially(' May');
  await expect(name).toHaveValue('Ideas for May');
  await name.press('Enter');
  await expect.poll(()=>shown(theirs)).toEqual([['Ideas for May',['Two']],['Doing now',['One']]]);
  await expect.poll(()=>held(one.page.request,board)).toEqual([['Ideas for May',['Two']],['Doing now',['One']]]);
 } finally { await Promise.all([one.context.close(),other.context.close()]); }
});

test('an edit saved before others\' earlier changes reach the page stays on it, and a board read that fails keeps the board shown and is tried again',async({browser})=>{
 const one=await signedIn(browser,'reviewer@example.com');
 const other=await signedIn(browser,'manager@example.com');
 try {
  const {board,lists}=await boardWith(one.page.request,'Late frames',['Ideas','Doing']);
  // The second person's socket: what the Add-on sends it can be held back, and the socket dropped.
  let holding=false;
  const heldBack:Array<()=>void>=[];
  const open:Array<()=>Promise<void>>=[];
  await other.context.routeWebSocket(/\/plan\/addon\/live\?board=/,socket=>{
   const server=socket.connectToServer();
   server.onMessage(message=>{ if(holding) heldBack.push(()=>socket.send(message)); else socket.send(message); });
   open.push(async()=>{ await server.close().catch(()=>{}); await socket.close().catch(()=>{}); });
  });
  // The board's reads, failed while `failing` says so.
  let failing=0, failed=0;
  await other.context.route(url=>url.pathname===`${addon}/api/boards/${board}`,route=>{
   if(failing>0&&route.request().method()==='GET') { failing--; failed++; return route.fulfill({status:500,contentType:'application/json',body:'{}'}); }
   return route.continue();
  });
  await other.page.goto(`${frame}/b/${board}`);
  const theirs=inside(other.page);
  await expect(theirs.locator('#live')).toHaveText(en.live);
  await expect.poll(()=>shown(theirs)).toEqual([['Ideas',['One']],['Doing',[]]]);
  await mark(other.page);
  // Someone else renames Ideas, then this page renames it too and its save is answered, before either change reaches
  // it: the page keeps the name it saved, the one the store holds.
  holding=true;
  await call(one.page.request,'PATCH',`lists/${lists.Ideas}`,{name:'Theirs'});
  await theirs.getByRole('button',{name:fill(en.renameList,'Ideas')}).click();
  const answer=saved(other.page,'PATCH','lists/');
  await theirs.getByRole('textbox',{name:en.listName}).fill('Mine');
  await theirs.getByRole('textbox',{name:en.listName}).press('Enter');
  await answer;
  await expect.poll(()=>heldBack.length).toBe(2);
  holding=false;
  for(const send of heldBack.splice(0)) send();
  await expect.poll(()=>held(one.page.request,board)).toEqual([['Mine',['One']],['Doing',[]]]);
  await expect.poll(()=>listNames(theirs)).toEqual(['Mine','Doing']);
  // Dropped, and its board read failing twice once it is back: the board stays shown, and is read again until it is.
  failing=2;
  await Promise.all(open.splice(0).map(close=>close()));
  await call(one.page.request,'POST',`lists/${lists.Doing}/cards`,{name:'Meanwhile'});
  await expect.poll(()=>failed).toBeGreaterThanOrEqual(1);
  expect(await listNames(theirs)).toEqual(['Mine','Doing']);
  await expect.poll(()=>shown(theirs),{timeout:10000}).toEqual([['Mine',['One']],['Doing',['Meanwhile']]]);
  expect(failed).toBe(2);
  await expect(theirs.locator('#live')).toHaveText(en.live);
  // Later changes come as they happen.
  await call(one.page.request,'POST',`lists/${lists.Ideas}/cards`,{name:'After'});
  await expect.poll(()=>cardNames(theirs,'Mine'),{timeout:second}).toEqual(['One','After']);
  expect(await stayed(other.page)).toBe(true);
 } finally { await Promise.all([one.context.close(),other.context.close()]); }
});

test('the open card\'s changes by one person, its members, labels, dates and a mark of done, appear on another\'s open card within a second, without a reload (#1372)',async({browser})=>{
 const one=await signedIn(browser,'reviewer@example.com');
 const other=await signedIn(browser,'manager@example.com');
 try {
  const {board,card}=await boardWith(one.page.request,'Open together',['Ideas']);
  const people=(await call(one.page.request,'GET',`boards/${board}`)).body.people as {id:string,name:string}[];
  const managerName=people.find(person=>person.id===manager)!.name;
  await other.page.goto(`${frame}/c/${card}`);
  const theirs=inside(other.page);
  await expect(theirs.locator('#live')).toHaveText(en.live);
  const open=theirs.getByRole('dialog',{name:'One'});
  await expect(open.getByText(en.noDates)).toBeVisible();
  await mark(other.page);
  // Each change is put on the page as it came, not by reading the board again.
  let reads=0;
  other.page.on('request',asked=>{ if(asked.method()==='GET'&&new URL(asked.url()).pathname===`${addon}/api/boards/${board}`) reads++; });
  // A member, then a label made on the board and put on the card.
  expect((await call(one.page.request,'POST',`cards/${card}/members`,{person:manager})).status).toBe(200);
  await expect(open.getByRole('button',{name:fill(en.removeCardMember,managerName)})).toBeVisible({timeout:second});
  const label=(await call(one.page.request,'POST',`boards/${board}/labels`,{name:'Video',colour:'sky_bold'})).body.id as string;
  expect((await call(one.page.request,'POST',`cards/${card}/labels`,{label})).status).toBe(200);
  await expect(open.locator('.chips .chip.label')).toHaveText(['Video'],{timeout:second});
  // The label renamed on the board, then its colour and name read on the card.
  expect((await call(one.page.request,'PATCH',`labels/${label}`,{name:'Reels',colour:'pink_subtle'})).status).toBe(200);
  await expect(open.locator('.chips .chip.label')).toHaveText(['Reels'],{timeout:second});
  // Its dates, then the due date marked done.
  const due='2027-01-15T09:00:00.000Z';
  expect((await call(one.page.request,'PATCH',`cards/${card}`,{dates:{start:null,due,repeat:null,reminder:60,zone:'UTC'}})).status).toBe(200);
  await expect(open.getByRole('checkbox',{name:en.markDueComplete})).not.toBeChecked({timeout:second});
  await expect(open.getByText(en.noDates)).toBeHidden();
  expect((await call(one.page.request,'PATCH',`cards/${card}`,{complete:true,due})).status).toBe(200);
  await expect(open.getByRole('checkbox',{name:en.markDueComplete})).toBeChecked({timeout:second});
  // The member taken off, and the label deleted from the board, off the card too.
  expect((await call(one.page.request,'DELETE',`cards/${card}/members/${manager}`)).status).toBe(200);
  await expect(open.getByRole('button',{name:fill(en.removeCardMember,managerName)})).toBeHidden({timeout:second});
  expect((await call(one.page.request,'DELETE',`labels/${label}`)).status).toBe(200);
  await expect(open.locator('.chips .chip.label')).toHaveCount(0,{timeout:second});
  // All of it came on the socket: the page was never read again from scratch.
  expect(await stayed(other.page)).toBe(true);
  expect(reads).toBe(0);
 } finally { await Promise.all([one.context.close(),other.context.close()]); }
});

test('a Plan card\'s description saved by one person reaches another\'s open card and its card front within a second, and what the other is writing stays as they wrote it (#1373)',async({browser})=>{
 const one=await signedIn(browser,'reviewer@example.com');
 const other=await signedIn(browser,'manager@example.com');
 try {
  const {board,card}=await boardWith(one.page.request,'Described together',['Ideas']);
  await other.page.goto(`${frame}/c/${card}`);
  const theirs=inside(other.page);
  await expect(theirs.locator('#live')).toHaveText(en.live);
  const open=theirs.getByRole('dialog',{name:'One'});
  await expect(open.getByRole('button',{name:en.addDescription})).toBeVisible();
  await mark(other.page);
  let reads=0;
  other.page.on('request',asked=>{ if(asked.method()==='GET'&&new URL(asked.url()).pathname===`${addon}/api/boards/${board}`) reads++; });
  // Saved by the first person: read on the second's open card, and its card front gets the badge.
  expect((await call(one.page.request,'PATCH',`cards/${card}`,{description:'## Goal\nMore **sign-ups**'})).status).toBe(200);
  await expect(open.locator('.markdown').getByRole('heading',{name:'Goal'})).toBeVisible({timeout:second});
  await expect(open.locator('.markdown strong')).toHaveText('sign-ups');
  await expect(theirs.locator(`#canvas [data-card="${card}"] .badge-description`)).toHaveCount(1);
  // The second person writes; the first saves again meanwhile; what the second is writing stays, caret and all.
  await open.getByRole('button',{name:en.edit,exact:true}).click();
  const text=open.getByRole('textbox',{name:en.description});
  await other.page.keyboard.press('Control+End');
  await other.page.keyboard.type('\nMine');
  expect((await call(one.page.request,'PATCH',`cards/${card}`,{description:'## Goal\nTheirs'})).status).toBe(200);
  await expect.poll(()=>theirs.locator('body').evaluate(()=>document.querySelectorAll('[data-card] .badge-description').length),{timeout:second}).toBe(1);
  await other.page.keyboard.type(' too');
  await expect(text).toHaveValue('## Goal\nMore **sign-ups**\nMine too');
  await expect(text).toBeFocused();
  // Taken off: no description, and no badge.
  await open.getByRole('button',{name:en.cancel}).click();
  await expect(open.locator('.markdown').getByText('Theirs')).toBeVisible({timeout:second});
  expect((await call(one.page.request,'PATCH',`cards/${card}`,{description:''})).status).toBe(200);
  await expect(open.getByRole('button',{name:en.addDescription})).toBeVisible({timeout:second});
  await expect(theirs.locator(`#canvas [data-card="${card}"] .badge-description`)).toHaveCount(0);
  expect(await stayed(other.page)).toBe(true);
  expect(reads).toBe(0);
 } finally { await Promise.all([one.context.close(),other.context.close()]); }
});
