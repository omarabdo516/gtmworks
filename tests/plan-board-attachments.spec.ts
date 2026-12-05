import { test, expect, freshSeed, laneRows } from './fresh-seed';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dbContainerOf } from './lane.mjs';
import { signIn } from './sign-in';

// #1375 (spec #1365, stories 45 to 47): a Plan card's attachments, its cover and its stickers. First at the Add-on's own
// HTTP interface through gtmworks's gate, where a file is kept in the install's storage under its Company and read only by
// people who may see its board; then as a person attaches, views, covers and sticks in the browser, in English and Arabic.
const reviewer='20000000-0000-0000-0000-000000000003';
const company='10000000-0000-0000-0000-000000000001';
const frame='/c/rs-learning/plan', addon='/c/rs-learning/plan/addon';
const en=JSON.parse(readFileSync('addons/plan-board/messages/en.json','utf8')) as Record<string,string>;
const ar=JSON.parse(readFileSync('addons/plan-board/messages/ar.json','utf8')) as Record<string,string>;
const query=(sql:string)=>execFileSync('docker',['exec','-i',dbContainerOf(),'psql','-U','supabase_admin','-d','postgres','-v','ON_ERROR_STOP=1','-qc',sql],{encoding:'utf8'});
const fill=(said:string,...values:string[])=>said.replace(/\{(\d+)\}/g,(_,index)=>values[Number(index)]??'');

// Files made here: a one-pixel PNG, a one-page PDF and a text file.
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==','base64');
const pdf=Buffer.from(`%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj
trailer<</Root 1 0 R>>
%%EOF
`);
const text=Buffer.from('Notes for the launch.\n');

test.describe.configure({mode:'serial'});
test.beforeAll(async({},testInfo)=>{ freshSeed(testInfo); });

async function signedIn(browser:Browser,email:string,path=frame,viewport={width:1280,height:900}) {
 const context=await browser.newContext({viewport});
 const page=await context.newPage();
 await signIn(page,email,path);
 return {context,page};
}
function read(text:string) { try { return text?JSON.parse(text):null; } catch { return text; } }
/** One call of the Add-on's API through the gate, as its page makes it. */
async function call(request:APIRequestContext,method:string,path:string,body?:unknown,prefix=addon) {
 const answer=await request.fetch(`${prefix}/api/${path}`,{method,headers:body===undefined?{}:{'content-type':'application/json'},data:body===undefined?undefined:JSON.stringify(body)});
 return {status:answer.status(),body:read(await answer.text())};
}
/** A file sent as the page sends it: its bytes as the body, its name in the upload header, its type as the request's. */
async function send(request:APIRequestContext,path:string,name:string,type:string,bytes:Buffer,prefix=addon) {
 const answer=await request.fetch(`${prefix}/api/${path}`,{method:'POST',headers:{'content-type':type,'x-plan-board-upload':encodeURIComponent(name)},data:bytes});
 return {status:answer.status(),body:read(await answer.text())};
}
/** The files of a Company in the storage bucket. */
const stored=(of=company)=>laneRows(`select name from storage.objects where bucket_id='plan-board' and name like '${of}/%' order by name`).map(row=>String(row.name).split('/')[1]);
type Entry={kind:string,card:string|null,before:unknown,after:unknown};
const activity=async(request:APIRequestContext,board:string)=>(await call(request,'GET',`boards/${board}/activity`)).body as Entry[];

