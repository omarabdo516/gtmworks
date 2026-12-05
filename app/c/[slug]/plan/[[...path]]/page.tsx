import { notFound, redirect } from 'next/navigation';
import { getI18n } from '@/lib/i18n-server';
import { companyReader } from '@/lib/company-reader';
import { companyByAddress, planBoardGuestReads, planBoardOn, planBoardPrefix, planBoardPublic, planBoardRuns } from '@/lib/plan-board-gate.mjs';
import { supabase } from '@/lib/supabase';
import Page from '@/app/page-frame';
import { PlanBoardFrame } from './plan-frame';

// The Plan board (#1366, spec #1365, ADR 0045): gtmworks's own frame, the Shell and the page's top bar, with the Plan
// board Add-on's page inside it. The address is the Add-on's own page under /c/<slug>/plan (its root at /c/<slug>/plan,
// its board at /c/<slug>/plan/b/<board>), so back, forward, reload and a shared link land on the same page; the page
// inside is served through the gate at /c/<slug>/plan/addon/<the same page> (lib/plan-board-gate.mjs). Signed out, the
// person signs in and comes back here; a Company they are not a Member of, an install that runs no Add-on, or a Company it
// is not on for (#1367), is the missing page. A board's address is also a public board's (#1370): opened by someone who is
// no Member of the Company, signed in or not, while the board is public, it is the Add-on's page alone, read only, with no
// frame of gtmworks's around it; any other board's address goes to sign-in or the missing page as before.
// A Guest of the Company (#1371) has no Role there, so no Shell: no Conversations, no Agents, no settings. Every address of
// the Plan board is the Add-on's page alone for them, which shows them the boards they are on and nothing else.
export default async function PlanBoardPage({params,searchParams}:{params:Promise<{slug:string,path?:string[]}>,searchParams:Promise<Record<string,string|string[]|undefined>>}) {
 const {slug,path=[]}=await params;
 const query=new URLSearchParams(Object.entries(await searchParams).flatMap(([name,value])=>(Array.isArray(value)?value:value===undefined?[]:[value]).map(one=>[name,one]))).toString();
 const page=`${path.map(segment=>`/${encodeURIComponent(segment)}`).join('')}${query?`?${query}`:''}`;
 /** The frame with nothing of the Company around it: a Guest's, or a public board's read signed out. */
 const alone=async()=>{
  const {t}=await getI18n();
  return <div className="h-dvh"><PlanBoardFrame title={t('planBoard')} frame={`/c/${slug}/plan`} addon={planBoardPrefix(slug)} page={page}/></div>;
 };
 const reader=await companyReader(slug);
 if(reader&&!reader.company&&planBoardRuns()) {
  const db=await supabase();
  const guestOf=await companyByAddress(db,slug);
  if(guestOf?.guest&&await planBoardOn(db,guestOf.id)) {
   // Their boards' list, and a board they are on; any other address is the missing page, as inside.
   const theirs=path.length===0||(path.length===2&&path[0]==='b'&&await planBoardGuestReads(db,slug,reader.user.id,path[1]));
   if(!theirs) notFound();
   return alone();
  }
 }
 if(!reader?.company&&path.length===2&&path[0]==='b'&&await planBoardPublic(await supabase(),slug,path[1])) return alone();
 if(!reader) redirect(`/sign-in?next=${encodeURIComponent(`/c/${slug}/plan${page}`)}`);
 if(!reader.company||!planBoardRuns()||!await planBoardOn(await supabase(),reader.company.id)) notFound();
 const {t}=await getI18n();
 return <Page title={t('planBoard')}>
  <PlanBoardFrame title={t('planBoard')} frame={`/c/${slug}/plan`} addon={planBoardPrefix(slug)} page={page}/>
 </Page>;
}
