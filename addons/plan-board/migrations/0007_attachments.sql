-- A Plan card's attachments, its cover and its stickers (#1375, spec #1365 stories 45 to 47). Every row carries its
-- Company and the same forced policy as 0002_lists_cards_activity.sql; a person is named by their id in gtmworks.
--
-- A file's bytes are not here: they are in the install's storage, in the Company's folder of the private bucket
-- `plan-board`, under the file's own id (`file`), which gtmworks's gate stores, sends and deletes on the Add-on's word
-- (contract.mjs, fileHeaders). Here is who attached it, its name, type and size, and who may read it: whoever reads its
-- board (db.mjs fileOf).

-- What is attached to a Plan card: a file (its id in storage, its type and size) or a link (its address), with the
-- name it shows, which for a link is its display text. They follow their card when its list moves to another board.
create table plan_board.attachments (
 id uuid primary key default gen_random_uuid(),
 company_id uuid not null,
 board_id uuid not null,
 card_id uuid not null,
 name text not null check (name=btrim(name) and char_length(name) between 1 and 256),
 file uuid unique,
 type text check (char_length(type) between 3 and 191),
 size bigint check (size between 0 and 10485760),
 url text check (url ~ '^https?://[^\s]+$' and char_length(url)<=2048),
 created_by uuid not null,
 created_at timestamptz not null default now(),
 constraint attachments_file_or_link check ((file is null)=(url is not null) and (file is null)=(type is null) and (file is null)=(size is null)),
 foreign key (card_id,board_id) references plan_board.cards(id,board_id) on update cascade on delete cascade,
 foreign key (board_id,company_id) references plan_board.boards(id,company_id) on delete cascade
);
create index attachments_card on plan_board.attachments(card_id,created_at);

-- A card's cover (story 46): one of its image attachments (an uploaded cover is attached to it first) or one of the
-- board's colours (as a list's, 0004_list_menu.sql), shown on its front at half or full size. An attachment deleted takes
-- its cover with it.
alter table plan_board.cards
 add column cover_attachment uuid references plan_board.attachments(id) on delete set null,
 add column cover_colour text check (cover_colour in ('green','amber','red','violet','blue','sky','teal','rose','indigo','slate')),
 add column cover_size text not null default 'half' check (cover_size in ('half','full')),
 add constraint cards_one_cover check (cover_attachment is null or cover_colour is null);

-- The stickers a person uploaded (story 47), theirs alone to place on the cards of the Company's boards and to delete. A
-- sticker deleted goes from every card it was placed on.
create table plan_board.sticker_uploads (
 id uuid primary key default gen_random_uuid(),
 company_id uuid not null references public.companies(id) on delete cascade,
 person_id uuid not null,
 file uuid not null unique,
 type text not null check (type in ('image/png','image/jpeg','image/gif','image/webp')),
 created_at timestamptz not null default now()
);
create index sticker_uploads_person on plan_board.sticker_uploads(company_id,person_id,created_at);

-- A sticker placed on a Plan card's front: one of gtmworks's own (by its name, stickers.mjs) or one a person uploaded,
-- where its centre stands across and down the front (in hundredths of its width and height) and how far it is turned.
create table plan_board.card_stickers (
 id uuid primary key default gen_random_uuid(),
 company_id uuid not null,
 board_id uuid not null,
 card_id uuid not null,
 sticker text check (sticker ~ '^[a-z]+(-[a-z]+)*$' and char_length(sticker)<=32),
 upload uuid references plan_board.sticker_uploads(id) on delete cascade,
 x real not null check (x between 0 and 100),
 y real not null check (y between 0 and 100),
 rotate integer not null default 0 check (rotate between -180 and 180),
 placed_by uuid not null,
 placed_at timestamptz not null default now(),
 constraint card_stickers_one_kind check ((sticker is null)<>(upload is null)),
 foreign key (card_id,board_id) references plan_board.cards(id,board_id) on update cascade on delete cascade,
 foreign key (board_id,company_id) references plan_board.boards(id,company_id) on delete cascade
);
create index card_stickers_card on plan_board.card_stickers(card_id,placed_at);

alter table plan_board.activity drop constraint activity_kind_check;
alter table plan_board.activity add constraint activity_kind_check check (kind in ('board.created','list.created','list.renamed','list.moved',
 'list.archived','list.restored','card.created','card.moved','card.renamed',
 'list.copied','list.sorted','list.colourChanged','list.collapsed','list.expanded','list.pinned','list.unpinned',
 'list.watched','list.unwatched','list.limitChanged','card.archived',
 'board.visibility','member.added','member.role','member.removed','member.left','member.joined','link.made','link.deleted','join.asked','join.declined',
 'card.member_added','card.member_removed','card.label_added',
 'card.label_removed','label.created','label.changed','label.deleted','card.start_changed','card.due_changed','card.completed',
 'card.repeat_changed','card.reminder_changed','card.repeated',
 'card.attachment_added','card.attachment_renamed','card.attachment_deleted','card.cover_changed',
 'card.sticker_placed','card.sticker_moved','card.sticker_removed'));

do $$ declare t text; begin
 foreach t in array array['attachments','sticker_uploads','card_stickers'] loop
  execute format('alter table plan_board.%I enable row level security',t);
  execute format('alter table plan_board.%I force row level security',t);
  execute format($p$create policy own_company on plan_board.%I using (company_id=nullif(current_setting('plan_board.company',true),'')::uuid)
   with check (company_id=nullif(current_setting('plan_board.company',true),'')::uuid)$p$,t);
 end loop;
end $$;
