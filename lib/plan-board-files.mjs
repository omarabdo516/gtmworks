import { randomUUID } from 'node:crypto';
import { supabaseSettings } from './supabase-settings.mjs';
import { fileBucket, largestFile } from '../addons/plan-board/contract.mjs';
import { isUuid } from './uuid.mjs';

// The Plan board's files in the install's storage (#1375, spec #1365 stories 45 to 47, ADR 0045): attachments, uploaded
// covers and uploaded stickers, each in its Company's folder of the private bucket `plan-board`
// (supabase/migrations/20270617013750_plan_board_files.sql), never in the Engine. Only the server's own key reaches the
// bucket. gtmworks's gate (lib/plan-board-gate.mjs) stores, sends and deletes a file on the Add-on's word
// (addons/plan-board/contract.mjs, fileHeaders), always inside the Company the gate let the person in for, so no answer of
// the Add-on reaches another Company's files; the worker deletes a Company's files once its Plan board data is deleted.

/** Where the storage answers and the server's key, read at run time; null where the server has none (a unit test). */
function storageOf(env=process.env) {
 const url=supabaseSettings(env).url, key=env.SUPABASE_SERVICE_ROLE_KEY;
 return url&&key?{url:url.replace(/\/$/,''),key}:null;
}
/** A file's path in the bucket: its Company's folder and its id, both checked. @param {string} company @param {string} id */
function pathOf(company,id) {
 if(!isUuid(company)||!isUuid(id)) throw new Error('A Plan board file is named by its Company and its own id.');
 return `${company.toLowerCase()}/${id.toLowerCase()}`;
}
/** A type a file is kept with: the one the browser gave when it is a plain media type, else bytes. @param {string|null|undefined} type */
export function fileType(type) {
 const said=String(type??'').split(';')[0].trim().toLowerCase();
 return /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/.test(said)?said:'application/octet-stream';
}

/**
 * A file a page sent, stored in its Company's folder under a new id: the id, its size and its type; `tooLarge` when it
 * is past `largestFile` (nothing is kept), and null when the storage did not take it.
 * @param {string} company @param {ReadableStream<Uint8Array>|null} body @param {string|null} type the request's type
 * @returns {Promise<{id:string,size:number,type:string}|{tooLarge:true}|null>}
 */
export async function storeFile(company,body,type,{storage=storageOf(),fetching=fetch}={}) {
 if(!storage) return null;
 /** @type {Uint8Array[]} */
 const parts=[];
 let size=0;
 if(body) {
  const reader=body.getReader();
  for(;;) {
   const {done,value}=await reader.read();
   if(done) break;
   size+=value.byteLength;
   if(size>largestFile) { await reader.cancel().catch(()=>{}); return {tooLarge:true}; }
   parts.push(value);
  }
 }
 const id=randomUUID(), kept=fileType(type);
 const answer=await fetching(`${storage.url}/storage/v1/object/${fileBucket}/${pathOf(company,id)}`,{method:'POST',
  headers:{authorization:`Bearer ${storage.key}`,apikey:storage.key,'content-type':kept,'x-upsert':'false','cache-control':'no-store'},
  body:Buffer.concat(parts),signal:AbortSignal.timeout(60000)}).catch(()=>null);
 if(!answer?.ok) { await answer?.body?.cancel(); return null; }
 await answer.body?.cancel();
 return {id,size,type:kept};
}

/**
 * A file of a Company, as the storage answers it (its body to stream), or null when it is not there.
 * @param {string} company @param {string} id
 */
export async function readFile(company,id,{storage=storageOf(),fetching=fetch}={}) {
 if(!storage||!isUuid(id)) return null;
 const answer=await fetching(`${storage.url}/storage/v1/object/authenticated/${fileBucket}/${pathOf(company,id)}`,{
  headers:{authorization:`Bearer ${storage.key}`,apikey:storage.key},signal:AbortSignal.timeout(60000)}).catch(()=>null);
 if(!answer?.ok||!answer.body) { await answer?.body?.cancel(); return null; }
 return answer;
}

/**
 * Files of a Company deleted from the storage, by their ids; an id that is no id is left alone. Whether they went.
 * @param {string} company @param {string[]} ids
 */
export async function dropFiles(company,ids,{storage=storageOf(),fetching=fetch}={}) {
 const prefixes=ids.filter(id=>isUuid(id)).map(id=>pathOf(company,id));
 if(!storage||!prefixes.length) return false;
 const answer=await fetching(`${storage.url}/storage/v1/object/${fileBucket}`,{method:'DELETE',
  headers:{authorization:`Bearer ${storage.key}`,apikey:storage.key,'content-type':'application/json'},
  body:JSON.stringify({prefixes}),signal:AbortSignal.timeout(30000)}).catch(()=>null);
 await answer?.body?.cancel();
 return Boolean(answer?.ok);
}

/**
 * The worker's pass (#1375): for each Company whose Plan board data an Administrator deleted and the Add-on has erased
 * (public.addon_erasures), every file of its folder stored up to the request goes, and the request's files are marked
 * erased. A file stored after the request (on a board made after it, which stays) stays. One Company that fails is
 * tried again on the next pass. @param {any} db the worker's own client @returns {Promise<number>} files deleted
 */
export async function erasePlanBoardFiles(db,{storage=storageOf(),fetching=fetch}={}) {
 if(!storage) return 0;
 const {data:erasures,error}=await db.rpc('plan_board_files_to_erase');
 if(error) throw new Error(error.message);
 let deleted=0;
 for(const erasure of erasures??[]) {
  const before=new Date(erasure.requested_at).getTime();
  /** @type {string[]} */
  const going=[];
  for(let offset=0;;offset+=1000) {
   const answer=await fetching(`${storage.url}/storage/v1/object/list/${fileBucket}`,{method:'POST',
    headers:{authorization:`Bearer ${storage.key}`,apikey:storage.key,'content-type':'application/json'},
    body:JSON.stringify({prefix:`${String(erasure.company_id).toLowerCase()}/`,limit:1000,offset,sortBy:{column:'name',order:'asc'}}),signal:AbortSignal.timeout(30000)});
   if(!answer.ok) throw new Error(`Listing a Company's Plan board files failed: ${answer.status}`);
   const page=await answer.json();
   for(const file of page) if(file.id&&isUuid(file.name)&&new Date(file.created_at).getTime()<=before) going.push(file.name);
   if(page.length<1000) break;
  }
  for(let index=0;index<going.length;index+=100) {
   if(!await dropFiles(erasure.company_id,going.slice(index,index+100),{storage,fetching})) throw new Error('Deleting a Company\'s Plan board files failed.');
  }
  deleted+=going.length;
  const {error:marked}=await db.rpc('plan_board_files_erased',{erasure:erasure.id});
  if(marked) throw new Error(marked.message);
 }
 return deleted;
}
