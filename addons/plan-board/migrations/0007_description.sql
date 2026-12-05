-- A Plan card's description (#1373, spec #1365 story 42): the Markdown a person wrote in the card's rich editor, kept
-- exactly as written (db.mjs keeps its line ends as \n and nothing else), up to 16384 characters as a card's name is; an
-- empty description is ''. The images pasted, dropped or chosen in the editor are the card's files, which the Markdown
-- names by their address (`files/<id>`). Every row carries its Company and the same forced policy as
-- 0002_lists_cards_activity.sql; the new table is on supabase/register.json under the Add-on.

alter table plan_board.cards add column description text not null default '' check (char_length(description)<=16384);

-- A file put on a Plan card by a person: an image of its description now (PNG, JPEG, GIF or WebP, read from its own
-- bytes, up to 10 MiB); the card's attachments (#1375) are its files too. Kept in the Add-on's schema of gtmworks's
-- database (ADR 0045 item 2), so a backup of the install holds it; it follows its card to another board with its list.
create table plan_board.files (
 id uuid primary key default gen_random_uuid(),
 company_id uuid not null,
 board_id uuid not null,
 card_id uuid not null,
 name text not null check (char_length(name) between 1 and 255),
 type text not null check (type in ('image/png','image/jpeg','image/gif','image/webp')),
 size integer not null check (size between 1 and 10485760),
 bytes bytea not null check (octet_length(bytes)=size),
 added_by uuid not null,
 added_at timestamptz not null default now(),
 foreign key (card_id,board_id) references plan_board.cards(id,board_id) on update cascade on delete cascade,
 foreign key (board_id,company_id) references plan_board.boards(id,company_id) on delete cascade
);
create index files_card on plan_board.files(card_id,added_at);

alter table plan_board.activity drop constraint activity_kind_check;
alter table plan_board.activity add constraint activity_kind_check check (kind in ('board.created','list.created','list.renamed','list.moved',
 'list.archived','list.restored','card.created','card.moved','card.renamed',
 'list.copied','list.sorted','list.colourChanged','list.collapsed','list.expanded','list.pinned','list.unpinned',
 'list.watched','list.unwatched','list.limitChanged','card.archived',
 'board.visibility','member.added','member.role','member.removed','member.left','member.joined','link.made','link.deleted','join.asked','join.declined',
 'card.member_added','card.member_removed','card.label_added',
 'card.label_removed','label.created','label.changed','label.deleted','card.start_changed','card.due_changed','card.completed',
 'card.repeat_changed','card.reminder_changed','card.repeated',
 'card.described','card.file_added'));

alter table plan_board.files enable row level security;
alter table plan_board.files force row level security;
create policy own_company on plan_board.files using (company_id=nullif(current_setting('plan_board.company',true),'')::uuid)
 with check (company_id=nullif(current_setting('plan_board.company',true),'')::uuid);
