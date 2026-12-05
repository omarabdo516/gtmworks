import { Readable } from 'node:stream';
import { createClient } from '@supabase/supabase-js';
import { supabaseSettings } from './supabase-settings.mjs';
import { crossSiteWrite, isAddressHeader } from './app-origin.mjs';
import { personOf, sessionOf } from './cookie-session.mjs';
import { routePermission } from './route-permissions.mjs';
import { rawStatus } from './raw-http.mjs';
import { heldSockets, roleStillOpen } from './held-sockets.mjs';
import { joinedSocket } from './joined-socket.mjs';
import { roleAtLeast } from './member-roles.mjs';
import { fileHeaders, gateHeaders, isGateKey, largestFile, uploadHeader, uploadPath, visitor, visitorPath } from '../addons/plan-board/contract.mjs';
import { dropFiles, readFile, storeFile } from './plan-board-files.mjs';

// The Plan board Add-on's gate (#1366, spec #1365, ADR 0045 item 1). The Add-on is a container of its own on the
// install's network with no published port (addons/plan-board); people reach it only here, under their Company's
// address, behind gtmworks's sign-in, as the Owner's Engine dashboard is reached (lib/engine-dashboard.mjs).
//
// - gtmworks draws its own frame at /c/<slug>/plan/<page> (app/c/[slug]/plan) and the Add-on's page inside it, served
//   from /c/<slug>/plan/addon/<page>. Every request and every socket upgrade under that path is asked about: the person
//   is signed in and an active Member of the Company the path names, by the route-to-permission table's entry for the
//   Add-on's route (lib/route-permissions.mjs), read from the database on each request. Anything else is the missing
//   page, the same answer as for a Company that does not exist (ADR 0004): signed out, another Company's Member, an
//   install that runs no Add-on, a Company it is not on for. An install that runs it while it does not answer gets 503,
//   as the Engine's dashboard does.
// - What goes to the Add-on is the browser's request without gtmworks's cookie, any authorization, any address a client
//   claims or any value of the gate's own a client wrote; the gate adds its key and who the person is, the Company and
//   their Role, their language and their light or dark (addons/plan-board/contract.mjs). What comes back carries no
//   cookie of the Add-on's.
// - Its sockets are carried by gtmworks's own web server (scripts/web-server.mjs, ADR 0029) and held while the person is
//   what the Add-on was told (lib/held-sockets.mjs): within five seconds of their Role changing either way, their
//   membership ending or their session ending, every one of them on that Company is closed; a new one is refused, or,
//   for a Role changed, opened with the new Role.
//
// - A public board is read by anyone with its address (#1370): a read the gate would answer with the missing page (signed
//   out, or no Member of the Company) of a board's page, its read or the page's files is passed on as a visitor's, with
//   no person, when the Add-on is on for the Company (public.plan_board_visited). The Add-on serves a visitor a public
//   board alone, read only, and the missing page for anything else. A visitor has no socket. A Member the route table
//   refuses is passed on so too: they get no more than anyone signed out.
//
// The install names where the Add-on answers (PLAN_BOARD_ADDRESS, the container's name on the install's network) and
// the key it and gtmworks's web server alone hold (PLAN_BOARD_KEY). A Company reaches it only while it is on for that
// Company (#1367): an Administrator installed it from the Add-ons page, the updater has it running on the install, and
// nobody removed it since (public.addons_on). Removing it closes every open socket of that Company within five seconds.
//
// - The Plan board's files (#1375): the gate holds the storage key, the Add-on reaches its own schema alone. A file a page
//   sends is stored in the Company's folder before the Add-on is asked, and deleted again when the Add-on refuses it; a
//   file the Add-on answers with is sent from the Company's folder; files the Add-on says it deleted are deleted there
//   (addons/plan-board/contract.mjs, fileHeaders; lib/plan-board-files.mjs). The gate only ever reaches the folder of the
//   Company it let the person in for.

/** The Add-on's route file, its entry in the route-to-permission table (lib/route-permissions.mjs). */
const addonRouteFile='app/c/[slug]/plan/addon/[[...path]]/route.ts';
/** The path a Company's Add-on is served under. @param {string} slug */
export const planBoardPrefix=slug=>`/c/${slug}/plan/addon`;
/** The Company whose Add-on a path is under, if any. @param {string|null|undefined} pathname */
export const planBoardSlug=pathname=>/^\/c\/([a-z0-9-]+)\/plan\/addon(?:\/|$)/.exec(pathname??'')?.[1]??null;