test('through the gate, files go to the install\'s storage under the Company, are read only by people who may see the board, and attachments are renamed, deleted and made the cover',async({browser,playwright})=>{
 const {context,page}=await signedIn(browser,'reviewer@example.com');
 const viewer=await signedIn(browser,'viewer@example.com');
 const other=await signedIn(browser,'multi@example.com','/c/aleem/home');
 const visitor=await playwright.request.newContext({baseURL:new URL(page.url()).origin});
 const request=page.request;
 try {
  const board=(await call(request,'POST','boards',{name:'Attachments'})).body.id as string;
  const list=(await call(request,'POST',`boards/${board}/lists`,{name:'Ideas'})).body.id as string;
  const card=(await call(request,'POST',`lists/${list}/cards`,{name:'Launch post'})).body.id as string;
  const before=stored();
  // A file is kept in the Company's folder of the storage, by a new id; the card names it, its type and size.
  const photo=await send(request,`cards/${card}/attachments`,'Launch photo.png','image/png',png);
  expect(photo.status).toBe(201);
  const attached=photo.body.attachments.find((one:{id:string})=>one.id===photo.body.attachment);
  expect(attached).toMatchObject({name:'Launch photo.png',type:'image/png',size:png.length,url:null,by:reviewer});
  expect(stored()).toEqual([...before,attached.file].sort());
  // Nothing of the file is in the Engine's or the Add-on's tables: only its id.
  expect(laneRows(`select count(*)::int as n from plan_board.attachments where file='${attached.file}'`)).toEqual([{n:1}]);
  // It is read through the gate: an image in place, or saved with `?download`.
  let file=await request.get(`${addon}/api/files/${attached.file}`);
  expect([file.status(),file.headers()['content-type'],file.headers()['content-disposition']]).toEqual([200,'image/png',`inline; filename*=UTF-8''Launch%20photo.png`]);
  expect(Buffer.compare(await file.body(),png)).toBe(0);
  expect(file.headers()['x-content-type-options']).toBe('nosniff');
  expect(file.headers()['cache-control']).toContain('no-store');
  file=await request.get(`${addon}/api/files/${attached.file}?download`);
  expect(file.headers()['content-disposition']).toBe(`attachment; filename*=UTF-8''Launch%20photo.png`);
  // A PDF opens in place too; any other file is saved, never shown as a page of gtmworks.
  const brief=await send(request,`cards/${card}/attachments`,'Brief.pdf','application/pdf',pdf);
  const briefFile=brief.body.attachments.find((one:{id:string})=>one.id===brief.body.attachment).file;
  file=await request.get(`${addon}/api/files/${briefFile}`);
  expect([file.headers()['content-type'],file.headers()['content-disposition']]).toEqual(['application/pdf',`inline; filename*=UTF-8''Brief.pdf`]);
  const notes=await send(request,`cards/${card}/attachments`,'notes.html','text/html',text);
  const notesFile=notes.body.attachments.find((one:{id:string})=>one.id===notes.body.attachment).file;
  file=await request.get(`${addon}/api/files/${notesFile}`);
  expect([file.headers()['content-type'],file.headers()['content-disposition']]).toEqual(['application/octet-stream',`attachment; filename*=UTF-8''notes.html`]);
  expect(file.headers()['content-security-policy']).toContain('sandbox');
  // A link, with its display text, or its address when it has none; an address that is no web address is refused.
  const link=await call(request,'POST',`cards/${card}/attachments`,{url:'https://example.com/brief',name:'  The brief  '});
  expect(link.status).toBe(201);
  expect(link.body.attachments.find((one:{id:string})=>one.id===link.body.attachment)).toMatchObject({name:'The brief',url:'https://example.com/brief',file:null,type:null,size:null});
  const bare=await call(request,'POST',`cards/${card}/attachments`,{url:'https://example.com/plan'});
  expect(bare.body.attachments.find((one:{id:string})=>one.id===bare.body.attachment).name).toBe('https://example.com/plan');
  for(const url of ['javascript:alert(1)','ftp://example.com/x','',' ',42]) expect(await call(request,'POST',`cards/${card}/attachments`,{url}),String(url)).toEqual({status:400,body:{error:'linkInvalid'}});
  // Renamed; a name is needed and is at most 256 letters.
  expect((await call(request,'PATCH',`attachments/${link.body.attachment}`,{name:'Final brief'})).body.attachments.find((one:{id:string})=>one.id===link.body.attachment).name).toBe('Final brief');
  expect(await call(request,'PATCH',`attachments/${link.body.attachment}`,{name:'  '})).toEqual({status:400,body:{error:'nameMissing'}});
  expect(await call(request,'PATCH',`attachments/${link.body.attachment}`,{name:'x'.repeat(257)})).toEqual({status:400,body:{error:'nameTooLong'}});
  // A file past 10 MiB is refused and nothing of it is kept.
  const large=await send(request,`cards/${card}/attachments`,'large.bin','application/octet-stream',Buffer.alloc(10*1024*1024+1));
  expect([large.status,large.body]).toEqual([413,{error:'fileTooLarge'}]);
  expect(stored().length).toBe(before.length+3);

  // The cover: an image attachment, at half size first, then full; a colour in its place; an upload made the cover.
  const cover=await call(request,'PUT',`cards/${card}/cover`,{attachment:photo.body.attachment});
  expect(cover.body.cover).toEqual({attachment:photo.body.attachment,colour:null,size:'half'});
  expect((await call(request,'PUT',`cards/${card}/cover`,{size:'full'})).body.cover).toEqual({attachment:photo.body.attachment,colour:null,size:'full'});
  expect((await call(request,'PUT',`cards/${card}/cover`,{colour:'teal'})).body.cover).toEqual({attachment:null,colour:'teal',size:'full'});
  expect(await call(request,'PUT',`cards/${card}/cover`,{attachment:brief.body.attachment})).toEqual({status:400,body:{error:'notImage'}});
  expect(await call(request,'PUT',`cards/${card}/cover`,{attachment:link.body.attachment})).toEqual({status:400,body:{error:'notImage'}});
  expect(await call(request,'PUT',`cards/${card}/cover`,{colour:'gold'})).toEqual({status:400,body:{error:'colourInvalid'}});
  expect(await call(request,'PUT',`cards/${card}/cover`,{size:'large'})).toEqual({status:400,body:{error:'sizeInvalid'}});
  const upload=await send(request,`cards/${card}/attachments?cover=true`,'cover.png','image/png',png);
  expect(upload.body.cover).toEqual({attachment:upload.body.attachment,colour:null,size:'full'});
  // A file that is no image is no cover, and is not kept.
  const kept=stored();
  expect(await send(request,`cards/${card}/attachments?cover=true`,'notes.txt','text/plain',text)).toEqual({status:400,body:{error:'notImage'}});
  expect(stored()).toEqual(kept);
  // Removed.
  expect((await call(request,'DELETE',`cards/${card}/cover`)).body.cover).toBeNull();
  await call(request,'PUT',`cards/${card}/cover`,{attachment:photo.body.attachment});

  // Who reads the files: a Viewer of the Company (who changes nothing, and stores nothing), nobody of another Company,
  // and a visitor only once the board is public.
  expect((await viewer.page.request.get(`${addon}/api/files/${attached.file}`)).status()).toBe(200);
  expect(await send(viewer.page.request,`cards/${card}/attachments`,'mine.png','image/png',png)).toEqual({status:403,body:{error:'readOnly'}});
  expect(await call(viewer.page.request,'PATCH',`attachments/${photo.body.attachment}`,{name:'Mine'})).toEqual({status:403,body:{error:'readOnly'}});
  expect(await call(viewer.page.request,'DELETE',`attachments/${photo.body.attachment}`)).toEqual({status:403,body:{error:'readOnly'}});
  expect(await call(viewer.page.request,'PUT',`cards/${card}/cover`,{colour:'red'})).toEqual({status:403,body:{error:'readOnly'}});
  expect(stored()).toEqual(kept);
  query(`insert into public.company_addons(company_id,addon,turned_on) values ('10000000-0000-0000-0000-000000000003','plan-board',true)
   on conflict (company_id,addon) do update set turned_on=true`);
  expect((await other.page.request.get(`/c/aleem/plan/addon/api/files/${attached.file}`)).status()).toBe(404);
  expect((await send(other.page.request,`cards/${card}/attachments`,'theirs.png','image/png',png,'/c/aleem/plan/addon')).status).toBe(404);
  expect(stored('10000000-0000-0000-0000-000000000003')).toEqual([]);
  expect((await visitor.get(`${addon}/api/files/${attached.file}`)).status()).toBe(404);
  expect((await call(request,'PATCH',`boards/${board}`,{visibility:'public'})).status).toBe(200);
  expect((await visitor.get(`${addon}/api/files/${attached.file}`)).status()).toBe(200);
  expect((await visitor.fetch(`${addon}/api/cards/${card}/attachments`,{method:'POST',headers:{'content-type':'image/png','x-plan-board-upload':'v.png'},data:png})).status()).toBe(404);
  // Nor is a file read by an id no attachment or sticker names.
  expect((await request.get(`${addon}/api/files/0b0a0000-0000-4000-8000-00000000dead`)).status()).toBe(404);

  // Deleted: the attachment, its cover, and its file in the storage.
  const deleted=await call(request,'DELETE',`attachments/${photo.body.attachment}`);
  expect(deleted.body.cover).toBeNull();
  expect(deleted.body.attachments.map((one:{id:string})=>one.id)).not.toContain(photo.body.attachment);
  await expect.poll(()=>stored()).not.toContain(attached.file);
  expect((await request.get(`${addon}/api/files/${attached.file}`)).status()).toBe(404);

  const kinds=(await activity(request,board)).filter(entry=>entry.card===card).map(entry=>entry.kind);
  expect(kinds.slice(0,14)).toEqual(['card.cover_changed','card.attachment_deleted','card.cover_changed','card.cover_changed','card.cover_changed',
   'card.attachment_added','card.cover_changed','card.cover_changed','card.cover_changed','card.attachment_renamed','card.attachment_added',
   'card.attachment_added','card.attachment_added','card.attachment_added']);
 } finally { await Promise.all([context.close(),viewer.context.close(),other.context.close(),visitor.dispose()]); }
});

