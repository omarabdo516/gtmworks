-- #1375 (spec #1365 stories 45 to 47, ADR 0045): the Plan board's files, attachments, uploaded covers and uploaded
-- stickers, kept in the install's storage under their Company, never in the Engine.
--
-- They are in a private bucket of their own, in the Company's folder (`<company>/<file>`). No browser and no role of the
-- app's reaches it: there is no policy on it, so only the server's own key writes, reads and deletes there. gtmworks's
-- gate holds that key (lib/plan-board-gate.mjs, lib/plan-board-files.mjs); the Add-on keeps who may read each file, and
-- asks the gate to store, send or delete one by its answer. A file is at most 10 MiB.
insert into storage.buckets(id,name,public,file_size_limit) values ('plan-board','plan-board',false,10485760)
 on conflict (id) do nothing;

-- Deleting a Company's Plan board data (#1367) deletes its files too: once the Add-on has erased the boards made before
-- the request, the worker deletes every file of the Company stored before it (a file is stored on a board, so one stored
-- before the request was on a board made before it) and marks the request's files erased.
alter table public.addon_erasures add column files_erased_at timestamptz;

-- The erasures whose boards are gone and whose files are not yet, for the worker alone (the server's own role).
create function public.plan_board_files_to_erase() returns table(id bigint, company_id uuid, requested_at timestamptz)
language sql stable security definer set search_path='' as $$
 select e.id,e.company_id,e.requested_at from public.addon_erasures e
 where e.addon='plan-board' and e.erased_at is not null and e.files_erased_at is null order by e.id;
$$;
revoke all on function public.plan_board_files_to_erase() from public;
grant execute on function public.plan_board_files_to_erase() to service_role;

create function public.plan_board_files_erased(erasure bigint) returns void
language sql security definer set search_path='' as $$
 update public.addon_erasures set files_erased_at=now() where id=erasure and addon='plan-board' and erased_at is not null and files_erased_at is null;
$$;
revoke all on function public.plan_board_files_erased(bigint) from public;
grant execute on function public.plan_board_files_erased(bigint) to service_role;
