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
/**
 * Every kind of a board's activity entry, as its database checks them (migrations/0007_board_menu.sql): its Activity
 * panel (#1381) has a sentence for each. A comment's kinds start `comment.`: the panel's Comments tab reads those alone.
 */
export const activityKinds=Object.freeze(['board.created','list.created','list.renamed','list.moved',
 'list.archived','list.restored','card.created','card.moved','card.renamed','list.copied','list.sorted','list.colourChanged',
 'list.collapsed','list.expanded','list.pinned','list.unpinned','list.watched','list.unwatched','list.limitChanged',
 'card.archived','board.visibility','member.added','member.role','member.removed','member.left',
 'member.joined','link.made','link.deleted','join.asked','join.declined',
 'card.member_added','card.member_removed','card.label_added','card.label_removed','label.created','label.changed','label.deleted',
 'card.start_changed','card.due_changed','card.completed','card.repeat_changed','card.reminder_changed','card.repeated',
 'board.renamed','board.described','board.setting','board.closed','board.reopened','board.deleted','board.watched','board.unwatched',
 'card.restored','card.deleted']);
/**
 * A board's settings (#1381) as its API names them, each with the values it may take; only its Admins change them.
 * `commenting`: who may comment on its Plan cards; `addingMembers`: who may add and remove its members;
 * `companyEditing`: whether a Member of the Company who reads it may change it and join it unasked; `showComplete`,
 * `covers`, `cardCounts`: what Plan card fronts and list heads show; `cardAging`: whether an untouched Plan card fades or wears.
 */
export const boardSettings=Object.freeze({
 commenting:Object.freeze(['disabled','members','observers','company','public']),
 addingMembers:Object.freeze(['admins','members']),
 companyEditing:Object.freeze([true,false]),
 showComplete:Object.freeze([true,false]),
 covers:Object.freeze([true,false]),
 cardCounts:Object.freeze([true,false]),
 cardAging:Object.freeze(['off','fade','wear']),
});
const themes=new Set(['light','dark','device']);
/** An id as Postgres writes a uuid. */
export const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The Add-on's paths a visitor may be passed on for: a board's page, its read, and the page's own files. */
export const visitorPath=new RegExp(`^/(?:b/${uuid.source.slice(1,-1)}|api/boards/${uuid.source.slice(1,-1)}|app\\.js|app\\.css|tokens\\.css)$`,'i');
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