test('through the gate, stickers of gtmworks\'s own set and a person\'s uploads are placed, moved, turned and taken off, and an upload deleted goes from every card',async({browser})=>{
 const {context,page}=await signedIn(browser,'reviewer@example.com');
 const manager=await signedIn(browser,'manager@example.com');
 const viewer=await signedIn(browser,'viewer@example.com');
 const request=page.request;
 try {
  const board=(await call(request,'POST','boards',{name:'Stickers'})).body.id as string;
  const list=(await call(request,'POST',`boards/${board}/lists`,{name:'Ideas'})).body.id as string;
  const card=(await call(request,'POST',`lists/${list}/cards`,{name:'Stuck'})).body.id as string;
  expect((await call(request,'POST',`boards/${board}/members`,{person:'20000000-0000-0000-0000-000000000002',role:'member'})).status).toBe(201);
  // gtmworks's own sticker, by its name, where it stands and how far it is turned.
  const star=await call(request,'POST',`cards/${card}/stickers`,{sticker:'star',x:40,y:50,rotate:10});
  expect(star.status).toBe(201);
  expect(star.body.stickers).toEqual([{id:star.body.sticker,sticker:'star',file:null,x:40,y:50,rotate:10}]);
  expect((await request.get(`${addon}/stickers/star.svg`)).headers()['content-type']).toContain('image/svg+xml');
  for(const [body,reason] of [[{sticker:'unicorn',x:1,y:1},'stickerInvalid'],[{sticker:'star',x:101,y:1},'placeInvalid'],[{sticker:'star',x:1,y:-1},'placeInvalid'],
   [{sticker:'star',x:1,y:1,rotate:181},'placeInvalid'],[{x:1,y:1},'stickerInvalid']] as const) {
   expect(await call(request,'POST',`cards/${card}/stickers`,body),JSON.stringify(body)).toEqual({status:400,body:{error:reason}});
  }
  // Moved and turned.
  const moved=await call(request,'PATCH',`stickers/${star.body.sticker}`,{x:12.5,y:80});
  expect(moved.body.stickers[0]).toMatchObject({x:12.5,y:80,rotate:10});
  expect((await call(request,'PATCH',`stickers/${star.body.sticker}`,{rotate:-30})).body.stickers[0]).toMatchObject({x:12.5,y:80,rotate:-30});
  // A file is sent only where one is taken: anywhere else the gate refuses it and keeps nothing.
  const none=stored();
  for(const path of [`cards/${card}/stickers`,`boards/${board}/labels`,`cards/${card}`]) {
   expect(await send(request,path,'stray.png','image/png',png),path).toEqual({status:400,body:{error:'noFileHere'}});
  }
  expect(stored()).toEqual(none);
  // A person's upload: an image alone, theirs to place; another person neither places nor deletes it.
  const before=stored();
  expect(await send(request,'me/stickers','sticker.txt','text/plain',text)).toEqual({status:400,body:{error:'notImage'}});
  expect(stored()).toEqual(before);
  const mine=await send(request,'me/stickers','sticker.png','image/png',png);
  expect(mine.status).toBe(201);
  expect(stored()).toEqual([...before,mine.body.file].sort());
  expect((await call(request,'GET','me/stickers')).body).toEqual([{id:mine.body.id,file:mine.body.file,type:'image/png'}]);
  expect((await call(manager.page.request,'GET','me/stickers')).body).toEqual([]);
  expect(await call(manager.page.request,'POST',`cards/${card}/stickers`,{upload:mine.body.id,x:5,y:5})).toEqual({status:400,body:{error:'stickerInvalid'}});
  expect((await call(manager.page.request,'DELETE',`me/stickers/${mine.body.id}`)).status).toBe(404);
  const placed=await call(request,'POST',`cards/${card}/stickers`,{upload:mine.body.id,x:60,y:30,rotate:0});
  expect(placed.body.stickers[1]).toEqual({id:placed.body.sticker,sticker:null,file:mine.body.file,x:60,y:30,rotate:0});
  // Whoever reads the board sees the sticker's image.
  expect((await viewer.page.request.get(`${addon}/api/files/${mine.body.file}`)).status()).toBe(200);
  // A Viewer places, moves and uploads nothing.
  expect(await call(viewer.page.request,'POST',`cards/${card}/stickers`,{sticker:'heart',x:5,y:5})).toEqual({status:403,body:{error:'readOnly'}});
  expect(await call(viewer.page.request,'PATCH',`stickers/${star.body.sticker}`,{x:5})).toEqual({status:403,body:{error:'readOnly'}});
  expect(await send(viewer.page.request,'me/stickers','v.png','image/png',png)).toEqual({status:403,body:{error:'readOnly'}});
  // Taken off.
  expect((await call(request,'DELETE',`stickers/${star.body.sticker}`)).body.stickers.map((one:{id:string})=>one.id)).toEqual([placed.body.sticker]);
  // An upload deleted goes from every card it was on, and from the storage.
  expect((await call(request,'DELETE',`me/stickers/${mine.body.id}`)).body).toEqual({id:mine.body.id});
  expect((await call(request,'GET',`boards/${board}`)).body.lists[0].cards[0].stickers).toEqual([]);
  await expect.poll(()=>stored()).toEqual(before);
  expect((await call(request,'GET','me/stickers')).body).toEqual([]);
  // At most 30 on one card.
  for(let index=0;index<30;index++) await call(request,'POST',`cards/${card}/stickers`,{sticker:'heart',x:index,y:index});
  expect(await call(request,'POST',`cards/${card}/stickers`,{sticker:'heart',x:1,y:1})).toEqual({status:409,body:{error:'tooManyStickers'}});
  const kinds=(await activity(request,board)).map(entry=>entry.kind);
  expect(kinds.slice(30,36)).toEqual(['card.sticker_removed','card.sticker_removed','card.sticker_placed','card.sticker_moved','card.sticker_moved','card.sticker_placed']);
 } finally { await Promise.all([context.close(),manager.context.close(),viewer.context.close()]); }
});

