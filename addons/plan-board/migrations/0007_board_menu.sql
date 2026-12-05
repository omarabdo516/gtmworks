-- The board menu (#1381, spec #1365 stories 17, 18, 20, 21 and 22): what a board says about itself, whether it is closed,
-- its settings, and who stars and watches it. Made by the Add-on's own role in its own schema, as 0005 and 0006 were; the new
-- tables are on supabase/register.json under the Add-on.
--
-- A board's settings are its own, seen alike by everyone on it, and only its Admins change them (db.mjs):
--   commenting       who may comment on its Plan cards: nobody, its Members (and Admins), its Members and Observers, every
--                    Member of the Company who reads it, or anyone signed in who reads it;
--   adding_members   who may add and remove its members: its Admins, or its Members too;
--   company_editing  whether every Member of the Company who reads a board that is not private may change it and join it
--                    as a Member, without being added;
--   show_complete    whether a complete Plan card says so on its front;
--   covers           whether Plan cards show their covers on their fronts;
--   card_counts      whether each list's head says how many Plan cards it holds;
--   card_aging       whether a Plan card nobody has changed for a week or more fades, or wears, on its front.
-- A board made before this keeps what it did until now: Admins add members, Company Members read it without changing it.
alter table plan_board.boards
 add column description text not null default '' check (char_length(description)<=16384),
 add column closed_at timestamptz,
 add column commenting text not null default 'members' check (commenting in ('disabled','members','observers','company','public')),
 add column adding_members text not null default 'admins' check (adding_members in ('admins','members')),
 add column company_editing boolean not null default false,
 add column show_complete boolean not null default true,
 add column covers boolean not null default true,
 add column card_counts boolean not null default false,
 add column card_aging text not null default 'off' check (card_aging in ('off','fade','wear'));

-- Each person's own stars and watches of a board: a starred board comes first in their list of boards, and a watched
-- board is one they are told about by the notifications a later ticket of #1365 sends.
create table plan_board.board_stars (
 company_id uuid not null,
 board_id uuid not null,
 person_id uuid not null,
 starred_at timestamptz not null default now(),
 primary key (board_id,person_id),
 foreign key (board_id,company_id) references plan_board.boards(id,company_id) on delete cascade
);
create index board_stars_person on plan_board.board_stars(company_id,person_id);
create table plan_board.board_watchers (
 company_id uuid not null,
 board_id uuid not null,
 person_id uuid not null,
 watched_at timestamptz not null default now(),
 primary key (board_id,person_id),
 foreign key (board_id,company_id) references plan_board.boards(id,company_id) on delete cascade
);
do $$ declare t text; begin
 foreach t in array array['board_stars','board_watchers'] loop
  execute format('alter table plan_board.%I enable row level security',t);
  execute format('alter table plan_board.%I force row level security',t);
  execute format($p$create policy own_company on plan_board.%I using (company_id=nullif(current_setting('plan_board.company',true),'')::uuid)
   with check (company_id=nullif(current_setting('plan_board.company',true),'')::uuid)$p$,t);
 end loop;
end $$;

-- A Plan card's archive is searched by its name, and restored or deleted from it.
create index cards_archived on plan_board.cards(board_id,archived_at desc) where archived_at is not null;

-- Every act of the board menu is an entry of the board's activity (contract.mjs activityKinds holds the same list).
alter table plan_board.activity drop constraint activity_kind_check;
alter table plan_board.activity add constraint activity_kind_check check (kind in ('board.created','list.created','list.renamed','list.moved',
 'list.archived','list.restored','card.created','card.moved','card.renamed','list.copied','list.sorted','list.colourChanged',
 'list.collapsed','list.expanded','list.pinned','list.unpinned','list.watched','list.unwatched','list.limitChanged',
 'card.archived','board.visibility','member.added','member.role','member.removed','member.left',
 'member.joined','link.made','link.deleted','join.asked','join.declined',
 'card.member_added','card.member_removed','card.label_added','card.label_removed','label.created','label.changed','label.deleted',
 'card.start_changed','card.due_changed','card.completed','card.repeat_changed','card.reminder_changed','card.repeated',
 'board.renamed','board.described','board.setting','board.closed','board.reopened','board.deleted','board.watched','board.unwatched',
 'card.restored','card.deleted'));
