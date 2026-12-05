import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { adminsAlone, cameThroughGate, fileHeaders, uploadHeader, uuid, visitor, visitorPath } from './contract.mjs';
import { frameReader } from './frames.mjs';
import { Refused } from './refused.mjs';
import { viewable } from './files.mjs';
import { colours } from './labels.mjs';
import { ownStickers } from './stickers.mjs';

// The Plan board Add-on (ADR 0045, spec #1365, #1366): a program of its own, built into its own image and run as its own
// container on the install's network with no published port. People reach it only through gtmworks's web server, under
// their Company's address (/c/<slug>/plan), behind gtmworks's sign-in; gtmworks draws its own frame around it and passes
// who the person is, the Company and their Role (contract.mjs). Anything that did not come through the gate, a page, an
// API route or a socket, gets the missing page, as gtmworks answers a Company that does not exist (ADR 0004).
//
// It holds a Company's boards in its own schema of gtmworks's database (db.mjs, #1367): a Member sees them, a Member who
// may write makes one by its name, and each opens at its own address. A board's lists and Plan cards (#1368) are drawn in
// the browser (public/app.js) from the Add-on's API, which every write of the board goes through, each recorded in the
// board's activity. Beside them: one API route that answers who the gate said the person is, one socket per open board
// that stays open while the gate lets it and carries every change anyone makes to the board as it happens (#1369), and
// one keyboard shortcut (?), which shows the shortcuts.
// This file is the program; server.mjs starts it with the install's values and its database (db.mjs), and the Add-on's
// tests start it with a store of their own.
const here=dirname(fileURLToPath(import.meta.url));
/** The Add-on's version, from its package. */
export const version=JSON.parse(readFileSync(join(here,'package.json'),'utf8')).version;