test('the worker deletes a Company\'s Plan board files stored before its Plan board data was deleted, and keeps the ones after',async({browser})=>{
 const {context,page}=await signedIn(browser,'reviewer@example.com');
 try {
  const board=(await call(page.request,'POST','boards',{name:'Erased'})).body.id as string;
  const list=(await call(page.request,'POST',`boards/${board}/lists`,{name:'Ideas'})).body.id as string;
  const card=(await call(page.request,'POST',`lists/${list}/cards`,{name:'Gone'})).body.id as string;
  const old=(await send(page.request,`cards/${card}/attachments`,'old.png','image/png',png)).body;
  const oldFile=old.attachments[0].file as string;
  // An erasure asked after it, which the Add-on has carried out; then a file stored after the request.
  query(`insert into public.addon_erasures(company_id,addon,requested_by,requested_at,erased_at) values ('${company}','plan-board','20000000-0000-0000-0000-000000000001',now(),now())`);
  const later=(await send(page.request,`cards/${card}/attachments`,'later.png','image/png',png)).body;
  const laterFile=later.attachments.find((one:{id:string})=>one.id===later.attachment).file as string;
  await expect.poll(()=>stored(),{timeout:20000}).not.toContain(oldFile);
  expect(stored()).toContain(laterFile);
  expect(laneRows(`select count(*)::int as n from public.addon_erasures where company_id='${company}' and addon='plan-board' and files_erased_at is null`)).toEqual([{n:0}]);
 } finally {
  query(`delete from public.addon_erasures where company_id='${company}' and addon='plan-board'`);
  await context.close();
 }
});

