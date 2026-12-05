'use client';
import { useCallback, useEffect, useRef } from 'react';

// The Plan board Add-on's page inside gtmworks's frame (#1366). The address follows the Add-on's own pages: each page it
// loads is written into the address bar as the frame's address (/c/<slug>/plan/<page>), replacing the entry the browser
// already made for the page inside, so back and forward walk the Add-on's pages once each and reload and a shared link
// open the same one; a page that changes its address in place (an open Plan card, #1372) fires `planboard:address` on its
// window, and the address bar follows it the same way; a fragment in the frame's address (a comment's link) is passed to the
// page inside once it has loaded. Keyboard focus goes into the page once it has loaded, unless the person had put it elsewhere in
// gtmworks's frame, so a key pressed reaches the Add-on; Tab reaches it from the frame as any control.
// The frame is same-origin with no sandbox: an official Add-on is trusted in the browser as gtmworks's own code (ADR 0045 item 6, #1402).
export function PlanBoardFrame({title,frame,addon,page}:{title:string,frame:string,addon:string,page:string}) {
 const inside=useRef<HTMLIFrameElement>(null);
 const loaded=useCallback(()=>{
  const at=inside.current?.contentWindow;
  if(!at) return;
  let shown:Location;
  try { shown=at.location; } catch { return; }
  if(shown.origin!==window.location.origin) return;
  if(shown.pathname!==addon&&!shown.pathname.startsWith(`${addon}/`)) {
   // A page of gtmworks's own, opened from the Add-on: it is opened in its place, not inside the frame.
   window.location.assign(shown.href);
   return;
  }
  // A link to a place on a page, a Plan card's comment (#1376), reaches the page inside: its address is the frame's, and
  // only the page inside knows the place. The fragment is given to it before the address bar follows the page.
  if(window.location.hash&&!shown.hash) at.location.replace(`${shown.pathname}${shown.search}${window.location.hash}`);
  const follow=()=>{
   let now:Location;
   try { now=at.location; } catch { return; }
   const address=`${frame}${now.pathname.slice(addon.length).replace(/^\/$/,'')}${now.search}${now.hash}`;
   if(address!==`${window.location.pathname}${window.location.search}${window.location.hash}`) window.history.replaceState(window.history.state,'',address);
  };
  follow();
  // A page that changes its own address without loading again (an open Plan card, #1372) says so, and the frame follows.
  at.addEventListener('planboard:address',follow);
  const focused=document.activeElement;
  if(!focused||focused===document.body||focused===inside.current) at.focus();
 },[frame,addon]);
 // A page that finished loading before this frame was hydrated fired its load unheard: it is read once now.
 useEffect(()=>{
  try { if(inside.current?.contentDocument?.readyState==='complete'&&inside.current.contentWindow?.location.href!=='about:blank') loaded(); } catch { /* not readable */ }
 },[loaded]);
 return <main className="plan-board-frame h-full min-h-0">
  <iframe ref={inside} title={title} src={`${addon}${page}`} onLoad={loaded} className="block h-full w-full border-0"/>
 </main>;
}
