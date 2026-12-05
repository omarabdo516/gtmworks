import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { adminsAlone, uuid } from './contract.mjs';
import { Refused } from './refused.mjs';
import { firstLabels, isColour } from './labels.mjs';
import { isZone, nextDue, reminders, repeats } from './dates.mjs';
import { isOwnSticker } from './stickers.mjs';
import { imageTypes } from './files.mjs';

// The Plan board's data (#1367, ADR 0045 item 2): a schema of its own in gtmworks's database, `plan_board`, reached by the
// Add-on's own role, which reaches nothing of gtmworks's but the Companies its rows belong to. So a backup of the install
// holds the boards and a restore puts them back. Its tables are made by its own migrations (./migrations), each applied
// once, in name order, when the container starts; every table they make is on supabase/register.json under the Add-on.
//
// A board holds lists and Plan cards (#1368, spec #1365), and every change people make is written to the board's
// activity in the same transaction as the change itself, with who made it, when, and the values before and after. Every
// read and write runs in a transaction that tells the database the Company the gate said the person is in
// (plan_board.company): the tables' policies let it reach that Company's rows alone, and each query names it too.
//
// Every change reaches everyone on its board as it happens (#1369): once its transaction has committed, so once it is
// written and in the activity, the store hands its activity entry to whoever watches the board (`watch`), in the order
// the board's changes were made. A board's changes are made one at a time (each locks the board first, and is sent in
// the order it locked it), so their entries' ids rise in the order they are sent, and a page that read the board up to
// one entry (`contents`'s `lastChange`) takes every later one from the socket and misses none.
//
// A list's menu (#1380) acts on the whole list: copies it, moves it on its board or to another board of the Company with
// its Plan cards, moves, sorts or archives all its cards, and sets its colour, collapse, pin, card limit and who watches
// it; each act is an activity entry, and an act that changes each card is an entry for each card.
const here=dirname(fileURLToPath(import.meta.url));
const migrationsAt=join(here,'migrations');

/** @typedef {{id:string,name:string,madeAt:string}} Board */

// Where lists and Plan cards stand, as the REA reading records it (data-model.md): a number, the first at 2^47 and each
// added at the end at the end's number plus 16384; one moved or added between two stands at the number between them.
/** The position of the first list of a board, or the first Plan card of a list. */
const origin=2**47;
/** The step after the last one a list or Plan card added at the end is given. */
const step=16384;
/** Two neighbours closer than this are spread again: a double at 2^47 still tells apart numbers 1/32 apart. */
const closest=1;

const notFound=()=>new Refused(404,'notFound');
/** A name as kept: trimmed, its lines joined (a Plan card's name is one line), and within its length. @param {unknown} value @param {number} longest */
function nameOf(value,longest) {
 if(typeof value!=='string') throw new Refused(400,'nameMissing');
 const name=value.replace(/\s*[\r\n]+\s*/g,' ').trim();
 if(!name) throw new Refused(400,'nameMissing');
 if([...name].length>longest) throw new Refused(400,'nameTooLong');
 return name;
}
/** A position a move sends: a number above nothing. @param {unknown} value */
function positionOf(value) {
 if(typeof value!=='number'||!Number.isFinite(value)||value<=0) throw new Refused(400,'positionInvalid');
 return value;
}
/** An id from an address, or the missing page. @param {string} id */
const idOf=id=>{ if(!uuid.test(id)) throw notFound(); return id.toLowerCase(); };

/**
 * Who is asking and where: the gate's person, Company and Role there (contract.mjs), and the open page the change came
 * from, if it named one, so that page knows its own changes when they come back on its socket. A visitor, who came by a
 * public board's address and is no Member of the Company, has no person and the Role `visitor`.
 * @typedef {{person:string,company:string,role:string,page?:string}} Asker
 */
/**
 * One change as it is sent to everyone on its board: its activity entry, the page it came from, and, when the store
 * spread the change's neighbours out again, where each of them stands now.
 * @typedef {{entry:Entry,page:string|null,spreadOut?:Array<{id:string,position:number}>}} Change
 */
/**
 * Who watches a board: handed each change once it is committed, and told when one may have been missed (a commit whose
 * answer was lost). @typedef {{change:(change:Change)=>void,lost:()=>void}} Watcher
 */
/** An activity entry, as the board's activity reads it. @typedef {{id:number,kind:string,at:string,list:string|null,card:string|null,before:unknown,after:unknown,person:{id:string,name:string|null},board:string}} Entry */
/**
 * A transaction's place in the line of a board's changes, taken when it locks the board: its changes are sent once it
 * has committed and every transaction that locked the board before it is done. @typedef {{changes:Change[],done:boolean}} Turn
 */
/**
 * A connection inside a transaction: its rows for a query, the changes it made, sent once it has committed, and its turn
 * on each board it locked.
 * @typedef {{query:(text:string,values?:unknown[])=>Promise<any[]>,changes:Change[],turns:Map<string,Turn>,took:(board:string)=>void}} Connection
 */

/** An activity entry's columns, as the board's activity and its socket read them. */
const entryColumns=`a.id,a.kind,a.at,a.list_id as list,a.card_id as card,a.before,a.after,
 json_build_object('id',a.person_id,'name',(select p.name from plan_board.people p where p.person_id=a.person_id and p.company_id=a.company_id)) as person`;
/**
 * One change, written to the activity in the transaction that made it, and kept to be sent once that transaction has
 * committed. @returns {Promise<Change>}
 * @param {Connection} db @param {Asker} by
 * @param {{board:string,kind:string,list?:string|null,card?:string|null,before?:object|null,after?:object|null}} entry
 */
async function recordActivity(db,by,{board,kind,list=null,card=null,before=null,after=null}) {
 const [entry]=await db.query(`with a as (insert into plan_board.activity(company_id,board_id,list_id,card_id,person_id,kind,before,after)
  values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb) returning *) select ${entryColumns},a.board_id as board from a`,
 [by.company,board,list,card,by.person,kind,before,after]);
 const change={entry:{...entry,at:new Date(entry.at).toISOString()},page:by.page??null};
 db.changes.push(change);
 return change;
}

const listColumns='l.id,l.name,l.position,l.archived_at as "archivedAt",l.colour,l.collapsed,l.pinned,l.card_limit as "cardLimit"';
/** An attachment as the page draws it (#1375). */
const attachmentColumns=`a.id,a.name,a.file,a.type,a.size,a.url,a.created_by as "by",a.created_at as "at"`;
/** A sticker placed on a card front as the page draws it (#1375): gtmworks's own by its name, or an upload by its file. */
const stickerColumns=`s.id,s.sticker,(select u.file from plan_board.sticker_uploads u where u.id=s.upload) as file,s.x,s.y,s.rotate`;
// A Plan card as the page draws it: its place, its name, its dates, and the people and labels on it (#1372); its
// attachments, newest first, its cover and the stickers on its front, in the order they were placed (#1375).
const cardColumns=`c.id,c.list_id as "list",c.name,c.position,c.start_at as "start",c.due_at as "due",c.complete,
 c.repeat,c.reminder,
 coalesce((select array_agg(m.person_id order by m.added_at,m.person_id) from plan_board.card_members m where m.card_id=c.id),'{}') as members,
 coalesce((select array_agg(x.label_id order by l.created_at,l.id) from plan_board.card_labels x join plan_board.labels l on l.id=x.label_id where x.card_id=c.id),'{}') as labels,
 coalesce((select json_agg(json_build_object('id',a.id,'name',a.name,'file',a.file,'type',a.type,'size',a.size,'url',a.url,'by',a.created_by,'at',a.created_at)
  order by a.created_at desc,a.id) from plan_board.attachments a where a.card_id=c.id),'[]') as attachments,
 case when c.cover_attachment is null and c.cover_colour is null then null
  else json_build_object('attachment',c.cover_attachment,'colour',c.cover_colour,'size',c.cover_size) end as cover,
 coalesce((select json_agg(json_build_object('id',s.id,'sticker',s.sticker,'file',(select u.file from plan_board.sticker_uploads u where u.id=s.upload),
  'x',s.x,'y',s.y,'rotate',s.rotate) order by s.placed_at,s.id) from plan_board.card_stickers s where s.card_id=c.id),'[]') as stickers`;
const labelColumns='id,name,colour';
/**
 * Whether the person `p` (a row of plan_board.people) reads the board $2 (#1370): any board but a private one, which only
 * its members and the Company's Administrators read. The people a Plan card's members are picked from (#1372).
 */
const readsBoard=`(p.role='owner' or exists(select 1 from plan_board.boards b where b.id=$2 and b.visibility<>'private')
 or exists(select 1 from plan_board.members m where m.board_id=$2 and m.person_id=p.person_id))`;
/** A date as the API sends it: ISO 8601 or null. @param {Date|null} at */
const iso=at=>at?at.toISOString():null;
/** An attachment row as the API sends it. @param {any} row */
const attachmentOf=row=>({...row,size:row.size===null?null:Number(row.size),at:new Date(row.at).toISOString()});
/** A card row with its dates as the API sends them. @param {any} card */
const cardOf=card=>({...card,start:iso(card.start),due:iso(card.due),attachments:(card.attachments??[]).map(attachmentOf)});

// A Plan card's attachments, cover and stickers (#1375, spec #1365 stories 45 to 47). A file's bytes are in the install's
// storage under the Company, which gtmworks's gate keeps (contract.mjs, fileHeaders): the store keeps its id, name, type
// and size, and says which files to delete once their rows are gone.
/** The colours a cover may be: a list's (DESIGN.md), as the database checks. */
const coverColours=Object.freeze(['green','amber','red','violet','blue','sky','teal','rose','indigo','slate']);
/** The most stickers one card front holds. */
const largestStickers=30;
/** An attachment's name: trimmed, its lines joined, 1 to 256 characters. @param {unknown} value */
function attachmentName(value) {
 if(typeof value!=='string') throw new Refused(400,'nameMissing');
 const name=value.replace(/\s+/g,' ').trim();
 if(!name) throw new Refused(400,'nameMissing');
 if([...name].length>256) throw new Refused(400,'nameTooLong');
 return name;
}
/** A link's address: http or https, whole, at most 2048 characters. @param {unknown} value */
function linkOf(value) {
 if(typeof value!=='string') throw new Refused(400,'linkInvalid');
 const typed=value.trim();
 try {
  const url=new URL(typed);
  if((url.protocol!=='http:'&&url.protocol!=='https:')||!url.hostname||url.href.length>2048||/\s/.test(url.href)) throw new Error();
  return url.href;
 } catch { throw new Refused(400,'linkInvalid'); }
}
/** A file the gate stored for the request: its id, size and type (contract.mjs, fileHeaders). @typedef {{id:string,size:number,type:string}} Stored */
/** Where a sticker stands on a card front, in hundredths across and down, and how far it is turned. @param {Record<string,unknown>} body @param {{x:number,y:number,rotate:number}} [was] */
function stickerPlace(body,was) {
 const at=(/** @type {string} */ field,/** @type {number} */ least,/** @type {number} */ most)=>{
  const value=body[field]===undefined&&was?was[/** @type {'x'} */(field)]:body[field];
  if(typeof value!=='number'||!Number.isFinite(value)||value<least||value>most) throw new Refused(400,'placeInvalid');
  return value;
 };
 // A sticker placed with no turn stands straight.
 const rotate=body.rotate===undefined&&!was?0:at('rotate',-180,180);
 if(!Number.isInteger(rotate)) throw new Refused(400,'placeInvalid');
 return {x:at('x',0,100),y:at('y',0,100),rotate};
}
/** A date a person set: an ISO 8601 instant with its offset (Z or ±hh:mm, so it names one instant wherever the Add-on runs), or null to take it off. @param {unknown} value @param {string} reason */
function dateOf(value,reason) {
 if(value===null) return null;
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(value)) throw new Refused(400,reason);
 const at=new Date(value);
 if(Number.isNaN(at.getTime())) throw new Refused(400,reason);
 return at;
}
/** A label's name: trimmed, its lines joined, at most 100 characters; it may be empty. @param {unknown} value */
function labelName(value) {
 if(typeof value!=='string') throw new Refused(400,'nameMissing');
 const name=value.replace(/\s+/g,' ').trim();
 if([...name].length>100) throw new Refused(400,'nameTooLong');
 return name;
}
/** A label's colour: one of the thirty (labels.mjs). @param {unknown} value */
function colourOf(value) {
 if(!isColour(value)) throw new Refused(400,'colourInvalid');
 return /** @type {string} */(value);
}
/** The colours a list may be given (#1380): gtmworks's own hues (DESIGN.md), by their names, as the database checks. */
const listColours=Object.freeze(['green','amber','red','violet','blue','sky','teal','rose','indigo','slate']);
/** The most open Plan cards a list's card limit may name. */
const largestLimit=5000;
/** The ways a list's Plan cards are sorted (#1380), each its order in SQL; a tie keeps the order they were in. */
const sorts=Object.freeze({
 newest:'c.created_at desc',
 oldest:'c.created_at',
 name:'c.name collate "und-x-icu"',
 due:'c.due_at nulls last',
});
/** Where positions are counted: a board's lists (archived ones keep their place to come back to), or a list's open Plan cards. */
const ordered=Object.freeze({
 lists:{table:'plan_board.lists',owner:'board_id',open:'true'},
 cards:{table:'plan_board.cards',owner:'list_id',open:'archived_at is null'},
});
/**
 * After a list or a Plan card took a position, the ones beside it are spread out again, in the same order, when two came
 * too close to tell apart (after many dropped into the same gap, or added at the top). It is not a person's change, so it
 * writes no activity; the answer carries where each one stands now, for the page to put them there.
 * @param {Connection} db @param {keyof typeof ordered} kind @param {string} owner the board or the list
 * @returns {Promise<Array<{id:string,position:number}>|null>} each one's new position, or null when none moved
 */
