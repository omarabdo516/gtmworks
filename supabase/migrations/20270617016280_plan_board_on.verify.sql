-- #1628: the Add-on's role alone asks whether the Plan board is on for a Company, and a Company it is not on for is off.
select json_build_object(
 'asked_by_the_addon_alone',has_function_privilege('plan_board','public.plan_board_on(uuid)','execute')
  and not has_function_privilege('anon','public.plan_board_on(uuid)','execute')
  and not has_function_privilege('authenticated','public.plan_board_on(uuid)','execute')
  and not has_function_privilege('service_role','public.plan_board_on(uuid)','execute'),
 'off_for_no_company',public.plan_board_on('00000000-0000-0000-0000-000000000000') is false
);