/** @type {Record<'en'|'ar',Record<string,string>>} */
const catalogues={en:JSON.parse(readFileSync(join(here,'messages/en.json'),'utf8')),ar:JSON.parse(readFileSync(join(here,'messages/ar.json'),'utf8'))};
/** @param {'en'|'ar'} language */
const wordsOf=language=>(/** @type {string} */ name,/** @type {string[]} */ ...values)=>{
 const said=catalogues[language][name];
 if(said===undefined) throw new Error(`Missing message: ${name}`);
 return said.replace(/\{(\d+)\}/g,(_,index)=>values[Number(index)]??'');
};
const escape=(/** @type {string} */ text)=>text.replace(/[&<>"']/g,mark=>`&#${mark.charCodeAt(0)};`);

// The Add-on's own files, read once: its script, its look and gtmworks's design values (scripts/plan-board-tokens.mjs).
/** @type {Record<string,{type:string,body:Buffer}>} */
// gtmworks's own stickers, drawn for it (stickers.mjs, #1375), are among them.
const files=Object.fromEntries([['/app.js','text/javascript; charset=utf-8'],['/app.css','text/css; charset=utf-8'],['/tokens.css','text/css; charset=utf-8'],
 ...ownStickers.map(name=>[`/stickers/${name}.svg`,'image/svg+xml'])]
 .map(([path,type])=>[path,{type,body:readFileSync(join(here,'public',path.slice(1)))}]));

const roleWords=/** @type {const} */({admin:'roleAdmin',member:'roleMember',observer:'roleObserver'});
// A Company Viewer reads the boards and makes none (spec #1365: a Viewer is at most an Observer); a visitor only reads a
// public board.
const writes=(/** @type {string} */ role)=>role!=='viewer'&&role!==visitor;

/**
 * A page of the Add-on, in the person's language and direction and their light or dark.
 * @param {NonNullable<ReturnType<typeof cameThroughGate>>} at @param {string} title @param {string} body
 */
function page(at,title,body,canChange=writes(at.role)) {
 const t=wordsOf(at.language);
 const scheme=at.theme==='device'?'light dark':at.theme;
 // The words the page's script draws the board with, in the person's language.
 const said=JSON.stringify(catalogues[at.language]).replace(/</g,'\\u003c');
 return `<!doctype html><html lang="${at.language}" dir="${at.language==='ar'?'rtl':'ltr'}" style="color-scheme:${scheme}"><head><meta charset="utf-8">`
  +`<meta name="viewport" content="width=device-width, initial-scale=1"><base href="${escape(at.prefix)}/"><title>${escape(title)}</title>`
  +`<link rel="stylesheet" href="tokens.css"><link rel="stylesheet" href="app.css"><script src="app.js" defer></script></head>`
  +`<body data-plan-board-version="${escape(version)}" data-role="${escape(at.role)}" data-can-change="${canChange}">${body}`
  +`<script type="application/json" id="words">${said}</script>`
  +`<script type="application/json" id="colours">${JSON.stringify(colours)}</script>`
  +`<script type="application/json" id="stickers">${JSON.stringify(ownStickers)}</script>`
  +`<p class="status" id="status" role="status" aria-live="polite"></p>`
  +`<p class="hint" id="shortcuts-hint">${escape(t('shortcutsHint'))}</p>`
  +`<div class="shortcuts" id="shortcuts" role="dialog" aria-modal="false" aria-labelledby="shortcuts-title" hidden>`
  +`<h2 id="shortcuts-title">${escape(t('shortcutsTitle'))}</h2><dl><dt><kbd>?</kbd></dt><dd>${escape(t('shortcutHelp'))}</dd>`
  +`<dt><kbd>↑</kbd> <kbd>↓</kbd> <kbd>←</kbd> <kbd>→</kbd></dt><dd>${escape(t('shortcutArrows'))}</dd>`
  +`<dt><kbd>Space</kbd></dt><dd>${escape(t('shortcutSpace'))}</dd>`
  +`<dt><kbd>Esc</kbd></dt><dd>${escape(t('shortcutEscape'))}</dd></dl>`
  +`<button type="button" id="shortcuts-close">${escape(t('close'))}</button></div></body></html>`;
}
/**
 * The Company's boards, and the form that makes one for a Member who may write.
 * @param {NonNullable<ReturnType<typeof cameThroughGate>>} at @param {import('./db.mjs').Board[]} boards @param {boolean} refused
 */
function homePage(at,boards,refused=false) {
 const t=wordsOf(at.language);
 const list=boards.length?`<ul class="boards">${boards.map(board=>`<li><a href="b/${escape(board.id)}" aria-label="${escape(t('openBoard',board.name))}"><bdi>${escape(board.name)}</bdi></a></li>`).join('')}</ul>`
  :`<p class="empty">${escape(t('noBoards'))}</p>`;
 const make=writes(at.role)?`<form class="make" method="post" action="boards"><label for="board-name">${escape(t('boardName'))}</label>`
  +`<input id="board-name" name="name" type="text" dir="auto" maxlength="200" required autocomplete="off">`
  +`<label for="board-visibility">${escape(t('visibility'))}</label><select id="board-visibility" name="visibility">`
  +['company','private','public'].map(one=>`<option value="${one}">${escape(t(visibilityWords[/** @type {'company'} */(one)]))}</option>`).join('')+'</select>'
  +`<button type="submit">${escape(t('makeBoard'))}</button>${refused?`<p class="error" role="alert">${escape(t('boardNameNeeded'))}</p>`:''}</form>`:'';
 return page(at,t('planBoards'),`<main class="home"><header><h1>${escape(t('planBoards'))}</h1></header>${make}${list}</main>`);
}
const visibilityWords=/** @type {const} */({private:'visibilityPrivate',company:'visibilityCompany',public:'visibilityPublic'});
/**
 * One board: its name, the person's role on it, its visibility and its people (public/app.js draws the Share dialog),
 * and its lists and Plan cards, which public/app.js draws from the API. Only its Members and Admins are offered changes.
 * @param {NonNullable<ReturnType<typeof cameThroughGate>>} at @param {import('./db.mjs').Access} board
 */
function boardPage(at,board,card,settings) {
 const t=wordsOf(at.language);
 const role=board.role?t('yourRole',t(roleWords[board.role])):t(at.role===visitor?'publicReadOnly':'notOnBoard');
 return page(at,board.name,`<main class="board${settings.colourBlind?' colour-blind':''}" id="board" data-board="${escape(board.id)}"${card?` data-card="${escape(card)}"`:''} data-person="${escape(at.person)}" data-role="${escape(board.role??'')}" data-member="${board.member}"`
  +` data-visibility="${escape(board.visibility)}" data-visitor="${at.role===visitor}">${at.role===visitor?'':`<a class="back" href="./">${escape(t('allBoards'))}</a>`}<header class="board-head">`
  +`<h1 id="board-name"><bdi>${escape(board.name)}</bdi></h1><p class="role" id="your-role">${escape(role)}</p><div class="board-tools" id="board-tools"></div>`
  +`<p class="live" id="live" data-live="${at.role===visitor?'off':'opening'}" data-open="${escape(t('live'))}" data-reconnecting="${escape(t('liveReconnecting'))}" data-closed="${escape(t('liveClosed'))}" aria-live="polite"></p></header>`
  +`<div class="canvas" id="canvas"></div></main>`,board.role==='admin'||board.role==='member');
}
/**
 * A private board's address opened by a Member of the Company who is not on it: nothing of the board is shown, and
 * they may ask its Admins to join.
 * @param {NonNullable<ReturnType<typeof cameThroughGate>>} at @param {{id:string,asked?:boolean}} board
 */
function privatePage(at,board) {
 const t=wordsOf(at.language);
 const ask=board.asked?`<p class="asked" role="status">${escape(t('askedToJoin'))}</p>`
  :`<form method="post" action="b/${escape(board.id)}/ask"><button type="submit">${escape(t('askToJoin'))}</button></form>`;
 return page(at,t('privateBoard'),`<main class="home closed"><a class="back" href="./">${escape(t('allBoards'))}</a><h1>${escape(t('privateBoard'))}</h1>`
  +`<p>${escape(t('privateBoardSaid'))}</p>${ask}</main>`);
}
/**
 * An invite link opened by a Member of the Company: the board it leads to and the role it gives them, and a button
 * that joins. @param {NonNullable<ReturnType<typeof cameThroughGate>>} at @param {string} token @param {{board:string,name:string,role:keyof typeof roleWords,member:boolean}} invitation
 */
function invitationPage(at,token,invitation) {
 const t=wordsOf(at.language);
 const act=invitation.member?`<a class="button" href="b/${escape(invitation.board)}">${escape(t('openBoard',invitation.name))}</a>`
  :`<form method="post" action="join/${escape(token)}"><button type="submit">${escape(t('joinBoard'))}</button></form>`;
 return page(at,invitation.name,`<main class="home closed"><a class="back" href="./">${escape(t('allBoards'))}</a><h1><bdi>${escape(invitation.name)}</bdi></h1>`
  +`<p>${escape(invitation.member?t('alreadyOnBoard'):t('invitedAs',t(roleWords[invitation.role])))}</p>${act}</main>`);
}

/** @param {import('node:http').ServerResponse} response */
const missing=response=>{ response.writeHead(404,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'}).end('Not found'); };
const pageHeaders={'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
/** @param {import('node:http').ServerResponse} response @param {number} status @param {unknown} body */
const json=(response,status,body)=>{ response.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}).end(body===undefined?undefined:JSON.stringify(body)); };

const largestBody=64*1024;
/**
 * The file gtmworks's gate stored for a request (#1375, contract.mjs fileHeaders), with the name the page sent it by;
 * null when the request carries none. @param {import('node:http').IncomingMessage} request
 */
function storedOf(request) {
 const id=request.headers[fileHeaders.stored], size=Number(request.headers[fileHeaders.size]), type=request.headers[fileHeaders.type];
 if(typeof id!=='string'||!uuid.test(id)||!Number.isSafeInteger(size)||size<0||typeof type!=='string') return null;
 let name='';
 try { name=decodeURIComponent(String(request.headers[uploadHeader]??'')); } catch { name=''; }
 return {stored:{id:id.toLowerCase(),size,type},name};
}
/**
 * How a file is answered (#1375): the gate sends it from storage in this answer's place. An image (not drawn as a page:
 * no SVG) or a PDF is shown in place; any other file is saved, never opened as a page of gtmworks's address.
 * @param {{name:string,type:string}} file @param {string} id @param {boolean} save
 */
function fileAnswer(file,id,save) {
 const inPlace=!save&&viewable(file.type);
 const named=encodeURIComponent(file.name).replace(/['()*]/g,mark=>`%${mark.charCodeAt(0).toString(16).toUpperCase()}`);
 return {[fileHeaders.send]:id,'Content-Type':inPlace?file.type:'application/octet-stream',
  'Content-Disposition':`${inPlace?'inline':'attachment'}; filename*=UTF-8''${named}`,
  'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',
  ...(file.type==='application/pdf'&&inPlace?{}:{'Content-Security-Policy':"sandbox; default-src 'none'; img-src 'self'"})};
}

/** A write's JSON body, at most 64 KiB, or a Refused. @param {import('node:http').IncomingMessage} request @returns {Promise<Record<string,unknown>>} */
function bodyOf(request) {
 return new Promise((resolve,reject)=>{
  if(!/^application\/json\b/i.test(String(request.headers['content-type']??''))) { request.resume(); reject(new Refused(415,'notJson')); return; }
  /** @type {Buffer[]} */
  const parts=[];
  let size=0;
  // Past the limit nothing more is kept and the 413 is answered at once; the rest of the body is read and dropped (Node
  // closes the connection after the answer if too much of it is left), so the caller gets the answer, not a reset.
  request.on('data',(/** @type {Buffer} */ part)=>{
   if(size>largestBody) return;
   size+=part.length;
   if(size>largestBody) { parts.length=0; reject(new Refused(413,'tooLarge')); } else parts.push(part);
  });
  request.on('end',()=>{
   if(size>largestBody) return;
   try { const body=JSON.parse(Buffer.concat(parts).toString('utf8')); if(body&&typeof body==='object'&&!Array.isArray(body)) resolve(body); else reject(new Refused(400,'notJson')); }
   catch { reject(new Refused(400,'notJson')); }
  });
  request.on('error',reject);
 });
}

// The board's API: a route by its method and its path, with the ids its path names. Who may make each change is the
// store's to say, from the person's role on the board (db.mjs, #1370): an Observer is refused every change (403), a
// Member changes lists and Plan cards, an Admin also the board's visibility, members, invite link and requests to join.
const id=`(${uuid.source.slice(1,-1)})`;
/** @typedef {ReturnType<typeof import('./db.mjs').boardStore>} BoardStore */
/** @typedef {import('./db.mjs').Asker} Asker */
/**
 * The open page a write came from, as it names itself (`x-plan-board-page`, a word it chose at random when it opened):
 * the page knows its own changes by it when they come back on its socket. @param {import('node:http').IncomingMessage} request
 */
const pageOf=request=>pageNamed(request.headers['x-plan-board-page']);
/** A page's name as it gives it, or nothing. @param {unknown} page */
const pageNamed=page=>typeof page==='string'&&/^[0-9a-f]{32}$/.test(page)?page:undefined;
// A Company Viewer is at most an Observer on every board: their every change is refused before the board is asked, but
// asking to join a board and leaving one, which a Viewer may (the last element, true).
/** @type {Array<[string,RegExp,(store:BoardStore,by:Asker,ids:string[],request:import('node:http').IncomingMessage)=>Promise<[number,unknown,Record<string,string>?]>,boolean?]>} */
const routes=[
 ['POST',/^\/api\/boards$/,async(store,by,_,request)=>{
  const body=await bodyOf(request);
  const name=boardName(body.name);
  if(!name) throw new Refused(400,'nameMissing');
  return [201,await store.make(by,name,body.visibility)];
 }],
 ['PATCH',new RegExp(`^/api/boards/${id}$`,'i'),async(store,by,[board],request)=>[200,await store.changeBoard(by,board,await bodyOf(request))]],
 ['GET',new RegExp(`^/api/boards/${id}/members$`,'i'),async(store,by,[board])=>[200,await store.members(by,board)]],
 ['GET',new RegExp(`^/api/boards/${id}/people$`,'i'),async(store,by,[board],request)=>
  [200,await store.invitable(by,board,new URL(request.url??'/','http://plan-board').searchParams.get('q')?.slice(0,320)??'')]],
 ['POST',new RegExp(`^/api/boards/${id}/members$`,'i'),async(store,by,[board],request)=>[201,await store.addMember(by,board,await bodyOf(request))]],
 ['PATCH',new RegExp(`^/api/boards/${id}/members/${id}$`,'i'),async(store,by,[board,person],request)=>[200,await store.changeMember(by,board,person,await bodyOf(request))]],
 ['DELETE',new RegExp(`^/api/boards/${id}/members/${id}$`,'i'),async(store,by,[board,person])=>[200,await store.removeMember(by,board,person)],true],
 ['PUT',new RegExp(`^/api/boards/${id}/link$`,'i'),async(store,by,[board],request)=>[200,await store.setLink(by,board,await bodyOf(request))]],
 ['DELETE',new RegExp(`^/api/boards/${id}/link$`,'i'),async(store,by,[board])=>[200,await store.deleteLink(by,board)]],
 ['POST',new RegExp(`^/api/boards/${id}/requests$`,'i'),async(store,by,[board])=>[201,await store.ask(by,board)],true],
 ['PUT',new RegExp(`^/api/boards/${id}/requests/${id}$`,'i'),async(store,by,[board,person],request)=>[200,await store.answer(by,board,person,await bodyOf(request))]],
 ['DELETE',new RegExp(`^/api/boards/${id}/requests/${id}$`,'i'),async(store,by,[board,person])=>[200,await store.answer(by,board,person,null)]],
 ['GET',new RegExp(`^/api/boards/${id}$`,'i'),async(store,by,[board])=>[200,await store.contents(by,board)]],
 ['GET',new RegExp(`^/api/boards/${id}/activity$`,'i'),async(store,by,[board],request)=>{
  const asked=new URL(request.url??'/','http://plan-board').searchParams;
  const before=Number(asked.get('before'));
  return [200,await store.activity(by,board,{before:Number.isSafeInteger(before)&&before>0?before:undefined})];
 }],
 ['POST',new RegExp(`^/api/boards/${id}/lists$`,'i'),async(store,by,[board],request)=>[201,await store.addList(by,board,await bodyOf(request))]],
 ['PATCH',new RegExp(`^/api/lists/${id}$`,'i'),async(store,by,[list],request)=>[200,await store.changeList(by,list,await bodyOf(request))]],
 ['POST',new RegExp(`^/api/lists/${id}/cards$`,'i'),async(store,by,[list],request)=>[201,await store.addCard(by,list,await bodyOf(request))]],
 // The list menu's acts on a whole list (#1380).
 ['POST',new RegExp(`^/api/lists/${id}/copy$`,'i'),async(store,by,[list],request)=>[201,await store.copyList(by,list,await bodyOf(request))]],
 ['POST',new RegExp(`^/api/lists/${id}/move-cards$`,'i'),async(store,by,[list],request)=>[200,await store.moveAllCards(by,list,await bodyOf(request))]],
 ['POST',new RegExp(`^/api/lists/${id}/sort$`,'i'),async(store,by,[list],request)=>[200,await store.sortCards(by,list,await bodyOf(request))]],
 ['POST',new RegExp(`^/api/lists/${id}/archive-cards$`,'i'),async(store,by,[list],request)=>[200,await store.archiveCards(by,list,await bodyOf(request))]],
 ['PATCH',new RegExp(`^/api/cards/${id}$`,'i'),async(store,by,[card],request)=>[200,await store.changeCard(by,card,await bodyOf(request))]],
 // The open card (#1372): its members, its labels and the board's, and the reminders that came due.
 ['POST',new RegExp(`^/api/cards/${id}/members$`,'i'),async(store,by,[card],request)=>[200,await store.addCardMember(by,card,await bodyOf(request))]],
 ['DELETE',new RegExp(`^/api/cards/${id}/members/${id}$`,'i'),async(store,by,[card,person])=>[200,await store.removeCardMember(by,card,person)]],
 ['POST',new RegExp(`^/api/cards/${id}/labels$`,'i'),async(store,by,[card],request)=>[200,await store.addCardLabel(by,card,await bodyOf(request))]],
 ['DELETE',new RegExp(`^/api/cards/${id}/labels/${id}$`,'i'),async(store,by,[card,label])=>[200,await store.removeCardLabel(by,card,label)]],
 ['GET',new RegExp(`^/api/cards/${id}/reminders$`,'i'),async(store,by,[card])=>[200,await store.reminders(by,card)]],
 ['POST',new RegExp(`^/api/boards/${id}/labels$`,'i'),async(store,by,[board],request)=>[201,await store.makeLabel(by,board,await bodyOf(request))]],
 ['PATCH',new RegExp(`^/api/labels/${id}$`,'i'),async(store,by,[label],request)=>[200,await store.changeLabel(by,label,await bodyOf(request))]],
 ['DELETE',new RegExp(`^/api/labels/${id}$`,'i'),async(store,by,[label])=>[200,await store.deleteLabel(by,label)]],
 // A Plan card's attachments, cover and stickers (#1375). A file comes as the file the gate stored for the request; a
 // link as JSON. A file deleted is named for the gate to delete from storage.
 ['POST',new RegExp(`^/api/cards/${id}/attachments$`,'i'),async(store,by,[card],request)=>{
  const file=storedOf(request);
  const cover=new URL(request.url??'/','http://plan-board').searchParams.get('cover')==='true';
  if(file) return [201,await store.attach(by,card,{stored:file.stored,name:file.name,cover})];
  const body=await bodyOf(request);
  return [201,await store.attach(by,card,{url:body.url,name:body.name})];
 }],
 ['PATCH',new RegExp(`^/api/attachments/${id}$`,'i'),async(store,by,[attachment],request)=>[200,await store.renameAttachment(by,attachment,await bodyOf(request))]],
 ['DELETE',new RegExp(`^/api/attachments/${id}$`,'i'),async(store,by,[attachment])=>{
  const {card,drop}=await store.deleteAttachment(by,attachment);
  return [200,card,drop.length?{[fileHeaders.drop]:drop.join(',')}:{}];
 }],
 ['PUT',new RegExp(`^/api/cards/${id}/cover$`,'i'),async(store,by,[card],request)=>[200,await store.setCover(by,card,await bodyOf(request))]],
 ['DELETE',new RegExp(`^/api/cards/${id}/cover$`,'i'),async(store,by,[card])=>[200,await store.setCover(by,card,null)]],
 ['POST',new RegExp(`^/api/cards/${id}/stickers$`,'i'),async(store,by,[card],request)=>[201,await store.placeSticker(by,card,await bodyOf(request))]],
 ['PATCH',new RegExp(`^/api/stickers/${id}$`,'i'),async(store,by,[sticker],request)=>[200,await store.moveSticker(by,sticker,await bodyOf(request))]],
 ['DELETE',new RegExp(`^/api/stickers/${id}$`,'i'),async(store,by,[sticker])=>[200,await store.removeSticker(by,sticker)]],
 // The stickers a person uploaded: theirs alone. A Viewer places no sticker, so uploads none.
 ['GET',/^\/api\/me\/stickers$/,async(store,by)=>[200,await store.myStickers(by)]],
 ['POST',/^\/api\/me\/stickers$/,async(store,by,_,request)=>[201,await store.uploadSticker(by,storedOf(request)?.stored??null)]],
 ['DELETE',new RegExp(`^/api/me/stickers/${id}$`,'i'),async(store,by,[sticker])=>{
  const {id:gone,drop}=await store.deleteSticker(by,sticker);
  return [200,{id:gone},{[fileHeaders.drop]:drop.join(',')}];
 }],
 // A person's own colour-blind mode: theirs alone, so a Viewer sets it too.
 ['PUT',/^\/api\/me\/settings$/,async(store,by,_,request)=>[200,await store.changeSettings(by,await bodyOf(request))],true],
];

/** A board's name as typed: its spaces folded, 1 to 200 characters, or null. @param {unknown} value */
export function boardName(value) {
 const name=typeof value==='string'?value.replace(/\s+/g,' ').trim():'';
 return name.length>=1&&name.length<=200?name:null;
}

/**
 * The Add-on's server: its pages, API and socket, for what came through gtmworks's gate with the install's key.
 * @param {{key:string,store:Pick<BoardStore,'boards'|'board'|'make'>&Partial<BoardStore>}} options
 */
export function planBoardServer({key,store}) {
 const largestForm=8*1024;
 /** A posted form's fields, or null when it is not a form or is too large. @param {import('node:http').IncomingMessage} request */
 async function formOf(request) {
  if(!String(request.headers['content-type']??'').startsWith('application/x-www-form-urlencoded')) return null;
  let size=0; const parts=[];
  for await (const part of request) { size+=part.length; if(size>largestForm) return null; parts.push(part); }
  return new URLSearchParams(Buffer.concat(parts).toString('utf8'));
 }

 /** The person's own choices, colour-blind mode, as the board page starts with them. @param {NonNullable<ReturnType<typeof cameThroughGate>>} at */
 const settingsOf=async at=>at.person&&store.settings?await store.settings({person:at.person,company:at.company,role:at.role}):{colourBlind:false};
 /** @param {import('node:http').IncomingMessage} request @param {import('node:http').ServerResponse} response */
 async function answer(request,response) {
  const at=cameThroughGate(request.headers,key);
  if(!at) return missing(response);
  const path=new URL(request.url??'/','http://plan-board').pathname;
  const reading=request.method==='GET'||request.method==='HEAD';
  // A visitor reaches a public board's page and its read alone (contract.mjs); the gate passes them for nothing else.
  if(at.role===visitor&&(!reading||!visitorPath.test(path))) return missing(response);
  /** @type {Asker} */
  const by={person:at.person,company:at.company,role:at.role};
  const send=(/** @type {string} */ html,status=200)=>response.writeHead(status,pageHeaders).end(request.method==='HEAD'?undefined:html);
  const seeOther=(/** @type {string} */ to)=>response.writeHead(303,{Location:`${at.prefix}/${to}`,'Cache-Control':'no-store'}).end();
  if(reading&&path==='/') return send(homePage(at,await store.boards(by)));
  const opened=reading&&/^\/b\/([^/]+)$/.exec(path);
  if(opened) {
   const board=await store.board(by,opened[1]);
   // A visitor gets the missing page for anything but a public board, as for any other address.
   if(!board||(at.role===visitor&&!board.reads)) return missing(response);
   return send(board.reads?boardPage(at,board,null,await settingsOf(at)):privatePage(at,board));
  }
  // A Plan card's own address (#1372): its board, with the card open on it, for anyone who reads the board.
  const card=reading&&/^\/c\/([^/]+)$/.exec(path);
  if(card) {
   const board=await store.cardBoard?.(by,card[1]);
   if(!board||(at.role===visitor&&!board.reads)) return missing(response);
   return send(board.reads?boardPage(at,board,card[1].toLowerCase(),await settingsOf(at)):privatePage(at,board));
  }
  // A Member of the Company asks to join a private board from its address.
  const asking=request.method==='POST'&&/^\/b\/([^/]+)\/ask$/.exec(path);
  if(asking&&store.ask) {
   try { await store.ask(by,asking[1]); }
   catch(error) { if(!(error instanceof Refused)) throw error; if(error.status===404) return missing(response); }
   return seeOther(`b/${asking[1].toLowerCase()}`);
  }
  // An invite link: what it leads to, and joining by it.
  const invited=/^\/join\/([A-Za-z0-9_-]{32,})$/.exec(path);
  if(invited&&store.invitation&&store.join) {
   try {
    if(reading) return send(invitationPage(at,invited[1],await store.invitation(by,invited[1])));
    if(request.method==='POST') return seeOther(`b/${(await store.join(by,invited[1])).board}`);
   } catch(error) { if(error instanceof Refused&&error.status===404) return missing(response); throw error; }
  }
  // A new board: made by its name, then opened at its own address. A Viewer makes none.
  if(request.method==='POST'&&path==='/boards') {
   if(!writes(at.role)) return missing(response);
   const form=await formOf(request);
   const name=boardName(form?.get('name'));
   if(!name) return response.writeHead(400,pageHeaders).end(homePage(at,await store.boards(by),true));
   const board=await store.make(by,name,form?.get('visibility')??undefined);
   return seeOther(`b/${board.id}`);
  }
  // Who the gate said the person is, and the Company's boards: the API every later route of the board reads people from.
  if(reading&&path==='/api/me') return response.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({person:at.person,company:at.company,role:at.role,language:at.language,version}));
  if(reading&&path==='/api/boards') return response.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(await store.boards(by)));
  // A file (#1375): read by whoever may read it (db.mjs fileOf), and sent by the gate from storage in this answer's
  // place; `?download` saves it rather than showing it.
  const fileAsked=reading&&new RegExp(`^/api/files/${id}$`,'i').exec(path);
  if(fileAsked&&store.fileOf) {
   try {
    const file=await store.fileOf(by,fileAsked[1]);
    const save=new URL(request.url??'/','http://plan-board').searchParams.has('download');
    return response.writeHead(200,fileAnswer(file,fileAsked[1].toLowerCase(),save)).end();
   } catch(error) {
    if(!(error instanceof Refused)) throw error;
    return at.role===visitor?missing(response):json(response,error.status,{error:error.reason});
   }
  }
  for(const [method,pattern,route,viewerMay] of routes) {
   const matched=pattern.exec(path);
   // A HEAD is answered as its GET is, with no body.
   if(!matched||method!==(request.method==='HEAD'?'GET':request.method)) continue;
   if(method!=='GET'&&!viewerMay&&!writes(at.role)) { request.resume(); return json(response,403,{error:'readOnly'}); }
   try {
    const [status,body,headers]=await route(/** @type {BoardStore} */(store),{...by,page:pageOf(request)},matched.slice(1).map(one=>one.toLowerCase()),request);
    for(const [name,value] of Object.entries(headers??{})) response.setHeader(name,value);
    return json(response,status,request.method==='HEAD'?undefined:body);
   } catch(error) {
    if(error instanceof Refused) {
     request.resume();
     // A visitor is told nothing of why: what they may not read is the missing page, as the gate's own.
     if(at.role===visitor) return missing(response);
     return json(response,error.status,{error:error.reason});
    }
    throw error;
   }
  }
  const file=reading?files[path]:undefined;
  if(file) return response.writeHead(200,{'Content-Type':file.type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}).end(request.method==='HEAD'?undefined:file.body);
  missing(response);
 }
 const server=createServer((request,response)=>{
  answer(request,response).catch(error=>{
   console.error(error);
   if(!response.headersSent) response.writeHead(503,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'});
   response.end('Unavailable');
  });
 });

 // The board's live socket, /live?board=<id>&page=<the page's name>: open while gtmworks's gate lets it be (it closes it
 // when the person's Role, membership or session ends). It says hello, then carries every change anyone makes to the
 // board, each once it is written and in the board's activity (db.mjs `watch`, #1369): its activity entry, whether it
 // came from this same page, and where the neighbours the store spread out stand now. A page that opens it reads the board after the hello, so it holds the board
 // up to a change and takes every later one from here. /live alone, with no board, says hello and nothing more.
 // A WebSocket of the RFC 6455 shape, written here so the Add-on's image needs nothing beyond Node.
 /** @param {number} opcode @param {Buffer} payload */
 function frame(opcode,payload) {
  const length=payload.length;
  const head=length<126?Buffer.from([0x80|opcode,length]):length<65536?Buffer.from([0x80|opcode,126,length>>8,length&255]):Buffer.concat([Buffer.from([0x80|opcode,127]),(()=>{ const size=Buffer.alloc(8); size.writeBigUInt64BE(BigInt(length)); return size; })()]);
  return Buffer.concat([head,payload]);
 }
 const largestFrame=64*1024;
 // Changes that may narrow who reads a board or what they may do on it (its Admins alone are told of what adminsAlone names).
 const narrowing=new Set(['board.visibility','member.role','member.removed','member.left']);
 // A page that stopped reading is closed once this much waits for it, so it holds no more of the Add-on's memory; the
 // page opens another socket and reads the board again.
 const largestBehind=1024*1024;
 // A beat every few seconds, so a page whose connection went silent knows it and opens another.
 const beatEvery=15000;
 /** @param {import('node:stream').Duplex} socket @param {number} status */
 const refuse=(socket,status)=>{ socket.end(`HTTP/1.1 ${status} ${status===404?'Not Found':'Service Unavailable'}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); };
 server.on('upgrade',(request,socket)=>{
  socket.on('error',()=>{});
  // An upgraded socket is half-open once its peer stops sending: when gtmworks's gate closes it, this side closes too.
  socket.on('end',()=>socket.end());
  const at=cameThroughGate(request.headers,key);
  const asked=new URL(request.url??'/','http://plan-board');
  const offered=request.headers['sec-websocket-key'];
  // A visitor reads a public board without its socket: what they see is the board as it was when they opened it.
  if(!at||at.role===visitor||asked.pathname!=='/live'||typeof offered!=='string'||String(request.headers.upgrade).toLowerCase()!=='websocket') return refuse(socket,404);
  const boardAsked=asked.searchParams.get('board'), ownPage=pageNamed(asked.searchParams.get('page'));
  void (async()=>{
   // A board's socket opens for a board of the person's Company that they read (#1370) alone.
   const by={person:at.person,company:at.company,role:at.role};
   const board=boardAsked===null?null:uuid.test(boardAsked)?await store.board(by,boardAsked):null;
   if(boardAsked!==null&&!board?.reads) return refuse(socket,404);
   if(socket.destroyed) return;
   const accept=createHash('sha1').update(`${offered}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
   socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
   // A socket that would fall more than `largestBehind` behind is closed: its page opens another and reads the board.
   const send=(/** @type {unknown} */ message)=>{
    if(socket.destroyed) return;
    const framed=frame(1,Buffer.from(JSON.stringify(message)));
    if(socket.writableLength+framed.length>largestBehind) { socket.destroy(); return; }
    socket.write(framed);
   };
   // Watched before the hello, so no change made after it is missed; one that may have been (a commit whose answer was
   // lost) closes the socket, so its page reads the board again.
   // The board's invite link and its requests to join are its Admins' alone (#1370), so is each change of them. A change
   // that may narrow who reads the board, or what they may do on it, closes the socket once it is sent: the page opens
   // another, and is let in, and told its role, as it is now.
   const unwatch=board?/** @type {BoardStore} */(store).watch(board.id,{
    change:({entry,page,spreadOut})=>{
     if(adminsAlone.includes(entry.kind)&&board.role!=='admin') return;
     send({kind:'change',id:entry.id,own:Boolean(ownPage)&&page===ownPage,entry,...(spreadOut?{spreadOut}:{})});
     if(narrowing.has(entry.kind)&&!socket.destroyed) socket.end(frame(8,Buffer.from([0x03,0xe8])));
    },
    lost:()=>socket.destroy(),
   }):()=>{};
   const beat=board?setInterval(()=>send({kind:'beat'}),beatEvery):null;
   socket.once('close',()=>{ unwatch(); if(beat) clearInterval(beat); });
   // A board's hello says how often it beats, so the page knows how long a silence means the connection is gone.
   // It says the person's role on the board too, for a page drawn for another to stop offering what they may not do.
   send(board?{kind:'hello',role:at.role,boardRole:board.role,beat:beatEvery}:{kind:'hello',role:at.role});
   // The browser's frames (addons/plan-board/frames.mjs): a close is answered and ends the socket, a ping is answered;
   // nothing else is read. A frame larger than `largestFrame` closes the socket with 1009 (too big).
   const reader=frameReader(largestFrame);
   socket.on('data',chunk=>{
    const {frames,tooBig}=reader.read(chunk);
    for(const {opcode,payload} of frames) {
     if(opcode===8) { socket.removeAllListeners('data'); socket.end(frame(8,payload.subarray(0,2))); return; }
     if(opcode===9&&socket.writableLength<=largestBehind) socket.write(frame(10,payload));
    }
    if(tooBig) { socket.removeAllListeners('data'); socket.end(frame(8,Buffer.from([0x03,0xf1]))); }
   });
  })().catch(error=>{ console.error(error); if(!socket.destroyed) refuse(socket,503); });
 });
 return server;
}
