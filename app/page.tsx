import { redirect } from 'next/navigation';
import { setupIsOpen } from '@/lib/first-run';
import { supabase } from '@/lib/supabase';
// Signed in, a person lands on the first Company they are a Member of; a Guest of a Company and nothing more (#1371)
// lands on its Plan board, the one part of gtmworks they reach.
export default async function Index() { const db=await supabase(); const {data:{user}}=await db.auth.getUser(); if(!user) redirect(await setupIsOpen()?'/first-run':'/sign-in'); const {data}=await db.from('companies').select('slug').order('name').limit(1); if(!data?.length) { const {data:guestOf}=await db.rpc('guest_companies'); const first=Array.isArray(guestOf)?guestOf[0]:null; redirect(first?.slug?`/c/${first.slug}/plan`:'/no-company'); } redirect(`/c/${data[0].slug}/home`); }
