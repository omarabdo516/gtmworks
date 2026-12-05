-- #1371 (spec #1365 story 67 and "People outside the Company", ADR 0045 Consequences): Guests. A board Admin invites a
-- person outside the Company to a Plan board; the invitation is one of gtmworks's invite links, of its own kind
-- ('guest'), and whoever claims it becomes a Guest of the Company: a gtmworks account with no Role there and a Guest
-- standing, kept here (public.company_guests). gtmworks's sign-in lets a Guest reach the Plan board alone; which boards
-- they are on is the Add-on's (plan_board.members). A Company Administrator ends a Guest's standing from the Plan board's
-- Guests page. All of it is about people: who may see what, who invited whom (ADR 0033, ADR 0045 item 2).

-- A Guest's standing in a Company: since when, by which link, and when and by whom it ended. Nobody reads the table
-- itself: the functions below answer the person for their own standing, and the Add-on reads it through its view.
create table public.company_guests (
 company_id uuid not null references public.companies(id) on delete cascade,
 person_id uuid not null references public.people(id) on delete cascade,
 link_id uuid references public.company_links(id) on delete set null,
 added_at timestamptz not null default now(),
 removed_at timestamptz,
 removed_by uuid references public.people(id) on delete set null,
 primary key (company_id, person_id)
);
alter table public.company_guests enable row level security;
revoke all on public.company_guests from public, anon, authenticated, service_role;
comment on table public.company_guests is 'A Guest of a Company: a person with no Role there, invited to Plan boards alone (#1371, ADR 0045).';

-- Someone who becomes a Member of the Company, however they join, is a Guest there no longer: their Role is their
-- standing, and a later removal leaves them with none rather than a Guest standing again. A claim of a Guest link takes the
-- same lock on the Company and person (claim_invite_link), so of the two the later always sees the earlier.
create function public.member_ends_guest() returns trigger language plpgsql security definer set search_path='' as $$
begin
 perform pg_advisory_xact_lock(hashtext(new.company_id::text),hashtext(new.person_id::text));
 update public.company_guests set removed_at=now() where company_id=new.company_id and person_id=new.person_id and removed_at is null;
 return null;
end $$;
revoke all on function public.member_ends_guest() from public, anon, authenticated, service_role;
create trigger member_ends_guest after insert or update of removed_at on public.members
 for each row when (new.removed_at is null) execute function public.member_ends_guest();

-- A Guest link: an invite link of its own kind, with no Role (a Guest has none) and the email the board Admin typed for
-- its label, made by the Add-on for a board Admin (plan_board_guest_link). It is claimed on /join as any invite link is.
alter table public.company_links drop constraint company_links_kind_check;
alter table public.company_links add constraint company_links_kind_check check (kind in ('invite','password','guest'));
alter table public.company_links add constraint company_links_guest_check check (kind<>'guest' or (label is not null and role is null and person_id is null));

alter table public.company_log drop constraint company_log_source_check;
alter table public.company_log add constraint company_log_source_check check (source in ('work_activity','work_comments','member_audit','hermes_agent_audit','company_audit','note_runs','reply_cards','member_invitations','reply_card_answers','channel_permissions','agent_handovers','channel_handover_replies','channel_cards','channel_replies','conversation_archives','channel_archives','engine_dashboard','company_links','conversation_deletes','company_addons','company_guests'));
create sequence public.company_guest_log_seq;
revoke all on sequence public.company_guest_log_seq from public, anon, authenticated, service_role;

-- Whether the signed-in person is a Guest of a Company now.
create function public.is_company_guest(c uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.company_guests g where g.company_id=c and g.person_id=auth.uid() and g.removed_at is null);
$$;
revoke all on function public.is_company_guest(uuid) from public;
grant execute on function public.is_company_guest(uuid) to authenticated;

-- The Companies the signed-in person is a Guest of, with the Plan board on for them: where they land once signed in,
-- and the one way a Guest learns a Company's id from its address (the Companies' own rows are its Members' alone).
create function public.guest_companies() returns table(id uuid, slug text, name text) language sql stable security definer set search_path='' as $$
 select c.id,c.slug,c.name from public.company_guests g join public.companies c on c.id=g.company_id
  join public.company_addons a on a.company_id=c.id and a.addon='plan-board' and a.turned_on
  join public.install_addons i on i.addon=a.addon and i.version is not null
 where g.person_id=auth.uid() and g.removed_at is null
 order by c.name,c.slug;
