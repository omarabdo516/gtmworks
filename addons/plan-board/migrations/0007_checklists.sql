-- A Plan card's checklists (#1374, spec #1365 stories 43 and 44): each card's checklists in their order, each with its
-- items in their order, an item ticked or not, and an item's own member and due date. An item with a due date is a dated
-- thing of the board: the Calendar view (#1387) reads it from the board, and the reminder loop (db.mjs remind) records
-- its reminder for its member as it does a card's. Every row carries its Company and the same forced policy as
-- 0002_lists_cards_activity.sql; a person is named by their id in gtmworks (plan_board.people).
--
-- Both follow their card when its list moves to another board (#1380): their board is the card's, on update cascade.

create table plan_board.checklists (
 id uuid primary key default gen_random_uuid(),
 company_id uuid not null,
 board_id uuid not null,
 card_id uuid not null,
 name text not null check (name=btrim(name) and char_length(name) between 1 and 512),
 position double precision not null check (position>0 and position<'infinity'),
 created_by uuid not null,
 created_at timestamptz not null default now(),
 unique (id,board_id),
 foreign key (card_id,board_id) references plan_board.cards(id,board_id) on update cascade on delete cascade,
 foreign key (board_id,company_id) references plan_board.boards(id,company_id) on delete cascade
);
create index checklists_card on plan_board.checklists(card_id,position);

create table plan_board.checklist_items (
 id uuid primary key default gen_random_uuid(),
 company_id uuid not null,
 board_id uuid not null,
 checklist_id uuid not null,
 name text not null check (name=btrim(name) and char_length(name) between 1 and 16384),
 position double precision not null check (position>0 and position<'infinity'),
 checked boolean not null default false,
 -- The item's own member: one person who reads the board, or nobody.
 person_id uuid,
 due_at timestamptz,
 created_by uuid not null,
 created_at timestamptz not null default now(),
 foreign key (checklist_id,board_id) references plan_board.checklists(id,board_id) on update cascade on delete cascade,
 foreign key (board_id,company_id) references plan_board.boards(id,company_id) on delete cascade
);
create index checklist_items_checklist on plan_board.checklist_items(checklist_id,position);
-- The items whose reminder is still to come, for the loop that looks for those due.
create index checklist_items_due on plan_board.checklist_items(company_id,due_at) where due_at is not null and not checked;

-- A checklist item's reminder that came due, once for each due date of the item, with the people it is for: its own
-- table beside a card's (0006), so the version before this one still records a card's against plan_board.reminders as it
-- is (ADR 0023). It names its item by id with no key to it, so it stays recorded once the item is deleted or turned into
-- a card; it goes with its card.
create table plan_board.item_reminders (
 id bigint generated always as identity primary key,
 company_id uuid not null,
 board_id uuid not null,
 card_id uuid not null,
 item_id uuid not null,
 due_at timestamptz not null,
 reminder integer not null,
 people uuid[] not null,
 at timestamptz not null default now(),
 unique (item_id,due_at),
 foreign key (card_id,board_id) references plan_board.cards(id,board_id) on update cascade on delete cascade,
 foreign key (board_id,company_id) references plan_board.boards(id,company_id) on delete cascade
);
create index item_reminders_card on plan_board.item_reminders(card_id);

alter table plan_board.activity drop constraint activity_kind_check;
alter table plan_board.activity add constraint activity_kind_check check (kind in ('board.created','list.created','list.renamed','list.moved',
 'list.archived','list.restored','card.created','card.moved','card.renamed',
 'list.copied','list.sorted','list.colourChanged','list.collapsed','list.expanded','list.pinned','list.unpinned',
 'list.watched','list.unwatched','list.limitChanged','card.archived',
 'board.visibility','member.added','member.role','member.removed','member.left','member.joined','link.made','link.deleted','join.asked','join.declined',
 'card.member_added','card.member_removed','card.label_added',
 'card.label_removed','label.created','label.changed','label.deleted','card.start_changed','card.due_changed','card.completed',
 'card.repeat_changed','card.reminder_changed','card.repeated',
 'checklist.added','checklist.renamed','checklist.moved','checklist.deleted',
 'item.added','item.renamed','item.checked','item.unchecked','item.moved','item.deleted','item.member_changed','item.due_changed','item.converted'));

do $$ declare t text; begin
 foreach t in array array['checklists','checklist_items','item_reminders'] loop
  execute format('alter table plan_board.%I enable row level security',t);
  execute format('alter table plan_board.%I force row level security',t);
  execute format($p$create policy own_company on plan_board.%I using (company_id=nullif(current_setting('plan_board.company',true),'')::uuid)
   with check (company_id=nullif(current_setting('plan_board.company',true),'')::uuid)$p$,t);
 end loop;
end $$;
