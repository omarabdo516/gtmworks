-- #1375: the Plan board's files are in a private bucket no role of the app's reaches, and only the server asks which of
-- them a deleted Company's data leaves to erase.
select json_build_object(
 'bucket_private',exists(select 1 from storage.buckets where id='plan-board' and not public and file_size_limit=10485760),
 'no_policy_on_the_bucket',not exists(select 1 from pg_policies where schemaname='storage' and tablename='objects'
  and (coalesce(qual,'') like '%plan-board%' or coalesce(with_check,'') like '%plan-board%')),
 'erasing_asked_by_the_server_alone',has_function_privilege('service_role','public.plan_board_files_to_erase()','execute')
  and not has_function_privilege('authenticated','public.plan_board_files_to_erase()','execute')
  and not has_function_privilege('anon','public.plan_board_files_to_erase()','execute')
  and has_function_privilege('service_role','public.plan_board_files_erased(bigint)','execute')
  and not has_function_privilege('authenticated','public.plan_board_files_erased(bigint)','execute')
);