// ---------- in the browser ----------
const inside=(page:Page)=>page.frameLocator('iframe');

for(const [language,t] of [['en',en],['ar',ar]] as const) {
 test(`a Member attaches by choosing, dragging and pasting, adds a link, views an image and a PDF, sets a cover and places stickers, in ${language==='en'?'English':'Arabic'}`,async({browser})=>{
  query(`update public.people set language='${language}' where id='${reviewer}'`);
  const {context,page}=await signedIn(browser,'reviewer@example.com');
  const request=page.request;
  try {
   const board=(await call(request,'POST','boards',{name:`Covers ${language}`})).body.id as string;
   const list=(await call(request,'POST',`boards/${board}/lists`,{name:'Ideas'})).body.id as string;
   const card=(await call(request,'POST',`lists/${list}/cards`,{name:'Launch post'})).body.id as string;
   await page.goto(`${frame}/c/${card}`);
   const inner=inside(page);
   await expect(inner.locator('html')).toHaveAttribute('dir',language==='ar'?'rtl':'ltr');
   const open=inner.getByRole('dialog',{name:'Launch post'});
   await expect(open).toBeVisible();
   const attachments=open.locator('.attachments .attachment:not(.sending)');

   // Chosen from the Attachment popover.
   await open.getByRole('button',{name:t.attachmentAction,exact:true}).click();
   const popover=open.getByRole('dialog',{name:t.attachTitle});
   await expect(popover.getByRole('button',{name:t.chooseFile})).toBeVisible();
   await popover.locator('input[type=file]').setInputFiles({name:'photo.png',mimeType:'image/png',buffer:png});
   await expect(attachments).toHaveCount(1);
   await expect(open.getByRole('heading',{name:t.attachments})).toBeVisible();
   // Dragged onto the open card.
   await open.evaluate((box,bytes)=>{
    const moved=new DataTransfer();
    moved.items.add(new File([new Uint8Array(bytes)],'brief.pdf',{type:'application/pdf'}));
    box.dispatchEvent(new DragEvent('dragover',{dataTransfer:moved,bubbles:true,cancelable:true}));
    box.dispatchEvent(new DragEvent('drop',{dataTransfer:moved,bubbles:true,cancelable:true}));
   },[...pdf]);
   await expect(attachments).toHaveCount(2);
   // Pasted while the card is open.
   await inner.locator('.card-window').evaluate((box,bytes)=>{
    const pasted=new DataTransfer();
    pasted.items.add(new File([new Uint8Array(bytes)],'notes.txt',{type:'text/plain'}));
    box.dispatchEvent(new ClipboardEvent('paste',{clipboardData:pasted,bubbles:true,cancelable:true}));
   },[...text]);
   await expect(attachments).toHaveCount(3);
   // A link, its preview shown as it is typed, with its display text.
   await open.getByRole('button',{name:t.attachmentAction,exact:true}).click();
   await popover.getByLabel(t.linkAddress).fill('https://www.example.com/brief');
   await popover.getByLabel(t.linkText).fill('موجز الإطلاق');
   await expect(popover.locator('.link-preview')).toContainText('موجز الإطلاق');
   await expect(popover.locator('.link-preview')).toContainText('example.com');
   await popover.getByRole('button',{name:t.insert}).click();
   await expect(attachments).toHaveCount(4);
   const linkName=open.getByRole('link',{name:fill(t.visitLink,'موجز الإطلاق')});
   await expect(linkName).toHaveAttribute('href','https://www.example.com/brief');
   await expect(linkName).toHaveAttribute('rel','noopener noreferrer');
   // Renamed.
   await open.getByRole('button',{name:fill(t.editAttachment,'notes.txt')}).click();
   await open.getByRole('dialog',{name:t.editAttachmentTitle}).getByLabel(t.attachmentName).fill('Launch notes.txt');
   await open.getByRole('dialog',{name:t.editAttachmentTitle}).getByRole('button',{name:t.save}).click();
   await expect(open.getByRole('link',{name:fill(t.downloadAttachment,'Launch notes.txt')}).first()).toBeVisible();

   // The image and the PDF open in the viewer, one after the other.
   await open.getByRole('button',{name:fill(t.openAttachment,'photo.png')}).click();
   const viewer=inner.getByRole('dialog',{name:'photo.png'});
   await expect(viewer.locator('img')).toBeVisible();
   await expect.poll(()=>viewer.locator('img').evaluate((image:HTMLImageElement)=>image.naturalWidth)).toBe(1);
   await expect(viewer).toContainText(fill(t.viewerOf,'2','2'));
   await viewer.getByRole('button',{name:t.previous}).click();
   const pdfViewer=inner.getByRole('dialog',{name:'brief.pdf'});
   await expect(pdfViewer.locator('iframe')).toBeVisible();
   await page.keyboard.press('Escape');
   await expect(pdfViewer).toHaveCount(0);
   await expect(open).toBeVisible();

   // The cover: the image made the cover, then full size, then a colour, then removed, then the image again.
   const front=inner.locator(`#canvas [data-card="${card}"]`);
   await open.getByRole('button',{name:t.makeCover}).click();
   await expect(front.locator('.card-cover img')).toBeVisible();
   await expect(front).toHaveClass(/cover-half/);
   await open.getByRole('button',{name:t.cover,exact:true}).first().click();
   const coverPopover=open.getByRole('dialog',{name:t.cover});
   await coverPopover.getByRole('radio',{name:t.coverFull}).click();
   await expect(front).toHaveClass(/cover-full/);
   await coverPopover.getByRole('radio',{name:t.colourTeal}).click();
   await expect(front).toHaveAttribute('data-cover-colour','teal');
   await expect(front.locator('.card-cover img')).toHaveCount(0);
   await coverPopover.getByRole('button',{name:t.removeCover}).click();
   await expect(front).not.toHaveClass(/has-cover/);
   await coverPopover.locator('input[type=file]').setInputFiles({name:'cover.png',mimeType:'image/png',buffer:png});
   await expect(front.locator('.card-cover img')).toBeVisible();
   await expect(attachments).toHaveCount(5);
   await page.keyboard.press('Escape');

   // Stickers: one of gtmworks's own placed, turned, and an upload placed.
   await open.getByRole('button',{name:t.stickers,exact:true}).click();
   const stickers=open.getByRole('dialog',{name:t.stickers});
   await stickers.getByRole('button',{name:fill(t.placeSticker,t.stickerStar)}).click();
   await expect(front.locator('img.sticker')).toHaveCount(1);
   await expect.poll(async()=>(await call(request,'GET',`boards/${board}`)).body.lists[0].cards[0].stickers.length).toBe(1);
   const placed=(await call(request,'GET',`boards/${board}`)).body.lists[0].cards[0].stickers[0];
   await stickers.getByRole('button',{name:fill(t.turnRight,t.stickerStar)}).click();
   await expect.poll(async()=>(await call(request,'GET',`boards/${board}`)).body.lists[0].cards[0].stickers[0].rotate).toBe(((placed.rotate+15+540)%360)-180);
   // Moved without dragging: a step right and a step down.
   await stickers.getByRole('button',{name:fill(t.moveRight,t.stickerStar)}).click();
   await stickers.getByRole('button',{name:fill(t.moveDown,t.stickerStar)}).click();
   await expect.poll(async()=>{ const one=(await call(request,'GET',`boards/${board}`)).body.lists[0].cards[0].stickers[0]; return [one.x,one.y]; })
    .toEqual([Math.min(100,placed.x+5),Math.min(100,placed.y+5)]);
   await stickers.locator('input[type=file]').setInputFiles({name:'mine.png',mimeType:'image/png',buffer:png});
   await stickers.getByRole('button',{name:fill(t.placeSticker,fill(t.yourSticker,'1'))}).click();
   await expect(front.locator('img.sticker')).toHaveCount(2);
   await page.keyboard.press('Escape');
   await page.keyboard.press('Escape');
   await expect(open).toHaveCount(0);

   // The card front: its cover, its attachments badge, its stickers.
   await expect(front.getByRole('img',{name:fill(t.attachmentsBadge,'5')})).toBeVisible();
   await expect(front.locator('.card-name')).toHaveText('Launch post');
   // A sticker dragged on the front moves there, measured from the front's left edge whichever way the page reads, so it
   // stands where it was put for everyone.
   await expect.poll(async()=>(await call(request,'GET',`boards/${board}`)).body.lists[0].cards[0].stickers.every((one:{id:string})=>!one.id.startsWith('pending'))).toBe(true);
   // The one placed last is on top, so it is the one under the pointer.
   const sticker=front.locator('img.sticker').last();
   const draggedId=await sticker.getAttribute('data-sticker');
   const box=(await front.boundingBox())!;
   const from=(await sticker.boundingBox())!;
   await page.mouse.move(from.x+from.width/2,from.y+from.height/2);
   await page.mouse.down();
   const toX=box.x+box.width*0.2;
   for(let step=1;step<=8;step++) await page.mouse.move(from.x+from.width/2+(toX-from.x-from.width/2)*step/8,box.y+box.height*0.5);
   await page.mouse.up();
   await expect.poll(async()=>Math.round((await call(request,'GET',`boards/${board}`)).body.lists[0].cards[0].stickers.find((one:{id:string})=>one.id===draggedId).x)).toBe(20);
   // The drag did not open the card.
   await expect(inner.getByRole('dialog')).toHaveCount(0);
   await page.screenshot({path:test.info().outputPath(`plan-board-cover-stickers-${language}.png`)});
   // After a reload, everything is where it was put.
   await page.reload();
   const again=inside(page).locator(`#canvas [data-card="${card}"]`);
   await expect(again.locator('.card-cover img')).toBeVisible();
   await expect(again.locator('img.sticker')).toHaveCount(2);
   await expect(again.getByRole('img',{name:fill(t.attachmentsBadge,'5')})).toBeVisible();

   // Deleted, after the person confirms.
   await again.click();
   const reopened=inside(page).getByRole('dialog',{name:'Launch post'});
   await reopened.getByRole('button',{name:fill(t.deleteAttachment,'brief.pdf')}).click();
   await reopened.getByRole('dialog',{name:t.deleteAttachmentTitle}).getByRole('button',{name:t.deleteButton}).click();
   await expect(reopened.locator('.attachments .attachment')).toHaveCount(4);
   await expect.poll(async()=>(await call(request,'GET',`boards/${board}`)).body.lists[0].cards[0].attachments.length).toBe(4);
  } finally {
   query(`update public.people set language='en' where id='${reviewer}'`);
   await context.close();
  }
 });
}