/** Where the install runs the Add-on and its gate key, or null when it runs none. @returns {{origin:string,key:string}|null} */
function planBoardAt(env=process.env) {
 const address=env.PLAN_BOARD_ADDRESS?.trim(), key=env.PLAN_BOARD_KEY?.trim();
 if(!address||!isGateKey(key)) return null;
 try { const url=new URL(address); return url.protocol==='http:'&&url.pathname==='/'&&!url.search?{origin:url.origin,key:/** @type {string} */(key)}:null; } catch { return null; }
}
/** Whether this install can run the Add-on: it names where it answers and holds its gate key. */
export const planBoardRuns=()=>planBoardAt()!==null;
/** The Add-on's key in the catalogue (lib/addons.mjs). */
const addonKey='plan-board';
/**
 * Whether the Add-on is on for a Company, asked with the person's own client, which answers for an active Member only.
 * @param {any} db @param {string} company
 */
export async function planBoardOn(db,company) {
 const {data,error}=await db.rpc('addons_on',{c:company});
 return !error&&Array.isArray(data)&&data.includes(addonKey);
}

const missingPage=()=>new Response('Not found',{status:404,headers:{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'}});
const tooLarge=()=>new Response(JSON.stringify({error:'fileTooLarge'}),{status:413,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}});

// What a request may carry on to the Add-on: none of gtmworks's credentials, no address (the Host among them,
// lib/app-origin.mjs), none of the connection's own hop-by-hop headers, none of Next's own and none of the gate's, which
// the gate writes itself.
const dropped=new Set(['cookie','authorization','connection','keep-alive','proxy-authorization','proxy-connection','te','trailer','transfer-encoding','content-length','accept-encoding','rsc','upgrade','sec-websocket-extensions']);
const gateOwn=new Set(Object.values(gateHeaders));
/** @param {Iterable<[string,string]>} entries @returns {Record<string,string>} */
function addonBound(entries) {
 /** @type {Record<string,string>} */
 const kept={};
 for(const [raw,value] of entries) {
  const name=raw.toLowerCase();
  if(dropped.has(name)||gateOwn.has(name)||name.startsWith('x-gtmworks-')||isAddressHeader(name)||name.startsWith('x-middleware-')||name.startsWith('next-')) continue;
  kept[name]=value;
 }
 return kept;
}
const droppedBack=new Set(['set-cookie','connection','keep-alive','transfer-encoding','proxy-authenticate','trailer',fileHeaders.send,fileHeaders.drop]);

/**
 * The person's way in: the Company the path names, their Role there, their language and theme, when they are an
 * active Member and the install runs the Add-on; null for the missing page.
 * @param {any} db the person's own client
 * @param {{slug:string|null,person:string|null|undefined,allowed:(company:string)=>Promise<'allowed'|'refused'|'failed'>}} asked
 */
async function admitted(db,{slug,person,allowed}) {
 if(!slug||!person||!planBoardRuns()) return null;
 const {data:company}=await db.from('companies').select('id,slug').eq('slug',slug).maybeSingle();
 if(!company||await allowed(company.id)!=='allowed'||!await planBoardOn(db,company.id)) return null;
 const [{data:member},{data:own}]=await Promise.all([
  db.from('members').select('role').eq('company_id',company.id).eq('person_id',person).is('removed_at',null).maybeSingle(),
  db.from('people').select('language,theme').eq('id',person).maybeSingle(),
 ]);
 if(!member?.role) return null;
 return {company:/** @type {{id:string,slug:string}} */(company),role:String(member.role),language:own?.language==='ar'?'ar':'en',theme:['light','dark'].includes(own?.theme)?own.theme:'device'};
}
// The server's own client, made on first use, for the one question no browser may ask (public.plan_board_visited);
// none while the server has no key (a unit test), and then no visitor is let in. The address is read at run time, as
// lib/company-engine.mjs reads it.
let service;
const serviceDb=()=>{
 if(service) return service;
 const url=supabaseSettings().url, key=process.env.SUPABASE_SERVICE_ROLE_KEY;
 service=url&&key?createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}}):undefined;
 return service??null;
};
/**
 * A visitor's way in to a public board's read (#1370): the Company the path names when the Add-on is on for it, in the
 * person's language when they are signed in, as a visitor; null for the missing page.
 * @param {any} db the person's own client, or a signed-out one @param {{slug:string|null,person:string|null|undefined,path:string,method:string}} asked
 */