async function spread(db,kind,owner) {
 const {table,owner:column,open}=ordered[kind];
 const order='order by position,created_at,id';
 const positions=(await db.query(`select position from ${table} where ${column}=$1 and ${open} ${order}`,[owner])).map(row=>row.position);
 if(!positions.some((position,index)=>index===0?position<closest:position-positions[index-1]<closest)) return null;
 return db.query(`update ${table} t set position=$2::float8+(s.n-1)*$3::float8
  from (select id,row_number() over (${order}) as n from ${table} where ${column}=$1 and ${open}) s where t.id=s.id
  returning t.id,t.position`,[owner,origin,step]);
}
/**
 * The neighbours spread out after a change (spread), told with that change to everyone on the board.
 * @param {Connection} db @param {Change} change @param {keyof typeof ordered} kind @param {string} owner
 */
async function spreadAfter(db,change,kind,owner) {
 const spreadOut=await spread(db,kind,owner);
 if(spreadOut) change.spreadOut=spreadOut;
 return spreadOut;
}
/** @param {{id:string,name:string,made_at:Date,visibility:string}} row @returns {Board} */
const boardOf=row=>({id:row.id,name:row.name,madeAt:row.made_at.toISOString(),visibility:row.visibility});

// Who may do what on a board (#1370, spec #1365 "Board roles"). A board's members each have a role on it: an Observer
// reads it, a Member also changes its lists and Plan cards, an Admin also changes its settings and its members. A
// Company Administrator acts as Admin on every board of the Company, whether on it or not; a Company Viewer is at most
// an Observer, whatever role they were given. Who is not on a board reads it when it is the Company's (a Member of the
// Company) or public (anyone with its address), and may ask to join it; a private board is the missing page to them.
/** A board's roles, from the strongest. */
const boardRoles=Object.freeze(/** @type {const} */(['admin','member','observer']));
/** @typedef {typeof boardRoles[number]} BoardRole */
/** A board's visibilities. */
const visibilities=Object.freeze(/** @type {const} */(['private','company','public']));
/** The strongest role a person of a Company Role may be given on a board. @param {string} companyRole @param {BoardRole} role @returns {BoardRole} */
const cappedRole=(companyRole,role)=>companyRole==='viewer'?'observer':role;
/**
 * The role a person acts in on a board, from the role they were given there and their Role in the Company: a Company
 * Administrator acts as Admin, a Company Viewer as an Observer at most. @param {string|null|undefined} companyRole @param {BoardRole} role @returns {BoardRole}
 */
const actingRole=(companyRole,role)=>companyRole==='owner'?'admin':cappedRole(companyRole??'',role);
/**
 * What the person asking may do on a board: their role on it (null when they are not on it and are no Company
 * Administrator), whether they are its member, and whether they read it.
 * @typedef {{id:string,name:string,visibility:string,role:BoardRole|null,member:boolean,reads:boolean}} Access
 */
/**
 * The person's access to a board of the Company, or the missing page when it is not the Company's. With `lock`, the
 * board is locked for the change about to be made.
 * @param {Connection} db @param {Asker} by @param {string} id @param {{lock?:boolean}} [options] @returns {Promise<Access>}
 */
async function accessOf(db,by,id,{lock=false}={}) {
 const [board]=await db.query(`select b.id,b.name,b.visibility from plan_board.boards b where b.id=$1 and b.company_id=$2${lock?' for update':''}`,
  [idOf(id),by.company]);
 if(!board) throw notFound();
 if(lock) db.took(board.id);
 // The person's role is read after the board is locked, in a statement of its own: one waiting on the lock then reads the
 // role a change committed meanwhile gave or took, not the one there was when it started to wait.
 const [{role:member}={role:null}]=by.person?await db.query('select role from plan_board.members where board_id=$1 and person_id=$2',[board.id,by.person]):[];
 board.member=member;
 /** @type {BoardRole|null} */
 const role=by.role==='owner'?'admin':board.member?cappedRole(by.role,board.member):null;
 const reads=role!==null||board.visibility==='public'||(board.visibility==='company'&&by.role!=='visitor');
 return {id:board.id,name:board.name,visibility:board.visibility,role,member:Boolean(board.member),reads};
}
/** The board when the person reads it; the missing page otherwise. @param {Connection} db @param {Asker} by @param {string} id */
const readBoard=async(db,by,id)=>{
 const access=await accessOf(db,by,id);
 if(!access.reads) throw notFound();
 return access;
};
/**
 * The board, locked, when the person's role on it is at least `least`: refused with 403 when they read it but may not
 * make the change, the missing page when they do not read it.
 * @param {Connection} db @param {Asker} by @param {string} id @param {'member'|'admin'} least
 */
const boardFor=async(db,by,id,least)=>{
 const access=await accessOf(db,by,id,{lock:true});
 if(!access.reads) throw notFound();
 if(access.role!=='admin'&&(least==='admin'||access.role!=='member')) throw new Refused(403,least==='admin'?'adminOnly':'readOnly');
 return access;
};
/** A role a body names. @param {unknown} value @param {readonly string[]} allowed */
const roleOf=(value,allowed=boardRoles)=>{
 if(typeof value!=='string'||!allowed.includes(value)) throw new Refused(400,'roleInvalid');
 return /** @type {BoardRole} */(value);
};
/**
 * A person of the Company, by their id or by their email typed whole, with their Role in the Company; refused when the
 * Company has nobody so (Guests from outside the Company come with #1371).
 * @param {Connection} db @param {Asker} by @param {{person?:unknown,email?:unknown}} body @returns {Promise<{id:string,name:string,companyRole:string}>}
 */
async function personOf(db,by,body) {
 const [found]=typeof body.person==='string'&&uuid.test(body.person)
  ?await db.query('select person_id as id,name,role as "companyRole" from plan_board.people where person_id=$1 and company_id=$2',[body.person.toLowerCase(),by.company])
  :typeof body.email==='string'&&body.email.trim()
   ?await db.query('select person_id as id,name,role as "companyRole" from plan_board.people where email=lower($1) and company_id=$2',[body.email.trim(),by.company])
   :[];
 if(!found) throw new Refused(404,'noSuchPerson');
 return found;
}
/**
 * Whether the board would be left with no member who acts as its Admin if this person stopped being one: a member still
 * in the Company who acts as Admin (actingRole) counts, so a Company Administrator on it whatever they were given, and a
 * Viewer never. @param {Connection} db @param {Asker} by @param {string} board @param {string} person
 */
const lastAdmin=async(db,by,board,person)=>{
 const admins=(await db.query(`select m.person_id from plan_board.members m join plan_board.people p on p.person_id=m.person_id and p.company_id=$2
  where m.board_id=$1 and (p.role='owner' or (m.role='admin' and p.role<>'viewer'))`,[board,by.company])).map(row=>row.person_id);
 return admins.length===1&&admins[0]===person;
};
/** A new invite link's address: 32 random bytes, as a URL writes them. */
const newToken=()=>randomBytes(32).toString('base64url');

/** What a change to a Plan card is about, for its activity entry. @param {{board:string,list:string,id:string}} card */
const aboutCard=card=>({board:card.board,list:card.list,card:card.id});
/** Two dates the same instant, or both missing. @param {Date|null} a @param {Date|null} b */
const sameDate=(a,b)=>(a?.getTime()??null)===(b?.getTime()??null);

/**
 * A Plan card's dates as the dates popover saves them (#1372): start, due (with its time), repeat and reminder, all four
 * at once, each one that changed its own activity entry. A repeating rule, a reminder or a done due date needs a due
 * date, and the start is not after the due; a repeating rule keeps the time zone it was set in. A changed due date is
 * no longer done.
 * @param {Connection} db @param {Asker} by @param {any} card the card as read locked @param {unknown} dates
 */
async function changeDates(db,by,card,dates) {
 if(!dates||typeof dates!=='object'||Array.isArray(dates)) throw new Refused(400,'datesInvalid');
 const asked=/** @type {Record<string,unknown>} */(dates);
 for(const field of ['start','due','repeat','reminder']) if(!(field in asked)) throw new Refused(400,'datesInvalid');
 const start=dateOf(asked.start,'startInvalid'), due=dateOf(asked.due,'dueInvalid');
 const repeat=asked.repeat===null?null:repeats.includes(/** @type {string} */(asked.repeat))?/** @type {string} */(asked.repeat):(()=>{ throw new Refused(400,'repeatInvalid'); })();
 const reminder=asked.reminder===null?null:reminders.includes(/** @type {number} */(asked.reminder))?/** @type {number} */(asked.reminder):(()=>{ throw new Refused(400,'reminderInvalid'); })();
 if(!due&&(repeat||reminder!==null)) throw new Refused(400,'dueMissing');
 if(start&&due&&start>due) throw new Refused(400,'startAfterDue');
 // A repeat keeps the zone it was set in while it stays as it is: saving the dates from a browser elsewhere moves no
 // later due date to that browser's clock. A repeat set or changed takes the zone it is set in now.
 const kept=repeat!==null&&repeat===card.repeat&&card.repeat_zone;
 if(repeat&&!kept&&!isZone(asked.zone)) throw new Refused(400,'zoneInvalid');
 const zone=repeat?(kept?card.repeat_zone:/** @type {string} */(asked.zone)):null;
 const about=aboutCard(card);
 /** @type {Array<[string,string,unknown,unknown]>} each change's activity kind, field, value before and after */
 const changed=[];
 if(!sameDate(start,card.start_at)) changed.push(['card.start_changed','start',iso(card.start_at),iso(start)]);
 if(!sameDate(due,card.due_at)) changed.push(['card.due_changed','due',iso(card.due_at),iso(due)]);
 if(repeat!==card.repeat) changed.push(['card.repeat_changed','repeat',card.repeat,repeat]);
 if(reminder!==card.reminder) changed.push(['card.reminder_changed','reminder',card.reminder,reminder]);
 if(!changed.length&&zone===card.repeat_zone) return;
 const complete=sameDate(due,card.due_at)&&card.complete;
 await db.query('update plan_board.cards set start_at=$2,due_at=$3,repeat=$4,repeat_zone=$5,reminder=$6,complete=$7 where id=$1',[card.id,start,due,repeat,zone,reminder,complete]);
 for(const [kind,field,before,after] of changed) {
  await recordActivity(db,by,{...about,kind,before:before===null?null:{[field]:before},after:after===null?null:{[field]:after}});
 }
}

