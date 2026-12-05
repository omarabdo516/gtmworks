import { createHash, timingSafeEqual } from 'node:crypto';

// What gtmworks's gate tells the Plan board Add-on, and how the Add-on knows a request came through it (ADR 0045 item 1,
// #1366). gtmworks's web server (lib/plan-board-gate.mjs) asks who the person is and whether they are a Member of the
// Company the address names, then passes the request on with these headers; the Add-on trusts nothing else. The gate's
// key is the install's secret (PLAN_BOARD_KEY, lib/install-env.mjs), held by gtmworks's web server and the Add-on alone:
// a request that does not carry it, whatever else it says, did not come through the gate and gets the missing page.
// This file is the one place both sides read the contract from; it imports nothing beyond Node's own modules, as the
// Add-on's image has nothing else.

/** The headers the gate writes, each by its lower-case name. */
export const gateHeaders=Object.freeze({
 key:'x-gtmworks-gate',
 person:'x-gtmworks-person',
 company:'x-gtmworks-company',
 role:'x-gtmworks-role',
 language:'x-gtmworks-language',
 theme:'x-gtmworks-theme',
 // The path the Add-on is served under, so its links and its socket stay behind the gate.
 prefix:'x-forwarded-prefix',
});
/** A Member's Role in the Company, from the weakest (lib/member-roles.mjs). */
const roles=Object.freeze(['viewer','contributor','manager','owner']);
/**
 * A visitor's standing: someone who is no Member of the Company (signed out, or of another Company) opening a public
 * board by its address (#1370). The gate passes them with no person, and only for the paths `visitorPath` names; the
 * Add-on serves them a public board's page and its read alone.
 */
export const visitor='visitor';
/**
 * The activity a board's Admins alone are told of (#1370): its invite links and the requests to join it. Its other readers
 * read the rest of its activity, on its socket and in its activity read alike.
 */
export const adminsAlone=Object.freeze(['link.made','link.deleted','join.asked','join.declined']);
const themes=new Set(['light','dark','device']);
/** An id as Postgres writes a uuid. */
export const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * The Add-on's paths a visitor may be passed on for: a board's page, its read, the page's own files, gtmworks's own
 * stickers (#1375), and a file of a public board (an attachment, a cover or a person's sticker on it, #1375).
 */
export const visitorPath=new RegExp(`^/(?:b/${uuid.source.slice(1,-1)}|api/boards/${uuid.source.slice(1,-1)}|api/files/${uuid.source.slice(1,-1)}|app\\.js|app\\.css|tokens\\.css|stickers/[a-z-]+\\.svg)$`,'i');

// The Plan board's files (#1375, spec #1365 stories 45 to 47): attachments, uploaded covers and uploaded stickers, kept in
// the install's storage under their Company, never in the Engine. gtmworks's gate holds the storage key and does every
// read and write of a file; the Add-on keeps who may read each and tells the gate, by these headers, what to do. The Add-on
// reaches its own schema alone.
//
// - A page sends a file as the body of a POST, its name in `uploadHeader` (URI-encoded) and its type as the request's
//   type. The gate stores it in the Company's folder under a new id, at most `largestFile`, then passes the request on
//   with no body and the file's id, size and type in `fileHeaders`; when the Add-on refuses it (any answer but 2xx), the
//   gate deletes the file again.
// - An answer of the Add-on that names a file in `fileHeaders.send` is that file: the gate sends it from the Company's
//   folder in the answer's place, with the type and disposition the Add-on wrote.
// - An answer that names files in `fileHeaders.drop` (ids, comma-separated) has deleted their rows: the gate deletes the
//   files from the Company's folder.
/** The header a page names the file it sends in. */
export const uploadHeader='x-plan-board-upload';
/**
 * The paths a file is sent to: a card's attachments and a person's own stickers. The gate stores a file sent anywhere
 * else for no one, so it refuses it before keeping anything.
 */
export const uploadPath=new RegExp(`^/api/(?:cards/${uuid.source.slice(1,-1)}/attachments|me/stickers)$`,'i');
/** The gate's headers about files: on a request it passes on (`stored`, `size`, `type`), and on an answer (`send`, `drop`). */
export const fileHeaders=Object.freeze({
 stored:'x-gtmworks-file',
 size:'x-gtmworks-file-size',
 type:'x-gtmworks-file-type',
 send:'x-plan-board-send-file',
 drop:'x-plan-board-drop-files',
});
/** The largest file a page may send: 10 MiB, as the bucket holds (supabase/migrations/20270617013750_plan_board_files.sql). */
export const largestFile=10*1024*1024;
/** The storage bucket the Plan board's files are kept in, each in its Company's folder. */
export const fileBucket='plan-board';
// The address the gate serves the Add-on under: a Company's, /c/<slug>/plan/addon.
const prefixPattern=/^\/c\/[a-z0-9-]+\/plan\/addon$/;

/** Whether a gate key is long enough to be the install's secret. @param {string|undefined} key */
export const isGateKey=key=>typeof key==='string'&&/^[0-9a-f]{64}$/.test(key);

/** @param {string} a @param {string} b */
const sameKey=(a,b)=>timingSafeEqual(createHash('sha256').update(a).digest(),createHash('sha256').update(b).digest());

/**
 * The person a request came through the gate for, or null when it did not come through the gate: no key or another
 * key, or any of the gate's values missing or malformed.
 * @param {Record<string,string|string[]|undefined>} headers Node's request headers @param {string} key the install's gate key
 * A visitor (`role` visitor) has the empty person.
 * @returns {{person:string,company:string,role:typeof roles[number]|typeof visitor,language:'en'|'ar',theme:string,prefix:string}|null}
 */
export function cameThroughGate(headers,key) {
 const read=(/** @type {string} */ name)=>{ const value=headers[name]; return typeof value==='string'?value:''; };
 if(!isGateKey(key)||!sameKey(read(gateHeaders.key),key)) return null;
 const person=read(gateHeaders.person), company=read(gateHeaders.company), role=read(gateHeaders.role);
 const language=read(gateHeaders.language), theme=read(gateHeaders.theme), prefix=read(gateHeaders.prefix);
 if(!uuid.test(company)) return null;
 if(role===visitor?person!=='':!uuid.test(person)||!roles.includes(/** @type {any} */(role))) return null;
 if(language!=='en'&&language!=='ar') return null;
 if(!themes.has(theme)||!prefixPattern.test(prefix)) return null;
 return {person,company,role:/** @type {typeof roles[number]|typeof visitor} */(role),language,theme,prefix};
}