$$;
revoke all on function public.guest_companies() from public;
grant execute on function public.guest_companies() to authenticated;

-- The Add-ons on for a Company, now answered for its Guests too, of the Plan board alone: it is all a Guest reaches, and
-- which other Add-ons the Company has on is not theirs to know.
create or replace function public.addons_on(c uuid) returns text[] language sql stable security definer set search_path='' as $$
 select coalesce(array_agg(a.addon order by a.addon),'{}') from public.company_addons a join public.install_addons i on i.addon=a.addon
  where a.company_id=c and a.turned_on and i.version is not null
   and (public.is_member(c) or (a.addon='plan-board' and public.is_company_guest(c)));
$$;

-- A Guest link made for a board Admin. The Add-on decides who is a board's Admin and calls this as its own role; here the
-- Company is checked again: the inviter is an active Member who may write (a Viewer is never a board's Admin), the Plan
-- board is on, and the label is the email typed. The link ends in seven days, as the Company's invite links do.
create function public.plan_board_guest_link(c uuid, inviter uuid, label text, link_hash text) returns uuid
language plpgsql security definer set search_path='' as $$
declare made uuid; named text:=btrim(coalesce(label,''));
begin
 if c is null or inviter is null or not exists(select 1 from public.members m where m.company_id=c and m.person_id=inviter and m.removed_at is null and m.role<>'viewer') then
  raise exception 'guestLinkNotAllowed' using errcode='42501'; end if;
 if not exists(select 1 from public.company_addons a where a.company_id=c and a.addon='plan-board' and a.turned_on) then
  raise exception 'guestLinkNotAllowed' using errcode='42501'; end if;
 if length(named) not between 1 and 120 then raise exception 'guestLinkLabel' using errcode='22023'; end if;
 if link_hash is null or link_hash !~ '^[a-f0-9]{64}$' then raise exception 'guestLinkInvalid' using errcode='22023'; end if;
 insert into public.company_links(company_id,kind,secret_hash,made_by,label,ends_at)
  values(c,'guest',link_hash,inviter,named,now()+interval '7 days') returning id into made;
 insert into public.company_log(company_id,actor_id,actor_kind,actor_name,subject,action,details,source,source_id,created_at)
  values(c,inviter,'person',(select name from public.people where id=inviter),'member','guest_link_made',
   jsonb_build_object('label',named,'private','managers'),'company_links',nextval('public.company_link_log_seq'),now());
 return made;
end $$;
revoke all on function public.plan_board_guest_link(uuid,uuid,text,text) from public;
grant execute on function public.plan_board_guest_link(uuid,uuid,text,text) to plan_board;

-- A Guest's standing ended by a Company Administrator, from the Plan board's Guests page. The Add-on takes them off its
-- boards in the same transaction; here the Administrator is checked again. Every Guest link still open for their email is
-- cancelled with it, so a link sent before the removal brings no one back. Someone no longer a Guest (made a Member
-- meanwhile) is refused, so the Add-on's transaction, and what it took them off, is rolled back.
create function public.plan_board_end_guest(c uuid, guest uuid, administrator uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare named text;
begin
 if c is null or administrator is null or not exists(select 1 from public.members m where m.company_id=c and m.person_id=administrator and m.removed_at is null and m.role='owner') then
  raise exception 'guestRemoveNotAllowed' using errcode='42501'; end if;
 -- The links first, then the standing: the order a claim takes them in (claim_invite_link), so the two never wait on
 -- each other in turn.
 update public.company_links l set cancelled_at=now()
  where l.company_id=c and l.kind='guest' and l.used_at is null and l.cancelled_at is null
   and lower(l.label)=(select lower(u.email) from auth.users u where u.id=guest);
 update public.company_guests set removed_at=now(),removed_by=administrator where company_id=c and person_id=guest and removed_at is null;
 if not found then raise exception 'notAGuest' using errcode='P0002'; end if;
 select p.name into named from public.people p where p.id=guest;
 insert into public.company_log(company_id,actor_id,actor_kind,actor_name,subject,person_id,action,details,source,source_id,created_at)
  values(c,administrator,'person',(select name from public.people where id=administrator),'member',guest,'guest_removed',
   jsonb_build_object('person_name',named),'company_guests',nextval('public.company_guest_log_seq'),now());
 return true;
end $$;
revoke all on function public.plan_board_end_guest(uuid,uuid,uuid) from public;
grant execute on function public.plan_board_end_guest(uuid,uuid,uuid) to plan_board;

-- An invite link's page asks whether its link is open; a Guest link answers the Role 'guest'.
create or replace function public.invite_link_open(link_hash text) returns table(company text, role text) language sql stable security definer set search_path='' as $$
 select c.name,case when l.kind='guest' then 'guest' else l.role end from public.company_links l join public.companies c on c.id=l.company_id
 where l.secret_hash=link_hash and l.kind in ('invite','guest') and l.used_at is null and l.cancelled_at is null and l.ends_at>now();
$$;
create or replace function public.invite_link_member(link_hash text, person uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(
  select 1 from public.company_links l
  join public.members m on m.company_id=l.company_id and m.person_id=person and m.removed_at is null
  where l.secret_hash=link_hash and l.kind in ('invite','guest') and l.used_at is null and l.cancelled_at is null and l.ends_at>now()
 );
$$;

-- Claiming a link: an invite link makes a Member, as before; a Guest link makes a Guest of the Company, or brings back one
-- whose standing ended. An active Member of the Company is told so and the link stays unused, as for an invite link.
create or replace function public.claim_invite_link(link_hash text, person uuid, person_name text, language text) returns text
language plpgsql security definer set search_path='' as $_$
declare link public.company_links; joined boolean; slug text;
begin
 if link_hash is null or link_hash !~ '^[a-f0-9]{64}$' then raise exception 'inviteLinkInvalid' using errcode='55000'; end if;
 select l.* into link from public.company_links l where l.secret_hash=link_hash and l.kind in ('invite','guest') for update;
 if not found or link.used_at is not null then raise exception 'inviteLinkUsed' using errcode='55000'; end if;
 if link.cancelled_at is not null then raise exception 'inviteLinkCancelled' using errcode='55000'; end if;
 if link.ends_at<=now() then raise exception 'inviteLinkEnded' using errcode='55000'; end if;
 if person is null then raise exception 'invalidPerson' using errcode='22023'; end if;
 if not exists(select 1 from public.people p where p.id=person) then
  if person_name is null then
   select split_part(u.email,'@',1) into person_name from auth.users u where u.id=person;
   language:=coalesce(language,'en');
  end if;
  if person_name is null or length(btrim(person_name)) not between 1 and 120 or language is null or language not in ('en','ar') then
   raise exception 'invalidPerson' using errcode='22023';
  end if;
  insert into public.people(id,name,language) values(person,btrim(person_name),language);
 end if;
 if link.kind='guest' then
  -- Locked against the same person becoming a Member at once (member_ends_guest): each statement after the lock reads
  -- what the other committed.
  perform pg_advisory_xact_lock(hashtext(link.company_id::text),hashtext(person::text));
  if exists(select 1 from public.members m where m.company_id=link.company_id and m.person_id=person and m.removed_at is null) then
   raise exception 'alreadyMember' using errcode='23505'; end if;
  insert into public.company_guests(company_id,person_id,link_id) values(link.company_id,person,link.id)
   on conflict (company_id,person_id) do update set link_id=excluded.link_id,added_at=now(),removed_at=null,removed_by=null
   where public.company_guests.removed_at is not null;
  update public.company_links set used_at=now(),used_by=person where id=link.id;
  insert into public.company_log(company_id,actor_id,actor_kind,actor_name,subject,person_id,action,details,source,source_id,created_at)
   values(link.company_id,person,'person',(select name from public.people where id=person),'member',person,'guest_link_used',
    jsonb_build_object('label',link.label,'person_name',(select name from public.people where id=person),'private','managers'),
    'company_links',nextval('public.company_link_log_seq'),now());
  select c.slug into slug from public.companies c where c.id=link.company_id;
  return slug;
 end if;
 insert into public.members(company_id,person_id,role) values(link.company_id,person,link.role::public.member_role)
  on conflict (company_id,person_id) do update set role=excluded.role,removed_at=null
  where public.members.removed_at is not null
  returning true into joined;
 if joined is not true then raise exception 'alreadyMember' using errcode='23505'; end if;
 delete from public.member_agent_access where company_id=link.company_id and person_id=person;
 insert into public.member_agent_access(company_id,person_id,agent_id)
  select link.company_id,person,a.agent_id from public.company_link_agents a where a.link_id=link.id on conflict do nothing;
 update public.company_links set used_at=now(),used_by=person where id=link.id;
 insert into public.company_log(company_id,actor_id,actor_kind,actor_name,subject,person_id,action,details,source,source_id,created_at)
  values(link.company_id,person,'person',(select name from public.people where id=person),'member',person,'invite_link_used',
   jsonb_build_object('label',link.label,'role',link.role,'person_name',(select name from public.people where id=person),'agents',public.invite_link_agents(link.id)),
   'company_links',nextval('public.company_link_log_seq'),now());
 select c.slug into slug from public.companies c where c.id=link.company_id;
 return slug;
end $_$;

-- An account a Guest uses is a used account: it is never taken over as an unused one, nor put back to unused.
create or replace function public.invite_link_unused_account(account_email text) returns uuid language sql stable security definer set search_path='' as $$
 select u.id from auth.users u
 where lower(u.email)=lower(btrim(account_email))
  and u.email_confirmed_at is null and coalesce(u.encrypted_password,'')='' and u.last_sign_in_at is null
  and u.phone_confirmed_at is null and u.deleted_at is null and not u.is_sso_user and not u.is_anonymous
  and not exists(select 1 from public.members m where m.person_id=u.id)
  and not exists(select 1 from public.company_guests g where g.person_id=u.id)
  and not exists(select 1 from auth.identities i where i.user_id=u.id and i.provider<>'email')
 limit 1;
$$;
create or replace function public.invite_link_release_account(person uuid) returns boolean language sql security definer set search_path='' as $$
 with released as (update auth.users u set encrypted_password='',email_confirmed_at=null,
  raw_user_meta_data=case when u.raw_user_meta_data->'email_verified'='true'::jsonb then u.raw_user_meta_data-'email_verified' else u.raw_user_meta_data end
 where u.id=person and u.last_sign_in_at is null
  and not exists(select 1 from public.members m where m.person_id=u.id)
  and not exists(select 1 from public.company_guests g where g.person_id=u.id)
  and not exists(select 1 from auth.identities i where i.user_id=u.id and i.provider<>'email')
  returning 1)
 select exists(select 1 from released);
$$;

-- The people of the Company the Add-on shows and invites: its active Members with their Role, and now its Guests, with
-- the Role 'guest'. Still only the Company the Add-on's transaction names.
create or replace view plan_board.people with (security_barrier) as
 select m.company_id, p.id as person_id, p.name, m.role::text as role, lower(u.email) as email, null::timestamptz as guest_since
 from public.members m join public.people p on p.id=m.person_id left join auth.users u on u.id=p.id
 where m.removed_at is null and m.company_id=nullif(current_setting('plan_board.company',true),'')::uuid
 union all
 select g.company_id, p.id, p.name, 'guest', lower(u.email), g.added_at
 from public.company_guests g join public.people p on p.id=g.person_id left join auth.users u on u.id=p.id
 where g.removed_at is null and g.company_id=nullif(current_setting('plan_board.company',true),'')::uuid
  and not exists(select 1 from public.members m where m.company_id=g.company_id and m.person_id=g.person_id and m.removed_at is null);
revoke all on plan_board.people from public;
grant select on plan_board.people to plan_board;

-- Which Guest link of the Company was claimed and by whom: the Add-on puts whoever claimed one on the boards it was made
-- for (addons/plan-board/db.mjs, arrived). Nothing of the link's secret or label.
create view plan_board.guest_links with (security_barrier) as
 select l.id, l.company_id, l.used_by, l.used_at
 from public.company_links l
 where l.kind='guest' and l.company_id=nullif(current_setting('plan_board.company',true),'')::uuid;
revoke all on plan_board.guest_links from public;
grant select on plan_board.guest_links to plan_board;