/** @param {string} url the Add-on role's connection (PLAN_BOARD_DATABASE_URL) */
export function boardStore(url) {
 // The activity's ids are bigints, which are numbers the page pages by: well within a double.
 const pool=new pg.Pool({connectionString:url,max:5,types:{getTypeParser:(oid,format)=>oid===20?Number:pg.types.getTypeParser(oid,format)}});
 pool.on('error',()=>{});
 /** Who watches each board's changes, by the board's id. @type {Map<string,Set<Watcher>>} */
 const watchers=new Map();
 /** A committed change, handed to everyone watching its board. @param {Change} change */
 const broadcast=change=>{
  for(const watcher of watchers.get(change.entry.board)??[]) {
   try { watcher.change(change); } catch(error) { console.error(`A watcher of a board failed: ${/** @type {Error} */(error).message}`); }
  }
 };
 /**
  * Each board's line of transactions, in the order they locked it. A board's changes are made one at a time, but two
  * commits answered on two connections can reach this process in either order: the line sends each transaction's
  * changes only once every one before it is done, so they go out in the order they were made.
  * @type {Map<string,Turn[]>}
  */
 const lines=new Map();
 /** @param {string} board */
 const takeTurn=board=>{
  const turn={changes:[],done:false};
  const line=lines.get(board)??[];
  lines.set(board,line);
  line.push(turn);
  return turn;
 };
 /** @param {string} board */
 const sendInTurn=board=>{
  const line=lines.get(board)??[];
  while(line[0]?.done) for(const change of /** @type {Turn} */(line.shift()).changes) broadcast(change);
  if(!line.length) lines.delete(board);
 };
 /**
  * A transaction in a Company: the database lets it reach that Company's rows alone (the policies of the Add-on's
  * tables), and each query names the Company too. The changes it recorded are sent once it has committed, never before.
  * `snapshot` reads every query from one view of the database (a board and the newest of its changes it holds).
  * @template T @param {string} company @param {(db:Connection)=>Promise<T>} work @param {{snapshot?:boolean}} [options] @returns {Promise<T>}
  */
 const inCompany=async(company,work,{snapshot=false}={})=>{
  const client=await pool.connect();
  /** @type {Change[]} */
  const changes=[];
  /** @type {Map<string,Turn>} */
  const turns=new Map();
  let committed=false, committing=false;
  try {
   await client.query(snapshot?'begin isolation level repeatable read read only':'begin');
   await client.query("select set_config('plan_board.company',$1,true)",[company]);
   // A board this transaction locked takes its place in the board's line (takeTurn), in the order it was locked.
   const took=(/** @type {string} */ board)=>{ if(!turns.has(board)) turns.set(board,takeTurn(board)); };
   const done=await work({query:async(text,values)=>(await client.query(text,values)).rows,changes,turns,took});
   committing=true;
   await client.query('commit');
   committed=true;
   return done;
  } catch(error) { await client.query('rollback').catch(()=>{}); throw error; }
  finally {
   client.release();
   // A change is sent once its transaction has committed, never before; one that rolled back sends nothing, and its
   // turn lets the next go.
   if(committed) for(const change of changes) { const turn=turns.get(change.entry.board); if(turn) turn.changes.push(change); else broadcast(change); }
   // A commit whose answer was lost may have been saved all the same: whoever watches its boards may have missed a
   // change, and is told so (their page reads the board again).
   else if(committing) for(const board of new Set(changes.map(change=>change.entry.board))) for(const watcher of watchers.get(board)??[]) watcher.lost();
   for(const [board,turn] of turns) { turn.done=true; sendInTurn(board); }
  }
 };
 /** The board, locked for a change of its lists or Plan cards, when the person is its Member or Admin. @param {Connection} db @param {Asker} by @param {string} id */
 const lockedBoard=async(db,by,id)=>(await boardFor(db,by,id,'member')).id;
 /**
  * A list of a board of the Company, its board locked for the change.
  * @param {Connection} db @param {Asker} by @param {string} id @param {unknown} [onBoard] the board the page asked from
  */
 const lockedList=async(db,by,id,onBoard)=>{
  const [found]=await db.query('select l.board_id as board from plan_board.lists l where l.id=$1 and l.company_id=$2',[idOf(id),by.company]);
  if(!found) throw notFound();
  await lockedBoard(db,by,found.board);
  // Read once the board is locked, so a change that waited for another starts from what that one left.
  const [list]=await db.query(`select ${listColumns},l.board_id as board from plan_board.lists l where l.id=$1`,[idOf(id)]);
  // Moved to another board before the lock was taken: the lock held is not its board's, and the page reads it again.
  if(list.board!==found.board) throw new Refused(409,'changed');
  // Asked from the board the page shows, when it names one: a list moved away from it since is not acted on there unseen.
  if(onBoard!==undefined&&onBoard!==null&&(typeof onBoard!=='string'||onBoard.toLowerCase()!==list.board)) throw new Refused(409,'changed');
  return list;
 };
 /**
  * An open Plan card of a board of the Company (in an open list), its board locked for the change and the card read
  * once it is, so a change that waited for another starts from what that one left.
  * @param {Connection} db @param {Asker} by @param {string} id
  */
 const lockedCard=async(db,by,id)=>{
  const [found]=await db.query('select c.board_id as board from plan_board.cards c where c.id=$1 and c.company_id=$2',[idOf(id),by.company]);
  if(!found) throw notFound();
  await lockedBoard(db,by,found.board);
  const [card]=await db.query(`select c.id,c.board_id as board,c.list_id as list,c.name,c.position,c.start_at,c.due_at,c.complete,c.repeat,c.repeat_zone,c.reminder,
   c.cover_attachment,c.cover_colour,c.cover_size
   from plan_board.cards c join plan_board.lists l on l.id=c.list_id where c.id=$1 and c.archived_at is null and l.archived_at is null`,[idOf(id)]);
  if(!card) throw notFound();
  // Its list moved to another board before the lock was taken: the page reads the board again.
  if(card.board!==found.board) throw new Refused(409,'changed');
  return card;
 };
 /** A card as the page draws it. @param {Connection} db @param {string} id */
 const cardRead=async(db,id)=>cardOf((await db.query(`select ${cardColumns} from plan_board.cards c where c.id=$1`,[id]))[0]);
 /** An attachment of an open card of the Company, its board locked for the change. @param {Connection} db @param {Asker} by @param {string} id */
 const lockedAttachment=async(db,by,id)=>{
  const [found]=await db.query('select card_id as card from plan_board.attachments where id=$1 and company_id=$2',[idOf(id),by.company]);
  if(!found) throw notFound();
  const card=await lockedCard(db,by,found.card);
  const [attachment]=await db.query('select id,name,file,card_id as card from plan_board.attachments where id=$1',[idOf(id)]);
  if(!attachment||attachment.card!==card.id) throw notFound();
  return {card,attachment};
 };
 /** A sticker placed on an open card of the Company, its board locked for the change. @param {Connection} db @param {Asker} by @param {string} id */
 const lockedSticker=async(db,by,id)=>{
  const [found]=await db.query('select card_id as card from plan_board.card_stickers where id=$1 and company_id=$2',[idOf(id),by.company]);
  if(!found) throw notFound();
  const card=await lockedCard(db,by,found.card);
  const [sticker]=await db.query('select id,x,y,rotate,card_id as card from plan_board.card_stickers where id=$1',[idOf(id)]);
  if(!sticker||sticker.card!==card.id) throw notFound();
  return {card,sticker};
 };
 /**
  * A card's cover set as asked (null takes it off), and an activity entry with the cover before and after; the same
  * cover writes nothing. @param {Connection} db @param {Asker} by @param {any} card the card as read locked
  * @param {{attachment:string|null,colour:string|null,size:string}|null} cover
  */
 const coverSet=async(db,by,card,cover)=>{
  const before=card.cover_attachment||card.cover_colour?{attachment:card.cover_attachment,colour:card.cover_colour,size:card.cover_size}:null;
  const after=cover&&(cover.attachment||cover.colour)?cover:null;
  if(JSON.stringify(before)===JSON.stringify(after)) return;
  await db.query('update plan_board.cards set cover_attachment=$2,cover_colour=$3,cover_size=$4 where id=$1',[card.id,after?.attachment??null,after?.colour??null,after?.size??card.cover_size]);
  Object.assign(card,{cover_attachment:after?.attachment??null,cover_colour:after?.colour??null,cover_size:after?.size??card.cover_size});
  await recordActivity(db,by,{...aboutCard(card),kind:'card.cover_changed',before:{cover:before},after:{cover:after}});
 };
 /** A label of a board of the Company, its board locked for the change. @param {Connection} db @param {Asker} by @param {string} id */
 const lockedLabel=async(db,by,id)=>{
  const [found]=await db.query('select board_id as board from plan_board.labels where id=$1 and company_id=$2',[idOf(id),by.company]);
  if(!found) throw notFound();
  await lockedBoard(db,by,found.board);
  const [label]=await db.query(`select ${labelColumns},board_id as board from plan_board.labels where id=$1`,[idOf(id)]);
  if(!label) throw notFound();
  return label;
 };
 return {
  /** Applies every migration the database does not hold yet, one Add-on at a time. */
  async migrate() {
   const client=await pool.connect();
   try {
    await client.query('begin');
    await client.query("select pg_advisory_xact_lock(hashtextextended('plan_board migrations',0))");
    await client.query('create table if not exists plan_board.migrations (name text primary key, applied_at timestamptz not null default now())');
    const {rows}=await client.query('select name from plan_board.migrations');
    const held=new Set(rows.map(row=>row.name));
    for(const name of readdirSync(migrationsAt).filter(file=>file.endsWith('.sql')).sort()) {
     if(held.has(name)) continue;
     await client.query(readFileSync(join(migrationsAt,name),'utf8'));
     await client.query('insert into plan_board.migrations(name) values($1)',[name]);
    }
    await client.query('commit');
   } catch(error) { await client.query('rollback').catch(()=>{}); throw error; }
   finally { client.release(); }
  },
  /**
   * The Company's boards the person reads, oldest first: every one for a Company Administrator; for anyone else those
   * they are on and those of the Company or public.
   * @param {Asker} by @returns {Promise<Board[]>}
   */
  boards:by=>inCompany(by.company,async db=>(await db.query(`select b.id,b.name,b.made_at,b.visibility from plan_board.boards b where b.company_id=$1
   and ($2 or b.visibility<>'private' or exists(select 1 from plan_board.members m where m.board_id=b.id and m.person_id=$3::uuid)) order by b.made_at,b.id`,
  [by.company,by.role==='owner',by.person||null])).map(boardOf)),
  /**
   * One board of the Company and the person's access to it, or null when it is not the Company's. A private board the
   * person does not read comes back with `reads` false, no name, and whether they asked to join it, for the page that
   * lets them ask. @param {Asker} by @param {string} id @returns {Promise<Access&{asked?:boolean}|null>}
   */
  async board(by,id) {
   if(!uuid.test(id)) return null;
   try {
    return await inCompany(by.company,async db=>{
     const access=await accessOf(db,by,id);
     if(access.reads) return access;
     // Nothing of a board they do not read but whether they already asked to join it.
     const [asked]=by.person?await db.query('select 1 from plan_board.join_requests where board_id=$1 and person_id=$2',[access.id,by.person]):[];
     return {...access,name:'',asked:Boolean(asked)};
    });
   } catch(error) { if(error instanceof Refused&&error.status===404) return null; throw error; }
  },
  /**
   * A new board of the Company, its maker its first Admin, in the board's activity. It is the Company's unless the
   * maker chose private or public.
   * @param {Asker} by @param {string} name @param {unknown} [visibility] as the request named it @returns {Promise<Board>}
   */
  make:(by,name,visibility='company')=>inCompany(by.company,async db=>{
   if(typeof visibility!=='string'||!visibilities.includes(/** @type {any} */(visibility))) throw new Refused(400,'visibilityInvalid');
   const [row]=await db.query('insert into plan_board.boards(company_id,name,made_by,visibility) values($1,$2,$3,$4) returning id,name,made_at,visibility',[by.company,name,by.person,visibility]);
   await db.query("insert into plan_board.members(company_id,board_id,person_id,role,added_by) values($1,$2,$3,'admin',$3)",[by.company,row.id,by.person]);
   // A board starts with six unnamed labels, as recorded (#1372), in the picker's order.
   await db.query(`insert into plan_board.labels(company_id,board_id,colour,created_by,created_at)
    select $1,$2,colour,$3,now()+n*interval '1 microsecond' from unnest($4::text[]) with ordinality as first(colour,n)`,[by.company,row.id,by.person,firstLabels]);
   await recordActivity(db,by,{board:row.id,kind:'board.created',after:{name,visibility}});
   return boardOf(row);
  }),
  /**
   * The board a Plan card is on, for the card's own address (#1372), as `board` answers it for the person: any open card
   * of an open list of a board of the Company, or null.
   * @param {Asker} by @param {string} card
   */
  async cardBoard(by,card) {
   if(!uuid.test(card)) return null;
   const [row]=await inCompany(by.company,db=>db.query(`select c.board_id as board from plan_board.cards c join plan_board.lists l on l.id=c.list_id
    where c.id=$1 and c.company_id=$2 and c.archived_at is null and l.archived_at is null`,[card.toLowerCase(),by.company]));
   return row?this.board(by,row.board):null;
  },
  /** A person's own choices on the Plan board (#1372): colour-blind mode. @param {Asker} by */
  settings:by=>inCompany(by.company,async db=>{
   const [row]=await db.query('select colour_blind as "colourBlind" from plan_board.person_settings where company_id=$1 and person_id=$2',[by.company,by.person]);
   return row??{colourBlind:false};
  }),
  /** Colour-blind mode turned on or off, for the person alone. @param {Asker} by @param {{colourBlind?:unknown}} body */
  changeSettings:(by,body)=>inCompany(by.company,async db=>{
   if(typeof body.colourBlind!=='boolean') throw new Refused(400,'colourBlindInvalid');
   const [row]=await db.query(`insert into plan_board.person_settings(company_id,person_id,colour_blind) values ($1,$2,$3)
    on conflict (company_id,person_id) do update set colour_blind=excluded.colour_blind,set_at=now() returning colour_blind as "colourBlind"`,[by.company,by.person,body.colourBlind]);
   return row;
  }),

  /**
   * A board with its open lists in order, the pinned ones first, each with its open cards in order and whether the asker
   * watches it, and its archived lists, all as of its change `lastChange` (the id of its newest activity entry, 0 for
   * none): every later one comes on the board's socket.
   * @param {Asker} by @param {string} id
   */
  contents:(by,id)=>inCompany(by.company,async db=>{
   const {role,member,visibility,id:boardId,name}=await readBoard(db,by,id);
   const board={id:boardId,name};
   const lists=await db.query(`select ${listColumns},exists(select 1 from plan_board.list_watchers w where w.list_id=l.id and w.person_id=$2) as watching
    from plan_board.lists l where l.board_id=$1 order by l.pinned desc,l.position,l.created_at,l.id`,[board.id,by.person||null]);
   const cards=await db.query(`select ${cardColumns} from plan_board.cards c join plan_board.lists l on l.id=c.list_id where c.board_id=$1 and c.archived_at is null and l.archived_at is null order by c.position,c.created_at,c.id`,[board.id]);
   const [{last}]=await db.query('select coalesce(max(id),0) as last from plan_board.activity where board_id=$1',[board.id]);
   const open=lists.filter(list=>!list.archivedAt).map(list=>({...list,cards:cards.filter(card=>card.list===list.id).map(cardOf)}));
   // Its labels in the order they were made, and the people a card's members are picked from: those who read the board
   // (#1372). A visitor is shown only the names of the people already on its cards.
   const labels=await db.query(`select ${labelColumns} from plan_board.labels where board_id=$1 order by created_at,id`,[board.id]);
   const people=by.role==='visitor'
    ?await db.query(`select p.person_id as id,p.name from plan_board.people p where p.company_id=$1 and exists(select 1 from plan_board.card_members m
      join plan_board.cards c on c.id=m.card_id where c.board_id=$2 and m.person_id=p.person_id) order by p.name,p.person_id`,[by.company,board.id])
    :await db.query(`select p.person_id as id,p.name from plan_board.people p where p.company_id=$1 and ${readsBoard} order by p.name,p.person_id`,[by.company,board.id]);
   return {...board,visibility,you:{role,member},lists:open,archivedLists:lists.filter(list=>list.archivedAt),labels,people,lastChange:last};
  },{snapshot:true}),
  /**
   * Watches a board's changes: `watcher` is handed each one once it is committed, in the order they were made, and told
   * when one may have been missed, until the answer is called. @param {string} board @param {Watcher} watcher @returns {()=>void}
   */
  watch(board,watcher) {
   const id=board.toLowerCase();
   const watching=watchers.get(id)??new Set();
   watchers.set(id,watching);
   watching.add(watcher);
   return ()=>{ watching.delete(watcher); if(!watching.size&&watchers.get(id)===watching) watchers.delete(id); };
  },

  /** A new list at the end of a board. @param {Asker} by @param {string} boardId @param {{name?:unknown}} body */
  addList:(by,boardId,body)=>inCompany(by.company,async db=>{
   const board=await lockedBoard(db,by,boardId);
   const name=nameOf(body.name,512);
   const [{last}]=await db.query('select max(position) as last from plan_board.lists where board_id=$1',[board]);
   const [list]=await db.query(`insert into plan_board.lists as l(company_id,board_id,name,position,created_by) values ($1,$2,$3,$4,$5) returning ${listColumns}`,[by.company,board,name,last===null?origin:last+step,by.person]);
   await recordActivity(db,by,{board,list:list.id,kind:'list.created',after:{name,position:list.position}});
   return {...list,watching:false,cards:[]};
  }),

  /**
   * One change to a list: its name; its position on its board, or on another board of the Company it moves to with its
   * Plan cards; whether it is archived; its colour; whether it is collapsed or pinned; its card limit; or whether the
   * asker watches it. Each is its own activity entry; a change to what it already is writes nothing.
   * @param {Asker} by @param {string} listId @param {Record<string,unknown>} body
   */
  changeList:(by,listId,body)=>inCompany(by.company,async db=>{
   const asked=['name','position','archived','colour','collapsed','pinned','cardLimit','watching'].filter(field=>body[field]!==undefined);
   // A move to another board names the board with the position there; anything else is one change at a time. A list
   // that is not there is missing whatever the body says.
   const oneChange=asked.length===1&&(body.board===undefined||asked[0]==='position');
   const [field]=asked;
   let list;
   /** @type {string|null} the board a list moves to, when it is another */
   let to=null;
   if(body.board!==undefined&&body.board!==null) {
    const [found]=await db.query('select l.board_id as board from plan_board.lists l where l.id=$1 and l.company_id=$2',[idOf(listId),by.company]);
    if(!found) throw notFound();
    if(!oneChange) throw new Refused(400,'oneChange');
    const target=typeof body.board==='string'&&uuid.test(body.board)?body.board.toLowerCase():null;
    if(!target) throw new Refused(400,'boardInvalid');
    // Both boards locked, always in the same order, so two lists crossing between them wait for each other in turn.
    for(const one of [found.board,target].sort()) {
     // Each locked as lockedBoard locks it (its place in the board's line taken then), and only when the person is a Member
     // or Admin of it (#1370); a board to move to that they do not read is no board they may name.
     try { await lockedBoard(db,by,one); }
     catch(error) { throw one===target&&error instanceof Refused&&error.status===404?new Refused(400,'boardInvalid'):error; }
    }
    [list]=await db.query(`select ${listColumns},l.board_id as board from plan_board.lists l where l.id=$1`,[idOf(listId)]);
    // Moved to a third board while these were being locked: the page reads the board again.
    if(list.board!==found.board&&list.board!==target) throw new Refused(409,'changed');
    if(target!==list.board) to=target;
    // A board an Administrator asked to delete goes with what is on it (#1367): no list crosses between it and a board that
    // stays, so the erasure takes neither one made after the request nor one from before it that was carried out of reach.
    if(to) {
     const erasing=await db.query(`select b.id from plan_board.boards b join public.addon_erasures e on e.company_id=b.company_id
      and e.addon='plan-board' and e.erased_at is null and b.made_at<=e.requested_at where b.id=any($1::uuid[])`,[[list.board,to]]);
     if(erasing.length===1) throw new Refused(409,'erasing');
    }
   } else {
    list=await lockedList(db,by,listId);
    if(!oneChange) throw new Refused(400,'oneChange');
    // An archived list is out of the board: it is renamed, placed or restored, and nothing on its menu reaches it.
    if(list.archivedAt&&!['name','position','archived'].includes(field)) throw notFound();
   }
   const about={board:list.board,list:list.id};
   /** @type {Array<{id:string,position:number}>|null} */
   let spreadOut=null;
   /** @param {string} column @param {unknown} value @param {string} kind @param {string} name the field's name in the activity */
   const set=async(column,value,kind,name=field)=>{
    await db.query(`update plan_board.lists set ${column}=$2 where id=$1`,[list.id,value]);
    await recordActivity(db,by,{...about,kind,before:{[name]:list[field]},after:{[name]:value}});
   };
   if(field==='name') {
    const name=nameOf(body.name,512);
    if(name!==list.name) await set('name',name,'list.renamed');
   } else if(field==='position') {
    const position=positionOf(body.position);
    if(to) {
     if(list.archivedAt) throw notFound();
     // Its Plan cards follow it (their board is the list's, on update cascade), with their members and reminders; its
     // activity stays the history of both. A label is its board's: each card takes the one of the same name and colour on
     // the board it goes to, made there when there is none (#1372).
     const labelled=await db.query(`delete from plan_board.card_labels x using plan_board.cards c, plan_board.labels l
      where c.id=x.card_id and l.id=x.label_id and c.list_id=$1 returning x.card_id as card,l.name,l.colour,l.created_at`,[list.id]);
     await db.query('update plan_board.lists set board_id=$2,position=$3 where id=$1',[list.id,to,position]);
     /** @type {Map<string,string>} */
     const there=new Map();
     for(const {card,name,colour} of labelled.sort((one,other)=>one.created_at-other.created_at)) {
      const key=`${colour}\n${name}`;
      if(!there.has(key)) {
       const [found]=await db.query('select id from plan_board.labels where board_id=$1 and colour=$2 and name=$3 order by created_at,id limit 1',[to,colour,name]);
       if(found) there.set(key,found.id);
       else {
        const [made]=await db.query('insert into plan_board.labels(company_id,board_id,name,colour,created_by) values ($1,$2,$3,$4,$5) returning id',[by.company,to,name,colour,by.person]);
        await recordActivity(db,by,{board:to,kind:'label.created',after:{label:made.id,name,colour}});
        there.set(key,made.id);
       }
      }
      await db.query('insert into plan_board.card_labels(company_id,board_id,card_id,label_id) values ($1,$2,$3,$4) on conflict do nothing',[by.company,to,card,there.get(key)]);
     }
     const moved={before:{board:list.board,position:list.position},after:{board:to,position}};
     await recordActivity(db,by,{...about,kind:'list.moved',...moved});
     await recordActivity(db,by,{board:to,list:list.id,kind:'list.moved',...moved});
     spreadOut=await spread(db,'lists',to);
    } else if(position!==list.position) {
     await db.query('update plan_board.lists set position=$2 where id=$1',[list.id,position]);
     const change=await recordActivity(db,by,{...about,kind:'list.moved',before:{position:list.position},after:{position}});
     spreadOut=await spreadAfter(db,change,'lists',list.board);
    }
   } else if(field==='archived') {
    if(typeof body.archived!=='boolean') throw new Refused(400,'archivedInvalid');
    if(body.archived!==Boolean(list.archivedAt)) {
     await db.query(`update plan_board.lists set archived_at=${body.archived?'now()':'null'} where id=$1`,[list.id]);
     await recordActivity(db,by,{...about,kind:body.archived?'list.archived':'list.restored',before:{archived:!body.archived},after:{archived:body.archived}});
    }
   } else if(field==='colour') {
    if(body.colour!==null&&!listColours.includes(/** @type {any} */(body.colour))) throw new Refused(400,'colourInvalid');
    if(body.colour!==list.colour) await set('colour',body.colour,'list.colourChanged');
   } else if(field==='collapsed'||field==='pinned') {
    if(typeof body[field]!=='boolean') throw new Refused(400,`${field}Invalid`);
    if(body[field]!==list[field]) await set(field,body[field],`list.${field==='collapsed'?body[field]?'collapsed':'expanded':body[field]?'pinned':'unpinned'}`);
   } else if(field==='cardLimit') {
    const limit=body.cardLimit;
    if(limit!==null&&!(Number.isInteger(limit)&&/** @type {number} */(limit)>=1&&/** @type {number} */(limit)<=largestLimit)) throw new Refused(400,'limitInvalid');
    if(limit!==list.cardLimit) await set('card_limit',limit,'list.limitChanged');
   } else {
    if(typeof body.watching!=='boolean') throw new Refused(400,'watchingInvalid');
    const changed=body.watching
     ?await db.query('insert into plan_board.list_watchers(company_id,list_id,person_id) values ($1,$2,$3) on conflict do nothing returning list_id',[by.company,list.id,by.person])
     :await db.query('delete from plan_board.list_watchers where list_id=$1 and person_id=$2 returning list_id',[list.id,by.person]);
    if(changed.length) await recordActivity(db,by,{...about,kind:body.watching?'list.watched':'list.unwatched',before:{watching:!body.watching},after:{watching:body.watching}});
   }
   const [changed]=await db.query(`select ${listColumns},l.board_id as board,exists(select 1 from plan_board.list_watchers w where w.list_id=l.id and w.person_id=$2) as watching
    from plan_board.lists l where l.id=$1`,[list.id,by.person]);
   return spreadOut?{...changed,spreadOut}:changed;
  }),

  /**
   * A copy of a list, by the name given, right after it on its board, with a copy of each of its open Plan cards in the
   * same order; its colour and card limit come with it. The copy is an activity entry, and so is each card made.
   * @param {Asker} by @param {string} listId @param {{name?:unknown,board?:unknown}} body
   */
  copyList:(by,listId,body)=>inCompany(by.company,async db=>{
   const list=await lockedList(db,by,listId,body.board);
   if(list.archivedAt) throw notFound();
   const name=nameOf(body.name,512);
   const [{next}]=await db.query('select min(position) as next from plan_board.lists where board_id=$1 and position>$2',[list.board,list.position]);
   const position=next===null?list.position+step:(list.position+next)/2;
   const [copy]=await db.query(`insert into plan_board.lists as l(company_id,board_id,name,position,colour,card_limit,created_by) values ($1,$2,$3,$4,$5,$6,$7) returning ${listColumns}`,
    [by.company,list.board,name,position,list.colour,list.cardLimit,by.person]);
   await recordActivity(db,by,{board:list.board,list:copy.id,kind:'list.copied',before:{list:list.id,name:list.name},after:{name,position}});
   // Each card copied on its own, so its entry names the very card it was copied from.
   const cards=[];
   for(const source of await db.query('select id from plan_board.cards where list_id=$1 and archived_at is null order by position,created_at,id',[list.id])) {
    // With its dates, its members and its labels (#1372).
    const [made]=await db.query(`insert into plan_board.cards as c(company_id,board_id,list_id,name,position,start_at,due_at,complete,repeat,repeat_zone,reminder,created_by)
     select company_id,board_id,$2,name,position,start_at,due_at,complete,repeat,repeat_zone,reminder,$3 from plan_board.cards where id=$1 returning id`,[source.id,copy.id,by.person]);
    await db.query(`insert into plan_board.card_members(company_id,board_id,card_id,person_id,added_by,added_at)
     select company_id,board_id,$2,person_id,$3,added_at from plan_board.card_members where card_id=$1`,[source.id,made.id,by.person]);
    await db.query(`insert into plan_board.card_labels(company_id,board_id,card_id,label_id)
     select company_id,board_id,$2,label_id from plan_board.card_labels where card_id=$1`,[source.id,made.id]);
    const card=await cardRead(db,made.id);
    await recordActivity(db,by,{board:list.board,list:copy.id,card:card.id,kind:'card.created',after:{name:card.name,list:copy.id,position:card.position,copiedFrom:source.id}});
    cards.push(card);
   }
   const spreadOut=await spread(db,'lists',list.board);
   const [made]=spreadOut?await db.query(`select ${listColumns} from plan_board.lists l where l.id=$1`,[copy.id]):[copy];
   return {...made,watching:false,cards,...spreadOut?{spreadOut}:{}};
  }),

  /**
   * Every open Plan card of a list moved to the end of another open list of its board, in the order they were in; each
   * card moved is an activity entry.
   * @param {Asker} by @param {string} listId @param {{list?:unknown,board?:unknown}} body
   */
  moveAllCards:(by,listId,body)=>inCompany(by.company,async db=>{
   const list=await lockedList(db,by,listId,body.board);
   if(list.archivedAt) throw notFound();
   if(typeof body.list!=='string'||!uuid.test(body.list)) throw new Refused(400,'listInvalid');
   const [target]=await db.query('select id from plan_board.lists where id=$1 and board_id=$2 and archived_at is null and id<>$3',[body.list.toLowerCase(),list.board,list.id]);
   if(!target) throw new Refused(400,'listInvalid');
   const [{last}]=await db.query('select max(position) as last from plan_board.cards where list_id=$1 and archived_at is null',[target.id]);
   const cards=await db.query('select id,position from plan_board.cards where list_id=$1 and archived_at is null order by position,created_at,id',[list.id]);
   /** @type {Array<{id:string,position:number}>} */
   const moved=[];
   for(const [index,card] of cards.entries()) {
    const position=last===null?origin+index*step:last+(index+1)*step;
    await db.query('update plan_board.cards set list_id=$2,position=$3 where id=$1',[card.id,target.id,position]);
    await recordActivity(db,by,{board:list.board,list:target.id,card:card.id,kind:'card.moved',before:{list:list.id,position:card.position},after:{list:target.id,position}});
    moved.push({id:card.id,position});
   }
   return {list:target.id,cards:moved};
  }),

  /**
   * A list's open Plan cards sorted: by the date they were made, newest or oldest first, by name, or by due date (the
   * cards with none last). The sort is one activity entry, with the order before and after; a sort that changes no
   * card's place writes nothing.
   * @param {Asker} by @param {string} listId @param {{by?:unknown,board?:unknown}} body
   */
  sortCards:(by,listId,body)=>inCompany(by.company,async db=>{
   const list=await lockedList(db,by,listId,body.board);
   if(list.archivedAt) throw notFound();
   const order=typeof body.by==='string'&&Object.hasOwn(sorts,body.by)?sorts[/** @type {keyof typeof sorts} */(body.by)]:null;
   if(!order) throw new Refused(400,'sortInvalid');
   const was=(await db.query('select id from plan_board.cards c where list_id=$1 and archived_at is null order by position,created_at,id',[list.id])).map(row=>row.id);
   const now=(await db.query(`select id from plan_board.cards c where list_id=$1 and archived_at is null order by ${order},c.position,c.created_at,c.id`,[list.id])).map(row=>row.id);
   if(now.every((id,index)=>id===was[index])) return {cards:[]};
   const cards=await db.query(`update plan_board.cards t set position=$2::float8+(s.n-1)*$3::float8
    from unnest($4::uuid[]) with ordinality as s(id,n) where t.id=s.id and t.list_id=$1 returning t.id,t.position`,[list.id,origin,step,now]);
   cards.sort((a,b)=>a.position-b.position);
   await recordActivity(db,by,{board:list.board,list:list.id,kind:'list.sorted',before:{order:was},after:{by:body.by,order:now}});
   return {cards};
  }),

  /**
   * A list's open Plan cards archived: all of them, or only the complete ones. Each card archived is an activity entry.
   * @param {Asker} by @param {string} listId @param {{which?:unknown,board?:unknown}} body
   */
  archiveCards:(by,listId,body)=>inCompany(by.company,async db=>{
   const list=await lockedList(db,by,listId,body.board);
   if(list.archivedAt) throw notFound();
   if(body.which!=='all'&&body.which!=='complete') throw new Refused(400,'whichInvalid');
   const cards=await db.query(`update plan_board.cards set archived_at=now() where list_id=$1 and archived_at is null${body.which==='complete'?' and complete':''} returning id`,[list.id]);
   for(const card of cards) {
    await recordActivity(db,by,{board:list.board,list:list.id,card:card.id,kind:'card.archived',before:{archived:false},after:{archived:true}});
   }
   return {cards:cards.map(card=>card.id)};
  }),

  /**
   * A new Plan card in an open list: at its end (the default), at its top, or at the position between two of its cards
   * that the composer below a card sends.
   * @param {Asker} by @param {string} listId @param {{name?:unknown,at?:unknown,position?:unknown}} body
   */
  addCard:(by,listId,body)=>inCompany(by.company,async db=>{
   const list=await lockedList(db,by,listId);
   if(list.archivedAt) throw notFound();
   const name=nameOf(body.name,16384);
   if(body.at!==undefined&&body.at!=='top'&&body.at!=='end') throw new Refused(400,'atInvalid');
   if(body.at!==undefined&&body.position!==undefined) throw new Refused(400,'oneChange');
   const [{first,last}]=await db.query('select min(position) as first,max(position) as last from plan_board.cards where list_id=$1 and archived_at is null',[list.id]);
   const position=body.position!==undefined?positionOf(body.position):first===null?origin:body.at==='top'?first/2:last+step;
   const [card]=await db.query(`insert into plan_board.cards as c(company_id,board_id,list_id,name,position,created_by) values ($1,$2,$3,$4,$5,$6) returning ${cardColumns}`,[by.company,list.board,list.id,name,position,by.person]);
   const change=await recordActivity(db,by,{board:list.board,list:list.id,card:card.id,kind:'card.created',after:{name,list:list.id,position}});
   const spreadOut=await spreadAfter(db,change,'cards',list.id);
   if(!spreadOut) return card;
   const [made]=await db.query(`select ${cardColumns} from plan_board.cards c where c.id=$1`,[card.id]);
   return {...made,spreadOut};
  }),

  /**
   * One change to a Plan card (#1368, #1372), each its own activity entry, and a change to what it already is writes
   * nothing:
   * - `{list?, position}`: moved to a position in its own list or in another open list of its board;
   * - `{name}`: its title;
   * - `{dates:{start, due, repeat, reminder, zone}}`: its dates as the dates popover saves them, all four at once, each
   *   one that changed an entry (null takes one off); a repeating rule needs the time zone it was set in;
   * - `{complete, due}`: its due date marked done or not, naming the due date the person saw. A repeating card marked
   *   done is not left done: its due date (and its start, by as much) moves to the next one, written as `card.repeated`.
   *   A mark sent for a due date the card no longer has (two people marking one occurrence, or a retry after a lost
   *   answer) changes nothing, so no occurrence is skipped.
   * A card in an archived list is out of the board, and is not changed.
   * @param {Asker} by @param {string} cardId @param {{list?:unknown,position?:unknown,name?:unknown,dates?:unknown,complete?:unknown,due?:unknown}} body
   */
  changeCard:(by,cardId,body)=>inCompany(by.company,async db=>{
   const card=await lockedCard(db,by,cardId);
   const asked=['position','name','dates','complete'].filter(field=>body[/** @type {'name'} */(field)]!==undefined);
   if(asked.length!==1||(body.list!==undefined&&asked[0]!=='position')||(body.due!==undefined&&asked[0]!=='complete')) throw new Refused(400,'oneChange');
   const about=aboutCard(card);
   if(body.name!==undefined) {
    const name=nameOf(body.name,16384);
    if(name!==card.name) {
     await db.query('update plan_board.cards set name=$2 where id=$1',[card.id,name]);
     await recordActivity(db,by,{...about,kind:'card.renamed',before:{name:card.name},after:{name}});
    }
    return cardRead(db,card.id);
   }
   if(body.dates!==undefined) {
    await changeDates(db,by,card,body.dates);
    return cardRead(db,card.id);
   }
   if(body.complete!==undefined) {
    if(typeof body.complete!=='boolean') throw new Refused(400,'completeInvalid');
    if(!card.due_at) throw new Refused(400,'dueMissing');
    const seen=dateOf(body.due??'','dueInvalid');
    if(body.complete===card.complete||seen?.getTime()!==card.due_at.getTime()) return cardRead(db,card.id);
    if(body.complete&&card.repeat) {
     const due=nextDue(card.due_at,card.repeat,card.repeat_zone);
     const start=card.start_at?new Date(card.start_at.getTime()+due.getTime()-card.due_at.getTime()):null;
     await db.query('update plan_board.cards set due_at=$2,start_at=$3 where id=$1',[card.id,due,start]);
     await recordActivity(db,by,{...about,kind:'card.repeated',before:{start:iso(card.start_at),due:iso(card.due_at)},after:{start:iso(start),due:iso(due),repeat:card.repeat}});
    } else {
     await db.query('update plan_board.cards set complete=$2 where id=$1',[card.id,body.complete]);
     await recordActivity(db,by,{...about,kind:'card.completed',before:{complete:card.complete},after:{complete:body.complete}});
    }
    return cardRead(db,card.id);
   }
   const position=positionOf(body.position);
   const target=body.list===undefined?card.list:typeof body.list==='string'?idOf(body.list):(()=>{ throw new Refused(400,'listInvalid'); })();
   const [list]=await db.query('select id from plan_board.lists where id=$1 and board_id=$2 and archived_at is null',[target,card.board]);
   if(!list) throw new Refused(400,'listInvalid');
   /** @type {Array<{id:string,position:number}>|null} */
   let spreadOut=null;
   if(target!==card.list||position!==card.position) {
    await db.query('update plan_board.cards set list_id=$2,position=$3 where id=$1',[card.id,target,position]);
    const change=await recordActivity(db,by,{board:card.board,list:target,card:card.id,kind:'card.moved',before:{list:card.list,position:card.position},after:{list:target,position}});
    spreadOut=await spreadAfter(db,change,'cards',target);
   }
   const moved=await cardRead(db,card.id);
   return spreadOut?{...moved,spreadOut}:moved;
  }),

  /**
   * A person made a member of a Plan card (#1372): one of the people of the Company the board is in. Already a member,
   * nothing is written.
   * @param {Asker} by @param {string} cardId @param {{person?:unknown}} body
   */
  addCardMember:(by,cardId,body)=>inCompany(by.company,async db=>{
   const card=await lockedCard(db,by,cardId);
   if(typeof body.person!=='string'||!uuid.test(body.person)) throw new Refused(400,'personInvalid');
   const person=body.person.toLowerCase();
   // One who reads the board (#1370): a private board's cards are for its own people.
   const [known]=await db.query(`select 1 from plan_board.people p where p.company_id=$1 and p.person_id=$3 and ${readsBoard}`,[by.company,card.board,person]);
   if(!known) throw new Refused(400,'personInvalid');
   const added=await db.query(`insert into plan_board.card_members(company_id,board_id,card_id,person_id,added_by) values ($1,$2,$3,$4,$5)
    on conflict do nothing returning person_id`,[by.company,card.board,card.id,person,by.person]);
   if(added.length) await recordActivity(db,by,{...aboutCard(card),kind:'card.member_added',after:{person}});
   return cardRead(db,card.id);
  }),
  /** A member taken off a Plan card. Not a member, nothing is written. @param {Asker} by @param {string} cardId @param {string} person */
  removeCardMember:(by,cardId,person)=>inCompany(by.company,async db=>{
   const card=await lockedCard(db,by,cardId);
   const gone=await db.query('delete from plan_board.card_members where card_id=$1 and person_id=$2 returning person_id',[card.id,idOf(person)]);
   if(gone.length) await recordActivity(db,by,{...aboutCard(card),kind:'card.member_removed',before:{person:gone[0].person_id}});
   return cardRead(db,card.id);
  }),

  /** A label of the card's board put on a Plan card. Already on it, nothing is written. @param {Asker} by @param {string} cardId @param {{label?:unknown}} body */
  addCardLabel:(by,cardId,body)=>inCompany(by.company,async db=>{
   const card=await lockedCard(db,by,cardId);
   if(typeof body.label!=='string'||!uuid.test(body.label)) throw new Refused(400,'labelInvalid');
   const [label]=await db.query(`select ${labelColumns} from plan_board.labels where id=$1 and board_id=$2`,[body.label.toLowerCase(),card.board]);
   if(!label) throw new Refused(400,'labelInvalid');
   const added=await db.query(`insert into plan_board.card_labels(company_id,board_id,card_id,label_id) values ($1,$2,$3,$4)
    on conflict do nothing returning label_id`,[by.company,card.board,card.id,label.id]);
   if(added.length) await recordActivity(db,by,{...aboutCard(card),kind:'card.label_added',after:{label:label.id,name:label.name,colour:label.colour}});
   return cardRead(db,card.id);
  }),
  /** A label taken off a Plan card. Not on it, nothing is written. @param {Asker} by @param {string} cardId @param {string} labelId */
  removeCardLabel:(by,cardId,labelId)=>inCompany(by.company,async db=>{
   const card=await lockedCard(db,by,cardId);
   const [label]=await db.query(`select ${labelColumns} from plan_board.labels l join plan_board.card_labels x on x.label_id=l.id where x.card_id=$1 and l.id=$2`,[card.id,idOf(labelId)]);
   if(label) {
    await db.query('delete from plan_board.card_labels where card_id=$1 and label_id=$2',[card.id,label.id]);
    await recordActivity(db,by,{...aboutCard(card),kind:'card.label_removed',before:{label:label.id,name:label.name,colour:label.colour}});
   }
   return cardRead(db,card.id);
  }),

  // ---------- a Plan card's attachments, cover and stickers (#1375) ----------

  /**
   * A file or a link attached to an open Plan card (story 45): a file the gate stored for the request, by the name it was
   * sent with, or a link by its address and the display text it shows (its address when none is given). With `cover`,
   * the file is an image the card's cover is made of (story 46): it is attached, then made the cover. An activity entry.
   * @param {Asker} by @param {string} cardId @param {{stored?:Stored|null,name?:unknown,url?:unknown,cover?:boolean}} asked
   */
  attach:(by,cardId,{stored=null,name,url,cover=false})=>inCompany(by.company,async db=>{
   const card=await lockedCard(db,by,cardId);
   let row;
   if(stored) {
    // A board an Administrator asked to delete (#1367) takes no new file: gtmworks's worker deletes the Company's files
    // stored up to the request, so one stored after it on a board that goes would be left behind.
    const erasing=await db.query(`select 1 from plan_board.boards b join public.addon_erasures e on e.company_id=b.company_id
     and e.addon='plan-board' and e.erased_at is null and b.made_at<=e.requested_at where b.id=$1`,[card.board]);
    if(erasing.length) throw new Refused(409,'erasing');
    const said=attachmentName(name);
    if(cover&&!imageTypes.includes(stored.type)) throw new Refused(400,'notImage');
    [row]=await db.query(`insert into plan_board.attachments as a(company_id,board_id,card_id,name,file,type,size,created_by) values ($1,$2,$3,$4,$5,$6,$7,$8)
     returning ${attachmentColumns}`,[by.company,card.board,card.id,said,stored.id,stored.type,stored.size,by.person]);
   } else {
    if(cover) throw new Refused(400,'notImage');
    const link=linkOf(url);
    const typed=typeof name==='string'?name.replace(/\s+/g,' ').trim():'';
    const said=typed?attachmentName(typed):[...link].slice(0,256).join('');
    [row]=await db.query(`insert into plan_board.attachments as a(company_id,board_id,card_id,name,url,created_by) values ($1,$2,$3,$4,$5,$6)
     returning ${attachmentColumns}`,[by.company,card.board,card.id,said,link,by.person]);
   }
   const attachment=attachmentOf(row);
   await recordActivity(db,by,{...aboutCard(card),kind:'card.attachment_added',after:{attachment}});
   if(cover) await coverSet(db,by,card,{attachment:attachment.id,colour:null,size:card.cover_size});
   return {...await cardRead(db,card.id),attachment:attachment.id};
  }),
  /** An attachment renamed (a link's display text changed). @param {Asker} by @param {string} id @param {{name?:unknown}} body */
  renameAttachment:(by,id,body)=>inCompany(by.company,async db=>{
   const {card,attachment}=await lockedAttachment(db,by,id);
   const name=attachmentName(body.name);
   if(name!==attachment.name) {
    await db.query('update plan_board.attachments set name=$2 where id=$1',[attachment.id,name]);
    await recordActivity(db,by,{...aboutCard(card),kind:'card.attachment_renamed',before:{attachment:attachment.id,name:attachment.name},after:{attachment:attachment.id,name}});
   }
   return cardRead(db,card.id);
  }),
  /**
   * An attachment deleted from its card, and the card's cover with it when it was the cover. The answer names the file to
   * delete from storage. @param {Asker} by @param {string} id @returns {Promise<{card:any,drop:string[]}>}
   */
  deleteAttachment:(by,id)=>inCompany(by.company,async db=>{
   const {card,attachment}=await lockedAttachment(db,by,id);
   await db.query('delete from plan_board.attachments where id=$1',[attachment.id]);
   await recordActivity(db,by,{...aboutCard(card),kind:'card.attachment_deleted',before:{attachment:attachment.id,name:attachment.name}});
   if(card.cover_attachment===attachment.id) await recordActivity(db,by,{...aboutCard(card),kind:'card.cover_changed',
    before:{cover:{attachment:attachment.id,colour:null,size:card.cover_size}},after:{cover:null}});
   return {card:await cardRead(db,card.id),drop:attachment.file?[attachment.file]:[]};
  }),
  /**
   * A card's cover (story 46): one of its image attachments or a colour, and its size, half or full; null takes it off.
   * A size alone changes the size of the cover the card has. An activity entry, with the cover before and after.
   * @param {Asker} by @param {string} cardId @param {{attachment?:unknown,colour?:unknown,size?:unknown}|null} body
   */
  setCover:(by,cardId,body)=>inCompany(by.company,async db=>{
   const card=await lockedCard(db,by,cardId);
   if(body===null) { await coverSet(db,by,card,null); return cardRead(db,card.id); }
   if(body.size!==undefined&&body.size!=='half'&&body.size!=='full') throw new Refused(400,'sizeInvalid');
   const size=/** @type {string} */(body.size??card.cover_size);
   if(body.attachment!==undefined&&body.colour!==undefined) throw new Refused(400,'oneChange');
   if(body.attachment!==undefined) {
    if(typeof body.attachment!=='string'||!uuid.test(body.attachment)) throw new Refused(400,'attachmentInvalid');
    const [image]=await db.query('select id,type from plan_board.attachments where id=$1 and card_id=$2',[body.attachment.toLowerCase(),card.id]);
    if(!image) throw new Refused(400,'attachmentInvalid');
    if(!imageTypes.includes(image.type)) throw new Refused(400,'notImage');
    await coverSet(db,by,card,{attachment:image.id,colour:null,size});
   } else if(body.colour!==undefined) {
    if(!coverColours.includes(/** @type {any} */(body.colour))) throw new Refused(400,'colourInvalid');
    await coverSet(db,by,card,{attachment:null,colour:/** @type {string} */(body.colour),size});
   } else {
    if(body.size===undefined) throw new Refused(400,'oneChange');
    if(!card.cover_attachment&&!card.cover_colour) throw new Refused(400,'noCover');
    await coverSet(db,by,card,{attachment:card.cover_attachment,colour:card.cover_colour,size});
   }
   return cardRead(db,card.id);
  }),

  /**
   * Who may read a file (#1375): an attachment's file, whoever reads its board; a person's uploaded sticker, that person,
   * and whoever reads a board where it is placed on a card. Its name, type and size; the missing page for anyone else.
   * @param {Asker} by @param {string} file the file's id in storage
   */
  fileOf:(by,file)=>inCompany(by.company,async db=>{
   const id=idOf(file);
   const [attached]=await db.query('select board_id as board,name,type,size from plan_board.attachments where file=$1 and company_id=$2',[id,by.company]);
   if(attached) { await readBoard(db,by,attached.board); return {name:attached.name,type:attached.type,size:Number(attached.size)}; }
   const [upload]=await db.query('select id,person_id as person,type from plan_board.sticker_uploads where file=$1 and company_id=$2',[id,by.company]);
   if(!upload) throw notFound();
   const named={name:`sticker.${upload.type.slice(6)}`,type:upload.type,size:null};
   if(by.person&&upload.person===by.person) return named;
   for(const {board} of await db.query('select distinct board_id as board from plan_board.card_stickers where upload=$1',[upload.id])) {
    if((await accessOf(db,by,board)).reads) return named;
   }
   throw notFound();
  }),

  /** The stickers the person uploaded, newest first (story 47). @param {Asker} by */
  myStickers:by=>inCompany(by.company,async db=>db.query(`select id,file,type from plan_board.sticker_uploads where company_id=$1 and person_id=$2
   order by created_at desc,id`,[by.company,by.person])),
  /** A sticker the person uploaded: an image the gate stored for the request. @param {Asker} by @param {Stored|null} stored */
  uploadSticker:(by,stored)=>inCompany(by.company,async db=>{
   if(!stored) throw new Refused(400,'fileMissing');
   if(!imageTypes.includes(stored.type)) throw new Refused(400,'notImage');
   const [row]=await db.query(`insert into plan_board.sticker_uploads(company_id,person_id,file,type) values ($1,$2,$3,$4) returning id,file,type`,
    [by.company,by.person,stored.id,stored.type]);
   return row;
  }),
  /**
   * A sticker the person uploaded deleted, and from every card it was placed on, each an activity entry of its board.
   * The answer names the file to delete from storage. @param {Asker} by @param {string} id @returns {Promise<{id:string,drop:string[]}>}
   */
  deleteSticker:(by,id)=>inCompany(by.company,async db=>{
   const [upload]=await db.query('select id,file from plan_board.sticker_uploads where id=$1 and company_id=$2 and person_id=$3',[idOf(id),by.company,by.person]);
   if(!upload) throw notFound();
   const placed=await db.query('select distinct board_id as board from plan_board.card_stickers where upload=$1 order by 1',[upload.id]);
   // Each board it is on locked, in order, so its removal from each is in that board's line of changes.
   for(const {board} of placed) { await db.query('select id from plan_board.boards where id=$1 for update',[board]); db.took(board); }
   const gone=await db.query(`delete from plan_board.card_stickers s using plan_board.cards c where s.upload=$1 and c.id=s.card_id
    returning s.id,s.board_id as board,s.card_id as card,c.list_id as list`,[upload.id]);
   for(const one of gone) await recordActivity(db,by,{board:one.board,list:one.list,card:one.card,kind:'card.sticker_removed',before:{sticker:one.id}});
   await db.query('delete from plan_board.sticker_uploads where id=$1',[upload.id]);
   return {id:upload.id,drop:[upload.file]};
  }),
  /**
   * A sticker placed on an open Plan card's front (story 47): one of gtmworks's own by its name, or one the person
   * uploaded, where its centre stands and how far it is turned. At most 30 on a card. An activity entry.
   * @param {Asker} by @param {string} cardId @param {Record<string,unknown>} body
   */
  placeSticker:(by,cardId,body)=>inCompany(by.company,async db=>{
   const card=await lockedCard(db,by,cardId);
   const place=stickerPlace(body);
   let upload=null, sticker=null;
   if(body.upload!==undefined) {
    if(body.sticker!==undefined||typeof body.upload!=='string'||!uuid.test(body.upload)) throw new Refused(400,'stickerInvalid');
    [upload]=await db.query('select id from plan_board.sticker_uploads where id=$1 and company_id=$2 and person_id=$3',[body.upload.toLowerCase(),by.company,by.person]);
    if(!upload) throw new Refused(400,'stickerInvalid');
   } else if(isOwnSticker(body.sticker)) sticker=body.sticker;
   else throw new Refused(400,'stickerInvalid');
   const [{count}]=await db.query('select count(*)::int as count from plan_board.card_stickers where card_id=$1',[card.id]);
   if(count>=largestStickers) throw new Refused(409,'tooManyStickers');
   const [made]=await db.query(`with s as (insert into plan_board.card_stickers(company_id,board_id,card_id,sticker,upload,x,y,rotate,placed_by)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *) select ${stickerColumns} from s`,[by.company,card.board,card.id,sticker,upload?.id??null,place.x,place.y,place.rotate,by.person]);
   await recordActivity(db,by,{...aboutCard(card),kind:'card.sticker_placed',after:{sticker:made}});
   return {...await cardRead(db,card.id),sticker:made.id};
  }),
  /** A placed sticker moved or turned on its card's front. @param {Asker} by @param {string} id @param {Record<string,unknown>} body */
  moveSticker:(by,id,body)=>inCompany(by.company,async db=>{
   const {card,sticker}=await lockedSticker(db,by,id);
   if(body.x===undefined&&body.y===undefined&&body.rotate===undefined) throw new Refused(400,'placeInvalid');
   const place=stickerPlace(body,sticker);
   if(place.x!==sticker.x||place.y!==sticker.y||place.rotate!==sticker.rotate) {
    await db.query('update plan_board.card_stickers set x=$2,y=$3,rotate=$4 where id=$1',[sticker.id,place.x,place.y,place.rotate]);
    await recordActivity(db,by,{...aboutCard(card),kind:'card.sticker_moved',before:{sticker:sticker.id,x:sticker.x,y:sticker.y,rotate:sticker.rotate},
     after:{sticker:sticker.id,...place}});
   }
   return cardRead(db,card.id);
  }),
  /** A placed sticker taken off its card's front. @param {Asker} by @param {string} id */
  removeSticker:(by,id)=>inCompany(by.company,async db=>{
   const {card,sticker}=await lockedSticker(db,by,id);
   await db.query('delete from plan_board.card_stickers where id=$1',[sticker.id]);
   await recordActivity(db,by,{...aboutCard(card),kind:'card.sticker_removed',before:{sticker:sticker.id}});
   return cardRead(db,card.id);
  }),

  /** A new label of a board: one of the thirty colours and a name, which may be empty. @param {Asker} by @param {string} boardId @param {{name?:unknown,colour?:unknown}} body */
  makeLabel:(by,boardId,body)=>inCompany(by.company,async db=>{
   const board=await lockedBoard(db,by,boardId);
   const name=labelName(body.name??''), colour=colourOf(body.colour);
   const [label]=await db.query(`insert into plan_board.labels(company_id,board_id,name,colour,created_by) values ($1,$2,$3,$4,$5) returning ${labelColumns}`,[by.company,board,name,colour,by.person]);
   await recordActivity(db,by,{board,kind:'label.created',after:{label:label.id,name,colour}});
   return label;
  }),
  /** A label's name or colour changed, on every card it is on. @param {Asker} by @param {string} labelId @param {{name?:unknown,colour?:unknown}} body */
  changeLabel:(by,labelId,body)=>inCompany(by.company,async db=>{
   const label=await lockedLabel(db,by,labelId);
   if(body.name===undefined&&body.colour===undefined) throw new Refused(400,'oneChange');
   const name=body.name===undefined?label.name:labelName(body.name), colour=body.colour===undefined?label.colour:colourOf(body.colour);
   if(name!==label.name||colour!==label.colour) {
    await db.query('update plan_board.labels set name=$2,colour=$3 where id=$1',[label.id,name,colour]);
    await recordActivity(db,by,{board:label.board,kind:'label.changed',before:{label:label.id,name:label.name,colour:label.colour},after:{label:label.id,name,colour}});
   }
   return {id:label.id,name,colour};
  }),
  /** A label deleted from its board and every card it was on. @param {Asker} by @param {string} labelId */
  deleteLabel:(by,labelId)=>inCompany(by.company,async db=>{
   const label=await lockedLabel(db,by,labelId);
   await db.query('delete from plan_board.labels where id=$1',[label.id]);
   await recordActivity(db,by,{board:label.board,kind:'label.deleted',before:{label:label.id,name:label.name,colour:label.colour}});
   return {id:label.id};
  }),

  /**
   * The reminders that came due (#1372), for each Company with boards, each in a transaction that names it: a card with
   * a due date not done, whose reminder's time has come, gets one reminder for that due date, for its members. It reaches
   * them as a notification once notifications come (#1377); until then it is recorded. A due date more than a day gone
   * (a reminder set on an old card, or an Add-on stopped for longer) is not reminded of: a reminder is for what is still
   * to be done soon, and a day late it is noise. One Company that fails is written to the log and the next ones are
   * still visited. @returns {Promise<number>} reminders recorded
   */
  async remind() {
   const companies=(await pool.query('select company_id from plan_board.companies')).rows.map(row=>row.company_id);
   let recorded=0;
   for(const company of companies) {
    try { recorded+=await inCompany(company,async db=>(await db.query(`insert into plan_board.reminders(company_id,board_id,card_id,due_at,reminder,people)
     select c.company_id,c.board_id,c.id,c.due_at,c.reminder,
      coalesce((select array_agg(m.person_id order by m.added_at,m.person_id) from plan_board.card_members m where m.card_id=c.id),'{}')
     from plan_board.cards c join plan_board.lists l on l.id=c.list_id
     where c.company_id=$1 and c.reminder is not null and not c.complete and c.archived_at is null and l.archived_at is null
      and c.due_at<=now()+c.reminder*interval '1 minute' and c.due_at>now()-interval '1 day'
     on conflict (card_id,due_at) do nothing returning id`,[company])).length); }
    catch(error) { console.error(`Recording reminders failed for a Company: ${/** @type {Error} */(error).message}`); }
   }
   return recorded;
  },
  /** A card's recorded reminders, newest first. @param {Asker} by @param {string} cardId */
  reminders:(by,cardId)=>inCompany(by.company,async db=>{
   const [card]=await db.query('select board_id as board from plan_board.cards where id=$1 and company_id=$2',[idOf(cardId),by.company]);
   if(!card) throw notFound();
   // Read by whoever reads the board (#1370).
   await readBoard(db,by,card.board);
   return (await db.query(`select r.due_at as "due",r.reminder,r.people,r.at from plan_board.reminders r
    where r.card_id=$1 order by r.id desc`,[idOf(cardId)])).map(row=>({...row,due:iso(row.due),at:iso(row.at)}));
  }),

  /**
   * A board's activity, newest first: each change with its author (their name as gtmworks has it now), its time, what it
   * was about and the values before and after.
   * @param {Asker} by @param {string} boardId @param {{before?:number,limit?:number}} [page]
   */
  activity:(by,boardId,{before,limit=50}={})=>inCompany(by.company,async db=>{
   const board=await readBoard(db,by,boardId);
   // Its invite links and requests to join are left out for anyone but its Admins, as its socket leaves them out.
   return db.query(`select ${entryColumns} from plan_board.activity a
    where a.board_id=$1 and ($2::bigint is null or a.id<$2) and a.kind<>all($4::text[]) order by a.id desc limit $3`,
   [board.id,before??null,Math.min(Math.max(limit,1),200),board.role==='admin'?[]:adminsAlone]);
  }),

  // ---------- who is on a board, and who may see it (#1370) ----------

  /**
   * The board's people as anyone who reads it sees them: its members with their role (an Administrator's or a Viewer's
   * as it acts), its visibility and the asker's own standing. Its Admins see too its invite link and the requests to join.
   * @param {Asker} by @param {string} boardId
   */
  members:(by,boardId)=>inCompany(by.company,async db=>{
   const access=await readBoard(db,by,boardId);
   const members=(await db.query(`select m.person_id as id,coalesce(p.name,'') as name,m.role,p.role as "companyRole" from plan_board.members m
    left join plan_board.people p on p.person_id=m.person_id and p.company_id=$2 where m.board_id=$1 order by m.added_at,m.person_id`,[access.id,by.company]))
    .map(row=>({...row,role:actingRole(row.companyRole,row.role)}));
   const [asked]=by.person?await db.query('select 1 from plan_board.join_requests where board_id=$1 and person_id=$2',[access.id,by.person]):[];
   const answer={visibility:access.visibility,members,you:{id:by.person||null,role:access.role,member:access.member,asked:Boolean(asked)}};
   if(access.role!=='admin') return answer;
   const [link]=await db.query('select token,role from plan_board.invite_links where board_id=$1',[access.id]);
   const requests=await db.query(`select r.person_id as id,coalesce(p.name,'') as name,p.role as "companyRole",r.asked_at as "askedAt" from plan_board.join_requests r
    left join plan_board.people p on p.person_id=r.person_id and p.company_id=$2 where r.board_id=$1 order by r.asked_at,r.person_id`,[access.id,by.company]);
   return {...answer,link:link??null,requests};
  }),

  /**
   * People of the Company a board Admin may invite: not on the board yet, whose name holds what was typed, or whose
   * email is what was typed, whole. Each comes with their Role in the Company, so a Viewer is offered Observer alone.
   * Nobody's email is answered back. @param {Asker} by @param {string} boardId @param {string} typed
   */
  invitable:(by,boardId,typed)=>inCompany(by.company,async db=>{
   const access=await boardFor(db,by,boardId,'admin');
   const said=typed.replace(/\s+/g,' ').trim();
   if(!said) return [];
   return db.query(`select p.person_id as id,p.name,p.role as "companyRole" from plan_board.people p where p.company_id=$2
    and not exists(select 1 from plan_board.members m where m.board_id=$1 and m.person_id=p.person_id)
    and (strpos(lower(p.name),lower($3))>0 or p.email=lower($3)) order by p.name,p.person_id limit 10`,[access.id,by.company,said]);
  }),

  /**
   * A person of the Company put on the board by an Admin, by their id or email, with a role: a Viewer of the Company as
   * an Observer only. One who asked to join is answered so.
   * @param {Asker} by @param {string} boardId @param {{person?:unknown,email?:unknown,role?:unknown}} body
   */
  addMember:(by,boardId,body)=>inCompany(by.company,async db=>{
   const access=await boardFor(db,by,boardId,'admin');
   const role=roleOf(body.role);
   const person=await personOf(db,by,body);
   if(cappedRole(person.companyRole,role)!==role) throw new Refused(400,'viewerObserverOnly');
   const [made]=await db.query(`insert into plan_board.members(company_id,board_id,person_id,role,added_by) values($1,$2,$3,$4,$5)
    on conflict (board_id,person_id) do nothing returning person_id`,[by.company,access.id,person.id,role,by.person]);
   if(!made) throw new Refused(409,'alreadyMember');
   await db.query('delete from plan_board.join_requests where board_id=$1 and person_id=$2',[access.id,person.id]);
   await recordActivity(db,by,{board:access.id,kind:'member.added',after:{person:person.id,role}});
   return {id:person.id,name:person.name,role,companyRole:person.companyRole};
  }),

  /**
   * A member's role changed by an Admin; a Company Viewer is an Observer only, and the board keeps one Admin at least.
   * @param {Asker} by @param {string} boardId @param {string} personId @param {{role?:unknown}} body
   */
  changeMember:(by,boardId,personId,body)=>inCompany(by.company,async db=>{
   const access=await boardFor(db,by,boardId,'admin');
   const role=roleOf(body.role);
   const [member]=await db.query(`select m.person_id as id,m.role,p.role as "companyRole" from plan_board.members m
    left join plan_board.people p on p.person_id=m.person_id and p.company_id=$3 where m.board_id=$1 and m.person_id=$2`,[access.id,idOf(personId),by.company]);
   if(!member) throw notFound();
   if(cappedRole(member.companyRole,role)!==role) throw new Refused(400,'viewerObserverOnly');
   if(member.role===role) return {id:member.id,role};
   if(member.role==='admin'&&await lastAdmin(db,by,access.id,member.id)) throw new Refused(409,'lastAdmin');
   await db.query('update plan_board.members set role=$3 where board_id=$1 and person_id=$2',[access.id,member.id,role]);
   await recordActivity(db,by,{board:access.id,kind:'member.role',before:{person:member.id,role:member.role},after:{person:member.id,role}});
   return {id:member.id,role};
  }),

  /**
   * A member taken off the board: by an Admin, or by themselves, leaving it. The board keeps one Admin at least.
   * @param {Asker} by @param {string} boardId @param {string} personId
   */
  removeMember:(by,boardId,personId)=>inCompany(by.company,async db=>{
   const leaving=Boolean(by.person)&&idOf(personId)===by.person;
   const access=leaving?await accessOf(db,by,boardId,{lock:true}):await boardFor(db,by,boardId,'admin');
   if(leaving&&!access.member) throw notFound();
   const [member]=await db.query('select person_id as id,role from plan_board.members where board_id=$1 and person_id=$2',[access.id,idOf(personId)]);
   if(!member) throw notFound();
   if(member.role==='admin'&&await lastAdmin(db,by,access.id,member.id)) throw new Refused(409,'lastAdmin');
   await db.query('delete from plan_board.members where board_id=$1 and person_id=$2',[access.id,member.id]);
   await recordActivity(db,by,leaving?{board:access.id,kind:'member.left',before:{person:member.id,role:member.role}}
    :{board:access.id,kind:'member.removed',before:{person:member.id,role:member.role}});
   return {id:member.id};
  }),

  /** The board's visibility, changed by an Admin. @param {Asker} by @param {string} boardId @param {{visibility?:unknown}} body */
  changeBoard:(by,boardId,body)=>inCompany(by.company,async db=>{
   const access=await boardFor(db,by,boardId,'admin');
   if(typeof body.visibility!=='string'||!visibilities.includes(/** @type {any} */(body.visibility))) throw new Refused(400,'visibilityInvalid');
   if(body.visibility!==access.visibility) {
    await db.query('update plan_board.boards set visibility=$2 where id=$1',[access.id,body.visibility]);
    await recordActivity(db,by,{board:access.id,kind:'board.visibility',before:{visibility:access.visibility},after:{visibility:body.visibility}});
   }
   return {id:access.id,visibility:body.visibility};
  }),

  /**
   * The board's invite link, made by an Admin with the role it gives (Member or Observer), or its role changed. Its
   * address stays while it lives. @param {Asker} by @param {string} boardId @param {{role?:unknown}} body
   */
  setLink:(by,boardId,body)=>inCompany(by.company,async db=>{
   const access=await boardFor(db,by,boardId,'admin');
   const role=roleOf(body.role,['member','observer']);
   const [was]=await db.query('select token,role from plan_board.invite_links where board_id=$1',[access.id]);
   if(was?.role===role) return was;
   const [link]=await db.query(`insert into plan_board.invite_links(company_id,board_id,token,role,made_by) values($1,$2,$3,$4,$5)
    on conflict (board_id) do update set role=excluded.role returning token,role`,[by.company,access.id,newToken(),role,by.person]);
   await recordActivity(db,by,{board:access.id,kind:'link.made',before:was?{role:was.role}:null,after:{role}});
   return link;
  }),
  /** The board's invite link deleted by an Admin: its address leads nowhere from now on. @param {Asker} by @param {string} boardId */
  deleteLink:(by,boardId)=>inCompany(by.company,async db=>{
   const access=await boardFor(db,by,boardId,'admin');
   const [gone]=await db.query('delete from plan_board.invite_links where board_id=$1 returning role',[access.id]);
   if(!gone) throw notFound();
   await recordActivity(db,by,{board:access.id,kind:'link.deleted',before:{role:gone.role}});
   return {};
  }),

  /**
   * What an invite link of the Company leads to: the board's name and the role it gives the person who opened it (a
   * Viewer of the Company an Observer), and whether they are on it already; the missing page for an address that is
   * no live link. @param {Asker} by @param {string} token
   */
  invitation:(by,token)=>inCompany(by.company,async db=>{
   const [link]=await db.query(`select l.board_id as board,b.name,l.role,m.role as member from plan_board.invite_links l join plan_board.boards b on b.id=l.board_id
    left join plan_board.members m on m.board_id=l.board_id and m.person_id=$3::uuid where l.token=$1 and l.company_id=$2`,[String(token),by.company,by.person||null]);
   if(!link||!by.person) throw notFound();
   return {board:link.board,name:link.name,role:actingRole(by.role,link.role),member:Boolean(link.member)};
  }),
  /**
   * The person joins a board by its invite link, with the role it gives (a Viewer of the Company as an Observer). One
   * already on it keeps their role. @param {Asker} by @param {string} token
   */
  join:(by,token)=>inCompany(by.company,async db=>{
   const linked='select board_id as board,role from plan_board.invite_links where token=$1 and company_id=$2';
   const [found]=await db.query(linked,[String(token),by.company]);
   if(!found||!by.person) throw notFound();
   await db.query('select id from plan_board.boards where id=$1 for update',[found.board]);
   db.took(found.board);
   // Read again under the board's lock: a link deleted or given another role while this waited is the one there is now.
   const [link]=await db.query(linked,[String(token),by.company]);
   if(!link) throw notFound();
   const role=cappedRole(by.role,link.role);
   const [made]=await db.query(`insert into plan_board.members(company_id,board_id,person_id,role,added_by) values($1,$2,$3,$4,$3)
    on conflict (board_id,person_id) do nothing returning role`,[by.company,link.board,by.person,role]);
   if(made) {
    await db.query('delete from plan_board.join_requests where board_id=$1 and person_id=$2',[link.board,by.person]);
    await recordActivity(db,by,{board:link.board,kind:'member.joined',after:{person:by.person,role}});
   }
   return {board:link.board};
  }),

  /**
   * A Member of the Company asks to be on a board they are not on, the board's Admins to answer. A private board can
   * be asked by its address, with nothing of it shown. @param {Asker} by @param {string} boardId
   */
  ask:(by,boardId)=>inCompany(by.company,async db=>{
   if(!by.person) throw notFound();
   const access=await accessOf(db,by,boardId,{lock:true});
   if(access.member) throw new Refused(409,'alreadyMember');
   const [asked]=await db.query(`insert into plan_board.join_requests(company_id,board_id,person_id) values($1,$2,$3)
    on conflict (board_id,person_id) do nothing returning person_id`,[by.company,access.id,by.person]);
   if(asked) await recordActivity(db,by,{board:access.id,kind:'join.asked',after:{person:by.person}});
   return {asked:true};
  }),
  /**
   * An Admin answers a request to join: approved with a role (a Viewer of the Company an Observer only), or declined.
   * @param {Asker} by @param {string} boardId @param {string} personId @param {{role?:unknown}|null} approved null declines
   */
  answer:(by,boardId,personId,approved)=>inCompany(by.company,async db=>{
   const access=await boardFor(db,by,boardId,'admin');
   const [asked]=await db.query(`select r.person_id as id,p.name,p.role as "companyRole" from plan_board.join_requests r
    left join plan_board.people p on p.person_id=r.person_id and p.company_id=$3 where r.board_id=$1 and r.person_id=$2`,[access.id,idOf(personId),by.company]);
   if(!asked) throw notFound();
   if(!approved) {
    await db.query('delete from plan_board.join_requests where board_id=$1 and person_id=$2',[access.id,asked.id]);
    await recordActivity(db,by,{board:access.id,kind:'join.declined',before:{person:asked.id}});
    return {id:asked.id};
   }
   // One who has since left the Company can no longer be put on its board.
   if(!asked.companyRole) throw new Refused(404,'noSuchPerson');
   const role=roleOf(approved.role);
   if(cappedRole(asked.companyRole,role)!==role) throw new Refused(400,'viewerObserverOnly');
   await db.query('delete from plan_board.join_requests where board_id=$1 and person_id=$2',[access.id,asked.id]);
   await db.query(`insert into plan_board.members(company_id,board_id,person_id,role,added_by) values($1,$2,$3,$4,$5)
    on conflict (board_id,person_id) do nothing`,[by.company,access.id,asked.id,role,by.person]);
   await recordActivity(db,by,{board:access.id,kind:'member.added',after:{person:asked.id,role}});
   return {id:asked.id,name:asked.name,role,companyRole:asked.companyRole};
  }),

  /**
   * Deletes each Company's boards an Administrator asked to delete (#1367, public.addon_erasures): the boards made before
   * the request, so a board made after the Add-on was installed again stays, and marks it erased with how many went.
   * gtmworks only records the request; this role, which owns the boards, deletes them. @returns {Promise<number>} requests done
   */
  async erase() {
   const client=await pool.connect();
   try {
    await client.query('begin');
    const {rows}=await client.query("select id from public.addon_erasures where addon='plan-board' and erased_at is null order by id for update skip locked");
    // A board whose insert began before the request may not have committed yet: the lock waits for every insert under
    // way, so the delete below sees it.
    if(rows.length) await client.query('lock table plan_board.boards in share mode');
    for(const row of rows) {
     // The boards' policies let a transaction reach one Company's rows at a time: this request's. A board's lists, Plan
     // cards and activity go with it.
     await client.query("select set_config('plan_board.company',company_id::text,true) from public.addon_erasures where id=$1",[row.id]);
     // The cutoff stays in Postgres, to the microsecond: a JavaScript Date would round it to the millisecond.
     const gone=await client.query(`delete from plan_board.boards b using public.addon_erasures e
      where e.id=$1 and b.company_id=e.company_id and b.made_at<=e.requested_at`,[row.id]);
     // The stickers people uploaded before the request go too (#1375); their files, as every file of the Company stored
     // before it, are deleted from storage by gtmworks's worker (lib/plan-board-files.mjs).
     await client.query(`delete from plan_board.sticker_uploads s using public.addon_erasures e
      where e.id=$1 and s.company_id=e.company_id and s.created_at<=e.requested_at`,[row.id]);
     // The people's own choices made before the request go with them, by the same cutoff (#1372); one set after it stays.
     await client.query(`delete from plan_board.person_settings s using public.addon_erasures e
      where e.id=$1 and s.company_id=e.company_id and s.set_at<=e.requested_at`,[row.id]);
     // When no board of the Company is left (one made after the request stays), its place on the list of Companies goes
     // too; a board made later lists it again.
     if(!(await client.query('select 1 from plan_board.boards b join public.addon_erasures e on e.company_id=b.company_id where e.id=$1 limit 1',[row.id])).rowCount) {
      await client.query('delete from plan_board.companies c using public.addon_erasures e where e.id=$1 and c.company_id=e.company_id',[row.id]);
     }
     await client.query('update public.addon_erasures set erased_at=now(),boards=$2 where id=$1',[row.id,gone.rowCount??0]);
    }
    await client.query('commit');
    return rows.length;
   } catch(error) { await client.query('rollback').catch(()=>{}); throw error; }
   finally { client.release(); }
  },
  end:()=>pool.end(),
 };
}