async function visiting(db,{slug,person,path,method}) {
 if(!slug||!planBoardRuns()||(method!=='GET'&&method!=='HEAD')||!visitorPath.test(path)) return null;
 const server=serviceDb();
 const {data:company,error}=server?await server.rpc('plan_board_visited',{s:slug}):{data:null,error:null};
 if(error||typeof company!=='string') return null;
 const {data:own}=person?await db.from('people').select('language,theme').eq('id',person).maybeSingle():{data:null};
 return {company:{id:company,slug},role:visitor,language:own?.language==='ar'?'ar':'en',theme:['light','dark'].includes(own?.theme)?own.theme:'device'};
}
/** The gate's own headers for one person's request. @param {string} person @param {NonNullable<Awaited<ReturnType<typeof admitted>>>} at @param {string} key */
const gateWritten=(person,at,key)=>({[gateHeaders.key]:key,[gateHeaders.person]:person,[gateHeaders.company]:at.company.id,[gateHeaders.role]:at.role,
 [gateHeaders.language]:at.language,[gateHeaders.theme]:at.theme,[gateHeaders.prefix]:planBoardPrefix(at.company.slug)});
/**
 * Whether a board of a Company is public (#1370), asked of the Add-on as a visitor would ask for it: gtmworks's frame
 * shows it to someone who is no Member of the Company, signed in or not, and otherwise sends them to sign in or answers
 * the missing page, as for any other address of the Plan board (app/c/[slug]/plan).
 * @param {any} db a client of the person, or a signed-out one @param {string} slug @param {string} board
 */
export async function planBoardPublic(db,slug,board) {
 const addon=planBoardAt();
 const path=`/api/boards/${board}`;
 const at=addon?await visiting(db,{slug,person:null,path,method:'GET'}):null;
 if(!addon||!at) return false;
 try {
  const answer=await fetch(new URL(path,addon.origin),{headers:gateWritten('',at,addon.key),redirect:'manual',signal:AbortSignal.timeout(10000)});
  await answer.body?.cancel();
  return answer.status===200;
 } catch { return false; }
}
/** The Add-on's address for a path under the prefix, or null for one that names another address. @param {string} origin @param {string} path */
function addonUrl(origin,path) {
 if(!path.startsWith('/')||path.startsWith('//')||path.includes('\\')) return null;
 try { const url=new URL(path,origin); return url.origin===origin?url:null; } catch { return null; }
}

/**
 * One HTTP request of the Add-on, answered: the Add-on's answer, or the missing page. The route handler names the path
 * asked, the person and its own check of the table.
 * @param {Request} request
 * @param {{db:any,person:string|null|undefined,slug:string|null,pathname:string,search:string,allowed:(company:string)=>Promise<'allowed'|'refused'|'failed'>}} asked
 */
export async function planBoardAnswer(request,{db,person,slug,pathname,search,allowed}) {
 if(request.method!=='GET'&&request.method!=='HEAD'&&crossSiteWrite(request.headers)) return missingPage();
 const member=await admitted(db,{slug,person,allowed});
 const at=member&&person?member:slug?await visiting(db,{slug,person,path:pathname.slice(planBoardPrefix(slug).length)||'/',method:request.method}):null;
 const addon=planBoardAt();
 if(!at||!addon) return missingPage();
 const url=addonUrl(addon.origin,`${pathname.slice(planBoardPrefix(at.company.slug).length)||'/'}${search}`);
 if(!url) return missingPage();
 // A file a page sends (#1375) is stored in the Company's folder first, and passed on as its id, size and type alone.
 /** @type {{id:string,size:number,type:string}|null} */
 let stored=null;
 if(request.method==='POST'&&request.headers.has(uploadHeader)&&at.role!==visitor) {
  // Only where the Add-on takes a file, and never from a Company Viewer, who changes nothing: what it would refuse is not
  // kept even for a moment. (A board's Observer is the Add-on's to refuse; the gate then deletes the file again.)
  const where=pathname.slice(planBoardPrefix(at.company.slug).length);
  if(!uploadPath.test(where)) return Response.json({error:'noFileHere'},{status:400,headers:{'Cache-Control':'no-store'}});
  if(!roleAtLeast(at.role,'contributor')) return Response.json({error:'readOnly'},{status:403,headers:{'Cache-Control':'no-store'}});
  const declared=Number(request.headers.get('content-length'));
  if(declared>largestFile) return tooLarge();
  const kept=await storeFile(at.company.id,request.body,request.headers.get('content-type'));
  if(!kept) return new Response('Service unavailable',{status:503,headers:{'Cache-Control':'no-store'}});
  if('tooLarge' in kept) return tooLarge();
  stored=kept;
 }
 // A body is streamed on as it comes, never held whole by the web server; one the browser declared the length of keeps it.
 const body=request.method==='GET'||request.method==='HEAD'||stored?null:request.body;
 const length=body?request.headers.get('content-length'):stored?'0':null;
 const {request:send}=await import('node:http');
 /** @type {import('node:http').IncomingMessage} */
 let answer;
 try {
  answer=await new Promise((resolve,reject)=>{
   const headers={...addonBound(request.headers),...gateWritten(at.role===visitor?'':/** @type {string} */(person),at,addon.key),...(length&&/^\d+$/.test(length)?{'content-length':length}:{}),
    ...(stored?{[fileHeaders.stored]:stored.id,[fileHeaders.size]:String(stored.size),[fileHeaders.type]:stored.type}:{})};
   const outgoing=send(url,{method:request.method,headers});
   outgoing.setTimeout(30000,()=>outgoing.destroy(new Error('timed out')));
   outgoing.on('response',got=>{ outgoing.setTimeout(0); resolve(got); });
   outgoing.on('error',reject);
   if(body) Readable.fromWeb(/** @type {import('node:stream/web').ReadableStream} */(body)).on('error',error=>outgoing.destroy(error)).pipe(outgoing);
   else outgoing.end();
  });
 } catch {
  if(stored) void dropFiles(at.company.id,[stored.id]);
  return new Response('Service unavailable',{status:503,headers:{'Cache-Control':'no-store'}});
 }
 const back=new Headers();
 for(let index=0;index<answer.rawHeaders.length;index+=2) if(!droppedBack.has(answer.rawHeaders[index].toLowerCase())) back.append(answer.rawHeaders[index],answer.rawHeaders[index+1]);
 const status=answer.statusCode??502;
 // The file the page sent, refused by the Add-on, goes again; the files the Add-on deleted the rows of go from storage.
 if(stored&&(status<200||status>299)) void dropFiles(at.company.id,[stored.id]);
 const dropped=String(answer.headers[fileHeaders.drop]??'').split(',').map(one=>one.trim()).filter(Boolean);
 if(dropped.length&&status>=200&&status<300) void dropFiles(at.company.id,dropped);
 // An answer that names a file is that file, from the Company's folder, with the type and disposition the Add-on wrote.
 const sent=answer.headers[fileHeaders.send];
 if(typeof sent==='string'&&status===200) {
  answer.resume();
  const file=await readFile(at.company.id,sent);
  if(!file) return missingPage();
  back.delete('content-length');
  const size=file.headers.get('content-length');
  if(size&&/^\d+$/.test(size)) back.set('content-length',size);
  if(request.method==='HEAD') { await file.body?.cancel(); return new Response(null,{status,headers:back}); }
  return new Response(file.body,{status,headers:back});
 }
 if(request.method==='HEAD'||[204,304].includes(status)) { answer.resume(); return new Response(null,{status,headers:back}); }
 return new Response(/** @type {ReadableStream} */(Readable.toWeb(answer)),{status,headers:back});
}

