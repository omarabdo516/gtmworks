import { personOf } from './cookie-session.mjs';
import { routePermission, standingIn } from './route-permissions.mjs';

// The sockets gtmworks's web server carries behind a gate, held while the person's right lasts (#870, #1366): the
// Owner's Engine dashboard (lib/engine-dashboard.mjs) and the Plan board Add-on (lib/plan-board-gate.mjs). The line
// (spec #866, spec #1365): within five seconds of a person's Role being changed, their membership ending or their
// signing out, every such socket they hold on that Company is closed, and a new one is refused at its upgrade. Nothing
// tells the web server of such a change (it is written by the app, by a person's own database session, or straight into
// the database), so the right is asked again: the next ask begins at most `recheckEvery` after the change and is
// answered, or counted as a refusal, within `answerWithin`.
const recheckEvery=2000, answerWithin=2000;

/** A person's sign-in a socket was opened with. @typedef {{token:string,expiresAt:number}} SignedIn */

/**
 * Whether the person a session names may still open a route of a Company: the session is still live with the sign-in
 * (signing out ends it; it runs out at its expiry, and is never refreshed here), and the route-to-permission table's
 * entry for the route's GET still answers for that person. Anything else, a failure to answer included, is no.
 * @param {string} routeFile @returns {(signedIn:SignedIn,company:string)=>Promise<boolean>}
 */
export const routeStillOpen=routeFile=>async(signedIn,company)=>Boolean(await stillSigned(signedIn,routeFile,company));
/** The person a live session names, when the route's entry still answers for them; else null. @param {SignedIn} signedIn @param {string} routeFile @param {string} company */
async function stillSigned(signedIn,routeFile,company) {
 if(Date.now()>=signedIn.expiresAt) return null;
 const signer=await personOf(signedIn.token);
 return signer&&await routePermission(signer.db,routeFile,'GET',company,signer.person)==='allowed'?signer:null;
}
/**
 * Whether the person a session names is still what they were when a socket opened: the route still opens for them, and
 * their Role in the Company is still `role` ('guest' for a Guest of it, #1371). A Role changed either way closes the
 * socket, as what the far side was told of the person is no longer true; so does a Guest's standing ended or a Guest
 * made a Member. `also` is a gate's own further check of the Company, asked with the person's
 * client (the Plan board's: the Add-on is still on for it, #1367).
 * @param {string} routeFile @param {(db:any,company:string)=>Promise<boolean>} [also]
 * @returns {(signedIn:SignedIn,company:string,role:string)=>Promise<boolean>}
 */
export const roleStillOpen=(routeFile,also=async()=>true)=>async(signedIn,company,role)=>{
 const signer=await stillSigned(signedIn,routeFile,company);
 if(!signer) return false;
 return await standingIn(signer.db,company,signer.person)===role&&await also(signer.db,company);
};
/** @param {Promise<boolean>} asked @param {number} within */
const answeredWithin=(asked,within)=>new Promise(resolve=>{
 const late=setTimeout(()=>resolve(false),within);
 asked.then(answer=>{ clearTimeout(late); resolve(answer); },()=>{ clearTimeout(late); resolve(false); });
});

/**
 * The sockets of one gate, held by person and Company. `join` is called with the browser's socket before the far side
 * is asked, so a change made while it answers still closes it; it answers the function the far side's socket is handed
 * to once joined (or null when it was not). Every socket open is kept with the session and the Company it was opened
 * for, and what the gate told the far side when it opened (`told`, such as the person's Role; empty when it told
 * nothing that can change), and that person's right is asked again while any is open or being joined: once it is gone,
 * every one of those sockets is destroyed, which closes both the browser's side and the far side's, and so is every
 * browser socket still waiting for its far side, which stops that wait.
 * @param {(signedIn:SignedIn,company:string,told:string)=>Promise<boolean>} stillOpen
 */
export function heldSockets(stillOpen) {
 /**
  * One person's sockets on one Company: the session they were opened with and the Company, the far sockets open and
  * the browser sockets still waiting for theirs, whether the right is gone, and the next time it is asked.
  * @typedef {{key:string,signedIn:SignedIn,company:string,told:string,sockets:Set<import('node:stream').Duplex>,waiting:Set<import('node:stream').Duplex>,ended:boolean,next:NodeJS.Timeout|null}} Held
  */
 /** Every Held, by its Company and session. @type {Map<string,Held>} */
 const held=new Map();
 /** @param {Held} group */
 const end=group=>{
  group.ended=true;
  if(group.next) clearTimeout(group.next);
  if(held.get(group.key)===group) held.delete(group.key);
  for(const far of group.sockets) far.destroy();
  for(const browser of group.waiting) browser.destroy();
 };
 /** @param {Held} group */
 const ask=async group=>{
  group.next=null;
  if(group.ended) return;
  const started=Date.now();
  if(!await answeredWithin(stillOpen(group.signedIn,group.company,group.told),answerWithin)) { end(group); return; }
  if(group.ended) return;
  if(!group.sockets.size&&!group.waiting.size) { held.delete(group.key); group.ended=true; return; }
  group.next=setTimeout(()=>void ask(group),Math.max(0,recheckEvery-(Date.now()-started)));
 };
 /** @param {SignedIn} signedIn @param {string} company @param {import('node:stream').Duplex} browser @param {string} [told] */
 return (signedIn,company,browser,told='')=>{
  const key=`${company} ${told} ${signedIn.token}`;
  let group=held.get(key);
  if(!group) {
   const made=/** @type {Held} */({key,signedIn,company,told,sockets:new Set(),waiting:new Set(),ended:false,next:null});
   held.set(key,made);
   made.next=setTimeout(()=>void ask(made),recheckEvery);
   group=made;
  }
  const at=group;
  at.waiting.add(browser);
  /** @param {import('node:stream').Duplex|null} far */
  return far=>{
   at.waiting.delete(browser);
   if(!far) return;
   if(at.ended) { far.destroy(); return; }
   at.sockets.add(far);
   far.once('close',()=>at.sockets.delete(far));
  };
 };
}
