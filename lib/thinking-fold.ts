'use client';
import { useSyncExternalStore } from 'react';

// A person's own preference to keep the Agent's thinking folded or open (#1487, spec #1460 C35): kept in their own
// browser, never on the server, as the sites they agreed to load embeds from are (lib/embed-consent.ts). Their last press
// on a thinking block is the preference: open, every finished thinking block opens by default from then on, in every
// Conversation and after a reload; folded, they fold. Folded until they first open one. A browser that keeps nothing
// (a private window, storage refused) remembers it for as long as the page is open.
const key='gtmworks:thinking-open';
const listeners=new Set<()=>void>();
let unkept:boolean|null=null;

const read=()=>{ try { const kept=localStorage.getItem(key); if(kept!==null) return kept==='1'; } catch { /* not kept */ } return unkept??false; };
function subscribe(listener:()=>void) {
 listeners.add(listener);
 // Another tab's press is this one's too.
 const changed=(event:StorageEvent)=>{ if(event.key===key||event.key===null) listener(); };
 window.addEventListener('storage',changed);
 return ()=>{ listeners.delete(listener); window.removeEventListener('storage',changed); };
}

/** Whether this person keeps the thinking open by default. */
export const useThinkingOpen=()=>useSyncExternalStore(subscribe,read,()=>false);

/** Keeps `open` as this person's preference. */
export function keepThinkingOpen(open:boolean) {
 try { localStorage.setItem(key,open?'1':'0'); unkept=null; } catch { unkept=open; }
 for(const listener of listeners) listener();
}