/**
 * The web server's Add-on sockets: an upgrade under a Company's Add-on path is asked about as a request is, from the
 * session cookie it came with, and joined to the Add-on's socket when the person may open it; anything else gets the
 * missing page's status. Each is held while the person's right lasts (lib/held-sockets.mjs). Returns the handler the web
 * server gives each such upgrade.
 */
export function planBoardSockets() {
 // Held with the Role the Add-on was told: any change of it closes the socket (#1366), and so does the Add-on turned off
 // for the Company (#1367).
 const join=heldSockets(roleStillOpen(addonRouteFile,planBoardOn));
 /** @param {import('node:stream').Duplex} socket @param {number} [status] */
 const refuse=(socket,status=404)=>{ socket.end(rawStatus(status)); };
 /** @param {import('node:http').IncomingMessage} request @param {import('node:stream').Duplex} socket @param {Buffer} head @param {URL} asked */
 return async(request,socket,head,asked)=>{
  socket.on('error',()=>{});
  try {
   const headers=new Headers(Object.entries(request.headers).flatMap(([name,value])=>typeof value==='string'?[[name,value]]:[]));
   if(crossSiteWrite(headers)) return refuse(socket);
   const signedIn=await sessionOf(request.headers.cookie??'');
   const signer=signedIn?await personOf(signedIn.token):null;
   if(!signedIn||!signer) return refuse(socket);
   const at=await admitted(signer.db,{slug:planBoardSlug(asked.pathname),person:signer.person,allowed:company=>routePermission(signer.db,addonRouteFile,'GET',company,signer.person)});
   const addon=planBoardAt();
   if(!at||!addon) return refuse(socket);
   const url=addonUrl(addon.origin,`${asked.pathname.slice(planBoardPrefix(at.company.slug).length)||'/'}${asked.search}`);
   if(!url) return refuse(socket);
   // Kept from before the Add-on is asked, so a change made while it answers still closes it.
   const joined=join(signedIn,at.company.id,socket,at.role);
   /** @type {import('node:stream').Duplex|null} */
   let far=null;
   try { far=await joinedSocket(url,{...addonBound(headers),...gateWritten(signer.person,at,addon.key),connection:'Upgrade',upgrade:headers.get('upgrade')??'websocket'},socket,head); }
   finally { joined(far); }
  } catch { if(!socket.destroyed) refuse(socket); }
 };
}

