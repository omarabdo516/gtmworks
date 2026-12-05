import { test, expect, freshSeed, laneRows } from './fresh-seed';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dbContainerOf } from './lane.mjs';
import { signIn } from './sign-in';

// #1376 (spec #1365 stories 50 to 52): a Plan card's comments, its history and watching. A Member comments on a card in
// Markdown, mentions the board's members, reacts with emoji, edits and deletes their own comment, links to it and
// replies to it; the card's history interleaves its comments with its other activity when Show details is on; a person
// watches a card, a list and a board, and an eye marks what they watch. First at the Add-on's HTTP interface through
// gtmworks's gate, for every role, then as people see it in the browser, in English and in Arabic.
const people={
 omar:'20000000-0000-0000-0000-000000000001', manager:'20000000-0000-0000-0000-000000000002', reviewer:'20000000-0000-0000-0000-000000000003',
 viewer:'20000000-0000-0000-0000-000000000004', multi:'20000000-0000-0000-0000-000000000005',
};
const frame='/c/rs-learning/plan', addon='/c/rs-learning/plan/addon';
const en=JSON.parse(readFileSync('addons/plan-board/messages/en.json','utf8')) as Record<string,string>;
const ar=JSON.parse(readFileSync('addons/plan-board/messages/ar.json','utf8')) as Record<string,string>;
const query=(sql:string)=>execFileSync('docker',['exec','-i',dbContainerOf(),'psql','-U','supabase_admin','-d','postgres','-v','ON_ERROR_STOP=1','-qc',sql],{encoding:'utf8'});
const fill=(said:string,...values:string[])=>said.replace(/\{(\d+)\}/g,(_,index)=>values[Number(index)]??'');

test.describe.configure({mode:'serial'});
test.beforeAll(async({},testInfo)=>{ freshSeed(testInfo); });