test('a Viewer sees a card\'s attachments, cover and stickers, opens the viewer, and is offered nothing that changes them',async({browser})=>{
 const {context,page}=await signedIn(browser,'reviewer@example.com');
 try {
  const board=(await call(page.request,'POST','boards',{name:'Seen'})).body.id as string;
  const list=(await call(page.request,'POST',`boards/${board}/lists`,{name:'Ideas'})).body.id as string;
  const card=(await call(page.request,'POST',`lists/${list}/cards`,{name:'Looked at'})).body.id as string;
  const photo=(await send(page.request,`cards/${card}/attachments?cover=true`,'photo.png','image/png',png)).body;
  await call(page.request,'POST',`cards/${card}/stickers`,{sticker:'heart',x:50,y:50});
  const viewer=await signedIn(browser,'viewer@example.com',`${frame}/c/${card}`);
  try {
   const inner=inside(viewer.page);
   const open=inner.getByRole('dialog',{name:'Looked at'});
   await expect(open.locator('.attachments .attachment')).toHaveCount(1);
   for(const name of [en.attachmentAction,en.stickers,en.makeCover,en.removeCover]) await expect(open.getByRole('button',{name,exact:true})).toHaveCount(0);
   await expect(open.getByRole('button',{name:fill(en.deleteAttachment,'photo.png')})).toHaveCount(0);
   await open.getByRole('button',{name:fill(en.openAttachment,'photo.png')}).click();
   await expect(inner.getByRole('dialog',{name:'photo.png'}).locator('img')).toBeVisible();
   await viewer.page.keyboard.press('Escape');
   await viewer.page.keyboard.press('Escape');
   const front=inner.locator(`#canvas [data-card="${card}"]`);
   await expect(front.locator('.card-cover img')).toBeVisible();
   await expect(front.locator('img.sticker')).toHaveCount(1);
   expect(photo.cover.attachment).toBe(photo.attachment);
  } finally { await viewer.context.close(); }
 } finally { await context.close(); }
});
