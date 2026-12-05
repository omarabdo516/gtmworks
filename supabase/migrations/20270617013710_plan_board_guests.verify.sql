-- #1371: a Guest's standing is read by no role directly; the person asks for their own alone; only the Add-on's role makes
-- a Guest link or ends a Guest's standing; the Add-on reads which Guest link was claimed, and nothing else of a link.
select json_build_object(
 'guests_closed',not has_table_privilege('authenticated','public.company_guests','select')
  and not has_table_privilege('anon','public.company_guests','select')
  and not has_table_privilege('plan_board','public.company_guests','select'),
 'own_standing_asked',has_function_privilege('authenticated','public.is_company_guest(uuid)','execute')
  and has_function_privilege('authenticated','public.guest_companies()','execute')
  and not has_function_privilege('anon','public.guest_companies()','execute'),
 'guest_link_by_the_addon_alone',has_function_privilege('plan_board','public.plan_board_guest_link(uuid,uuid,text,text)','execute')
  and not has_function_privilege('authenticated','public.plan_board_guest_link(uuid,uuid,text,text)','execute')
  and not has_function_privilege('anon','public.plan_board_guest_link(uuid,uuid,text,text)','execute'),
 'end_guest_by_the_addon_alone',has_function_privilege('plan_board','public.plan_board_end_guest(uuid,uuid,uuid)','execute')
  and not has_function_privilege('authenticated','public.plan_board_end_guest(uuid,uuid,uuid)','execute'),
 'guest_links_read_only',has_table_privilege('plan_board','plan_board.guest_links','select')
  and not has_table_privilege('plan_board','plan_board.guest_links','insert')
  and not has_table_privilege('authenticated','plan_board.guest_links','select'),
 'links_closed_to_the_role',not has_table_privilege('plan_board','public.company_links','select'),
 'guest_link_has_no_role',(select count(*) from public.company_links where kind='guest' and role is not null)=0
);