async function signedIn(browser:Browser,email:string,path=frame) {
 const context=await browser.newContext({viewport:{width:1280,height:900}});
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
const kinds=(board:string)=>laneRows(`select kind from plan_board.activity where board_id='${board}' order by id`).map(row=>row.kind as string);
const inside=(page:Page)=>page.frameLocator('iframe');

test('through the gate, comments are written, mentioned, reacted to, edited and deleted by whom the board lets, and watching is each person\'s own',async({browser})=>{
 const admin=await signedIn(browser,'reviewer@example.com');
 const member=await signedIn(browser,'manager@example.com');
 const observer=await signedIn(browser,'multi@example.com');
 const viewer=await signedIn(browser,'viewer@example.com');
 try {
  // A board made by a Contributor, its Admin, with a Member, an Observer and the Company's Viewer.
  const board=(await call(admin.request,'POST','boards',{name:'Comments'})).body.id as string;
  for(const [person,role] of [[people.manager,'member'],[people.multi,'observer'],[people.viewer,'observer']]) {
   expect((await call(admin.request,'POST',`boards/${board}/members`,{person,role})).status).toBe(201);
  }
  const list=(await call(admin.request,'POST',`boards/${board}/lists`,{name:'Ideas'})).body.id as string;
  const card=(await call(admin.request,'POST',`lists/${list}/cards`,{name:'Brief'})).body.id as string;
  expect((await call(admin.request,'POST',`cards/${card}/members`,{person:people.manager})).status).toBe(200);
  const before=kinds(board).length;

  // A comment in Markdown that mentions a member of the board: kept as written, the mention by the person's id.
  const text=`**Draft** is ready, <@${people.manager}> please look.\n- one\n- two`;
  const made=await call(admin.request,'POST',`cards/${card}/comments`,{body:`  ${text}  `});
  expect(made.status).toBe(201);
  expect(made.body).toMatchObject({card,body:text,editedAt:null,person:{id:people.reviewer,name:'مراجع'},mentions:[{id:people.manager,name:'مدير'}],reactions:[]});
  const first=made.body.id as string;
  // The Member comments too.
  const second=(await call(member.request,'POST',`cards/${card}/comments`,{body:'Looking now'})).body.id as string;

  // Refused, leaving nothing written: an empty comment, one too long, a mention of someone not on the board (the
  // Company's Administrator, who is on no board here), an Observer's and a Viewer's comment, a comment on no card.
  const refusals:Array<[ReturnType<typeof call>,number,string|null]>=[
   [call(admin.request,'POST',`cards/${card}/comments`,{body:'   '}),400,'commentMissing'],
   [call(admin.request,'POST',`cards/${card}/comments`,{body:'x'.repeat(16385)}),400,'commentTooLong'],
   [call(admin.request,'POST',`cards/${card}/comments`,{body:`Hi <@${people.omar}>`}),400,'mentionInvalid'],
   [call(observer.request,'POST',`cards/${card}/comments`,{body:'May I?'}),403,'commentRefused'],
   [call(viewer.request,'POST',`cards/${card}/comments`,{body:'May I?'}),403,'readOnly'],
   [call(admin.request,'POST',`cards/${list}/comments`,{body:'Nowhere'}),404,'notFound'],
   // Another's comment is neither edited nor deleted, by a Member or an Admin of the board.
   [call(member.request,'PATCH',`comments/${first}`,{body:'Mine now'}),403,'notYourComment'],
   [call(member.request,'DELETE',`comments/${first}`),403,'notYourComment'],
   [call(admin.request,'DELETE',`comments/${second}`),403,'notYourComment'],
   // A reaction not of the set, and an Observer's.
   [call(member.request,'PUT',`comments/${first}/reactions`,{emoji:'🦄',on:true}),400,'emojiInvalid'],
   [call(observer.request,'PUT',`comments/${first}/reactions`,{emoji:'👍',on:true}),403,'commentRefused'],
  ];
  for(const [asked,status,reason] of refusals) {
   const answer=await asked;
   expect([answer.status,answer.body?.error??null]).toEqual([status,reason]);
  }
  expect(kinds(board).length).toBe(before+2);

  // Its author edits it: marked edited; the same text again writes nothing.
  const edited=await call(admin.request,'PATCH',`comments/${first}`,{body:`**Draft v2** is ready, <@${people.manager}>.`});
  expect(edited.status).toBe(200);
  expect(edited.body.editedAt).not.toBeNull();
  expect((await call(admin.request,'PATCH',`comments/${first}`,{body:`**Draft v2** is ready, <@${people.manager}>.`})).status).toBe(200);

  // Reactions: each emoji once per person, put on and taken off; taking off what is not on writes nothing.
  await call(member.request,'PUT',`comments/${first}/reactions`,{emoji:'👍',on:true});
  await call(member.request,'PUT',`comments/${first}/reactions`,{emoji:'👍',on:true});
  await call(admin.request,'PUT',`comments/${first}/reactions`,{emoji:'👍',on:true});
  await call(admin.request,'PUT',`comments/${first}/reactions`,{emoji:'🎉',on:true});
  await call(admin.request,'PUT',`comments/${first}/reactions`,{emoji:'🎉',on:false});
  const reacted=await call(member.request,'PUT',`comments/${first}/reactions`,{emoji:'❤️',on:false});
  expect(reacted.body.reactions).toEqual([{emoji:'👍',people:[{id:people.manager,name:'مدير'},{id:people.reviewer,name:'مراجع'}]}]);

  // Watching: anyone signed in who reads the board, an Observer and the Company's Viewer among them, for themselves.
  expect((await call(observer.request,'PUT',`cards/${card}/watching`,{watching:true})).body).toEqual({id:card,watching:true});
  expect((await call(viewer.request,'PUT',`boards/${board}/watching`,{watching:true})).body).toEqual({id:board,watching:true});
  expect((await call(viewer.request,'PUT',`cards/${card}/watching`,{watching:true})).status).toBe(200);
  expect((await call(viewer.request,'PUT',`cards/${card}/watching`,{watching:false})).status).toBe(200);
  expect((await call(viewer.request,'PUT',`cards/${card}/watching`,{watching:'yes'})).status).toBe(400);
  const seenBy=async(request:APIRequestContext)=>{ const read=(await call(request,'GET',`boards/${board}`)).body; return [read.watching,read.lists[0].cards[0].watching,read.you.mayComment]; };
  expect(await seenBy(observer.request)).toEqual([false,true,false]);
  expect(await seenBy(viewer.request)).toEqual([true,false,false]);
  expect(await seenBy(admin.request)).toEqual([false,false,true]);
  expect(await seenBy(member.request)).toEqual([false,false,true]);
  expect((await call(admin.request,'GET',`boards/${board}`)).body.members).toEqual([people.reviewer,people.manager,people.multi,people.viewer]);

  // The card's history, read by whoever reads the board: its comments newest first with their reactions, and its other
  // activity, without its comments' and its watchers' entries.
  const history=(await call(observer.request,'GET',`cards/${card}/history`)).body;
  expect(history.comments.map((one:{id:string})=>one.id)).toEqual([second,first]);
  expect(history.comments[1]).toMatchObject({body:`**Draft v2** is ready, <@${people.manager}>.`,reactions:[{emoji:'👍'}]});
  expect(history.activity.map((entry:{kind:string})=>entry.kind)).toEqual(['card.member_added','card.created']);
  // Every comment, edit, reaction and watch is an entry of the board's activity, naming the comment alone: none of its text.
  const entries=laneRows(`select kind,after,before from plan_board.activity where board_id='${board}' order by id offset ${before}`) as Array<{kind:string,after:Record<string,unknown>|null,before:Record<string,unknown>|null}>;
  expect(entries.map(entry=>entry.kind)).toEqual(['comment.added','comment.added','comment.edited','comment.reacted','comment.reacted','comment.reacted',
   'comment.unreacted','card.watched','board.watched','card.watched','card.unwatched']);
  expect(entries[0].after).toEqual({comment:first});
  expect(JSON.stringify(entries)).not.toContain('Draft');

  // A reminder of the card's due date is recorded for its members and then those who watch it.
  const due=new Date(Date.now()+60_000).toISOString();
  expect((await call(admin.request,'PATCH',`cards/${card}`,{dates:{start:null,due,repeat:null,reminder:5}})).status).toBe(200);
  await expect.poll(()=>laneRows(`select people from plan_board.reminders where card_id='${card}'`),{timeout:15000})
   .toEqual([{people:[people.manager,people.multi]}]);

  // Its author deletes it, with its reactions: nothing of it is left.
  expect((await call(admin.request,'DELETE',`comments/${first}`)).status).toBe(200);
  expect(laneRows(`select (select count(*) from plan_board.comments where id='${first}')::int as comments,(select count(*) from plan_board.comment_reactions where comment_id='${first}')::int as reactions`))
   .toEqual([{comments:0,reactions:0}]);
  expect((await call(admin.request,'GET',`cards/${card}/history`)).body.comments.map((one:{id:string})=>one.id)).toEqual([second]);
  expect((await call(admin.request,'PATCH',`comments/${first}`,{body:'Back?'})).status).toBe(404);

  // A reaction on the comment left stays (the next test reads it from the database).
  expect((await call(admin.request,'PUT',`comments/${second}/reactions`,{emoji:'👀',on:true})).status).toBe(200);
  // A comment follows its card to another board of the Company with its list (#1380).
  const other=(await call(admin.request,'POST','boards',{name:'Elsewhere',visibility:'private'})).body.id as string;
  expect((await call(admin.request,'PATCH',`lists/${list}`,{board:other,position:65536})).status).toBe(200);
  expect(laneRows(`select board_id from plan_board.comments where id='${second}'`)).toEqual([{board_id:other}]);
  expect((await call(member.request,'GET',`cards/${card}/history`)).status).toBe(404);
  expect((await call(admin.request,'GET',`cards/${card}/history`)).body.comments.map((one:{id:string})=>one.id)).toEqual([second]);
  // Its watcher, the Observer, is not on the private board it is now on: a reminder of its next due date is not theirs.
  expect(laneRows(`select person_id from plan_board.card_watchers where card_id='${card}'`)).toEqual([{person_id:people.multi}]);
  const later=new Date(Date.now()+120_000).toISOString();
  expect((await call(admin.request,'PATCH',`cards/${card}`,{dates:{start:null,due:later,repeat:null,reminder:5}})).status).toBe(200);
  await expect.poll(()=>laneRows(`select people from plan_board.reminders where card_id='${card}' and due_at='${later}'`),{timeout:15000})
   .toEqual([{people:[people.manager]}]);
 } finally { for(const one of [admin,member,observer,viewer]) await one.context.close(); }
});

test('the database keeps each Company to its own comments, reactions and watchers (row-level security)',async()=>{
 const rs='10000000-0000-0000-0000-000000000001', aleem='10000000-0000-0000-0000-000000000003';
 /** One statement as the Add-on's own role, in a transaction that names a Company (or none). */
 const asAddon=(company:string|null,sql:string)=>execFileSync('docker',['exec','-i',dbContainerOf(),'psql','-U','supabase_admin','-d','postgres','-v','ON_ERROR_STOP=1','-qtA'],
  {encoding:'utf8',stdio:['pipe','pipe','pipe'],input:`begin; set local role plan_board;${company?` select set_config('plan_board.company','${company}',true);`:''}\n${sql};\nrollback;`}).trim().split('\n').at(-1);
 const seen=`select (select count(*) from plan_board.comments)||'/'||(select count(*) from plan_board.comment_reactions)||'/'||(select count(*) from plan_board.card_watchers)||'/'||(select count(*) from plan_board.board_watchers)`;
 // The first test left this Company a comment with a reaction, a card watched and a board watched.
 expect(asAddon(rs,seen)).toMatch(/^[1-9]\d*\/[1-9]\d*\/[1-9]\d*\/[1-9]\d*$/);
 expect(asAddon(aleem,seen)).toBe('0/0/0/0');
 expect(asAddon(null,seen)).toBe('0/0/0/0');
 const [row]=laneRows('select board_id,card_id,person_id from plan_board.comments limit 1') as Array<{board_id:string,card_id:string,person_id:string}>;
 expect(()=>asAddon(aleem,`insert into plan_board.comments(company_id,board_id,card_id,person_id,body) values ('${rs}','${row.board_id}','${row.card_id}','${row.person_id}','Theirs')`)).toThrow(/row-level security/);
});

for(const language of ['en','ar'] as const) {
 const t=language==='ar'?ar:en;
 test(`a Member comments, mentions, reacts, replies, edits, deletes and links to a comment, sees the card's details, and watches a card, a list and a board, in ${language==='en'?'English':'Arabic'}`,async({browser})=>{
  query(`update public.people set language='${language}' where id in ('${people.reviewer}','${people.manager}')`);
  const author=await signedIn(browser,'reviewer@example.com');
  const reader=await signedIn(browser,'manager@example.com');
  await author.context.grantPermissions(['clipboard-read','clipboard-write']);
  try {
   const board=(await call(author.request,'POST','boards',{name:`Comments ${language}`})).body.id as string;
   expect((await call(author.request,'POST',`boards/${board}/members`,{person:people.manager,role:'member'})).status).toBe(201);
   const ideas=(await call(author.request,'POST',`boards/${board}/lists`,{name:'Ideas'})).body.id as string;
   const card=(await call(author.request,'POST',`lists/${ideas}/cards`,{name:'Launch post'})).body.id as string;
   await call(author.request,'POST',`cards/${card}/members`,{person:people.reviewer});

   // Both open the card at its address.
   for(const one of [author,reader]) await one.page.goto(`${frame}/c/${card}`);
   const mine=inside(author.page), theirs=inside(reader.page);
   await expect(mine.locator('html')).toHaveAttribute('dir',language==='ar'?'rtl':'ltr');
   const open=mine.getByRole('dialog',{name:'Launch post'}), seen=theirs.getByRole('dialog',{name:'Launch post'});
   await expect(open.getByRole('heading',{name:t.activity})).toBeVisible();
   await expect(open.getByText(t.noComments)).toBeVisible();

   // A comment with bold from the formatting bar and a mention picked from the people @ offers, saved with Ctrl+Enter.
   const box=open.getByRole('textbox',{name:t.writeComment});
   await box.click();
   await open.getByRole('button',{name:t.bold}).click();
   await author.page.keyboard.type('Draft');
   await box.press('End');
   await author.page.keyboard.type(' is ready @مد');
   const offered=open.getByRole('listbox',{name:t.mentionSomeone});
   await expect(offered.getByRole('option',{name:'مدير'})).toBeVisible();
   await box.press('Enter');
   await expect(box).toHaveValue('**Draft** is ready @مدير ');
   await author.page.keyboard.type('please look');
   await box.press('Control+Enter');
   await expect(box).toHaveValue('');
   const comment=open.locator('.history-item.comment').first();
   await expect(comment.locator('strong')).toHaveText('Draft');
   await expect(comment.locator('.mention')).toHaveText('@مدير');
   const stored=laneRows(`select id,body from plan_board.comments where card_id='${card}'`) as Array<{id:string,body:string}>;
   expect(stored).toEqual([{id:expect.any(String),body:`**Draft** is ready <@${people.manager}> please look`}]);
   const id=stored[0].id;

   // It reaches the Member's open card as it happens; they react to it from the picker, and the author sees the count.
   const theirComment=seen.locator(`[data-comment="${id}"]`);
   await expect(theirComment.locator('.mention')).toHaveText('@مدير');
   await theirComment.getByRole('button',{name:t.addReaction}).click();
   await theirComment.getByRole('button',{name:'👍'}).click();
   await expect(theirComment.getByRole('button',{name:fill(t.reactionLabel,'👍','1','مدير')})).toHaveAttribute('aria-pressed','true');
   await expect(open.locator(`[data-comment="${id}"]`).getByRole('button',{name:fill(t.reactionLabel,'👍','1','مدير')})).toHaveAttribute('aria-pressed','false');
   // They reply: the box opens mentioning the comment's author.
   await theirComment.getByRole('button',{name:t.reply}).click();
   const theirBox=seen.getByRole('textbox',{name:t.writeComment});
   await expect(theirBox).toBeFocused();
   await expect(theirBox).toHaveValue('@مراجع ');
   await reader.page.keyboard.type('on it');
   await seen.getByRole('button',{name:t.save}).click();
   await expect(open.locator('.history-item.comment').first().locator('.mention')).toHaveText('@مراجع');
   expect(laneRows(`select body from plan_board.comments where card_id='${card}' and person_id='${people.manager}'`)).toEqual([{body:`<@${people.reviewer}> on it`}]);
   // Another's comment offers neither Edit nor Delete.
   await expect(open.locator('.history-item.comment').first().getByRole('button',{name:t.edit,exact:true})).toHaveCount(0);

   // The author edits their own: marked edited, for both.
   const ownComment=open.locator(`[data-comment="${id}"]`);
   await ownComment.getByRole('button',{name:t.edit,exact:true}).click();
   const editing=ownComment.getByRole('textbox',{name:t.editComment});
   await expect(editing).toHaveValue('**Draft** is ready @مدير please look');
   await editing.fill('**Draft v2** is ready @مدير please look');
   await ownComment.getByRole('button',{name:t.save}).click();
   await expect(ownComment.locator('strong')).toHaveText('Draft v2');
   await expect(ownComment.getByText(`(${t.edited})`)).toBeVisible();
   await expect(theirComment.locator('strong')).toHaveText('Draft v2');
   expect(laneRows(`select body from plan_board.comments where id='${id}'`)).toEqual([{body:`**Draft v2** is ready <@${people.manager}> please look`}]);

   // Show details puts the card's other activity between the comments, newest first.
   await open.getByRole('button',{name:t.showDetails}).click();
   await expect(open.getByRole('button',{name:t.hideDetails})).toHaveAttribute('aria-pressed','true');
   const items=open.locator('.history-items > li');
   await expect(items).toHaveCount(4);
   await expect(items.nth(2)).toContainText(t.historyJoined);
   await expect(items.nth(3)).toContainText(fill(t.historyCreated,'Ideas'));
   await open.getByRole('button',{name:t.hideDetails}).click();
   await expect(items).toHaveCount(2);

   // A link to the comment: copied as gtmworks's own address, and opened, the card opens at that comment.
   await ownComment.getByRole('button',{name:t.copyCommentLink}).click();
   const clipboard=()=>author.page.evaluate(()=>navigator.clipboard.readText());
   await expect.poll(clipboard).toBe(`${new URL(author.page.url()).origin}${frame}/c/${card}#comment-${id}`);
   const link=await clipboard();
   const visitor=await reader.context.newPage();
   await visitor.goto(link);
   const linked=inside(visitor).locator(`[data-comment="${id}"]`);
   await expect(linked).toHaveClass(/linked/);
   await expect(linked).toBeInViewport();
   await expect(visitor).toHaveURL(link);
   await visitor.close();

   // The author deletes their own, once they confirm; it goes for both.
   await ownComment.getByRole('button',{name:t.delete,exact:true}).click();
   await expect(ownComment.getByText(t.deleteCommentSaid)).toBeVisible();
   await ownComment.getByRole('button',{name:t.deleteComment}).click();
   await expect(open.locator(`[data-comment="${id}"]`)).toHaveCount(0);
   await expect(seen.locator(`[data-comment="${id}"]`)).toHaveCount(0);
   expect(laneRows(`select count(*)::int as n from plan_board.comments where id='${id}'`)).toEqual([{n:0}]);

   // Watching: the card from its actions, marked on it and on its front; the board from its head; a list from its menu.
   await open.getByRole('button',{name:t.watch,exact:true}).click();
   await expect(open.getByRole('button',{name:`◉ ${t.watchingButton}`})).toHaveAttribute('aria-pressed','true');
   await expect(open.getByText(t.watchingCard)).toBeVisible();
   // Closed once the watching is kept and has come back on the socket, so the card is not drawn again under the press.
   await expect.poll(()=>laneRows(`select count(*)::int as n from plan_board.card_watchers where card_id='${card}'`)).toEqual([{n:1}]);
   await open.getByRole('button',{name:t.closeCard}).click();
   await expect(open).toHaveCount(0);
   await expect(mine.locator(`li.card[data-card="${card}"] .watching-mark`)).toHaveAttribute('aria-label',t.watchingCard);
   await mine.getByRole('button',{name:t.watchBoard}).click();
   await expect(mine.getByRole('button',{name:t.watchingBoard})).toHaveAttribute('aria-pressed','true');
   await mine.getByRole('button',{name:fill(t.listActions,'Ideas')}).click();
   await mine.getByRole('menuitemcheckbox',{name:t.watchList}).click();
   await expect(mine.locator(`[data-list="${ideas}"]`).getByRole('img',{name:t.watching,exact:true})).toBeVisible();
   // The Member watches none of them.
   await expect(theirs.locator(`li.card[data-card="${card}"] .watching-mark`)).toHaveCount(0);
   await expect(theirs.getByRole('button',{name:t.watchBoard})).toHaveAttribute('aria-pressed','false');
   // Kept after a reload.
   await author.page.reload();
   await expect(mine.locator(`li.card[data-card="${card}"] .watching-mark`)).toBeVisible();
   await expect(mine.getByRole('button',{name:t.watchingBoard})).toHaveAttribute('aria-pressed','true');
   await expect(mine.locator(`[data-list="${ideas}"]`).getByRole('img',{name:t.watching,exact:true})).toBeVisible();
   expect(laneRows(`select (select count(*) from plan_board.card_watchers where card_id='${card}')::int as cards,(select count(*) from plan_board.board_watchers where board_id='${board}')::int as boards,(select count(*) from plan_board.list_watchers where list_id='${ideas}')::int as lists`))
    .toEqual([{cards:1,boards:1,lists:1}]);
   await author.page.screenshot({path:test.info().outputPath(`plan-board-comments-${language}.png`)});
  } finally { await author.context.close(); await reader.context.close(); }
 });
}

test('an Observer reads a card\'s comments and watches it, and is offered no box to comment in',async({browser})=>{
 query(`update public.people set language='en' where id='${people.multi}'`);
 const admin=await signedIn(browser,'reviewer@example.com');
 const observer=await signedIn(browser,'multi@example.com');
 try {
  const board=(await call(admin.request,'POST','boards',{name:'Observed'})).body.id as string;
  await call(admin.request,'POST',`boards/${board}/members`,{person:people.multi,role:'observer'});
  const list=(await call(admin.request,'POST',`boards/${board}/lists`,{name:'Ideas'})).body.id as string;
  const card=(await call(admin.request,'POST',`lists/${list}/cards`,{name:'Read me'})).body.id as string;
  await call(admin.request,'POST',`cards/${card}/comments`,{body:'Visible to _all_ who read the board'});
  await observer.page.goto(`${frame}/c/${card}`);
  const open=inside(observer.page).getByRole('dialog',{name:'Read me'});
  await expect(open.locator('.comment-text em')).toHaveText('all');
  await expect(open.getByRole('textbox',{name:en.writeComment})).toHaveCount(0);
  await expect(open.getByText(en.commentsClosed)).toBeVisible();
  await expect(open.getByRole('button',{name:en.reply})).toHaveCount(0);
  await open.getByRole('button',{name:en.watch,exact:true}).click();
  await expect(open.getByRole('button',{name:`◉ ${en.watchingButton}`})).toHaveAttribute('aria-pressed','true');
  await expect.poll(()=>laneRows(`select person_id from plan_board.card_watchers where card_id='${card}'`)).toEqual([{person_id:people.multi}]);
 } finally { await admin.context.close(); await observer.context.close(); }
});
