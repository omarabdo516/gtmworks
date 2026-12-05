-- #1628: whether the Plan board is on for a Company, asked by the Add-on's own role inside each person's transaction.
--
-- gtmworks's gate lets a request through while the Add-on is on for the Company (public.addons_on), but a request it let
-- through just before an Administrator turned it off can reach the Add-on's database after the Company's data was
-- erased (addons/plan-board/db.mjs, erase), and its write would stay there, to come back on a reinstall. So the Add-on
-- asks again, under the Company's lock that erase takes too, before it reads or writes for a person: true when the
-- Add-on is on for the Company and installed, as the gate's own questions say on; false otherwise. It says nothing
-- else, and no browser may ask it.
create function public.plan_board_on(c uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.company_addons a join public.install_addons i on i.addon=a.addon and i.version is not null
  where a.company_id=c and a.addon='plan-board' and a.turned_on);
$$;
revoke all on function public.plan_board_on(uuid) from public, anon, authenticated, service_role;
grant execute on function public.plan_board_on(uuid) to plan_board;
