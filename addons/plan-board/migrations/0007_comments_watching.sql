-- A Plan card's comments and who watches what (#1376, spec #1365 stories 50 to 52): a card's comments, each written by a
-- person in Markdown with the people it mentions, edited and deleted by its author; the emoji reactions people put on a
-- comment; and who watches a card or a whole board (a list's watchers are 0004_list_menu.sql's). All about people: who
-- wrote, who reacted, who follows what (ADR 0045, vault decision 0121). Every row carries its Company and the same forced
-- policy as 0002_lists_cards_activity.sql; a person is named by their id in gtmworks (plan_board.people): no name is kept.
--
-- A card's rows follow it when its list moves to another board (#1380): they name the card with its board, on update
-- cascade, as its members do (0006_open_card.sql).

-- A comment: its text as Markdown, at most 16384 characters, a mention written in it as <@person id>, and the people it
-- mentions, read from the text by the store (db.mjs). `edited_at` says when its author last changed it.
create table plan_board.comments (
 id uuid primary key default gen_random_uuid(),
 company_id uuid not null,
 board_id uuid not null,
 card_id uuid not null,
 person_id uuid not null,
 body text not null check (body=btrim(body) and char_length(body) between 1 and 16384),
 mentions uuid[] not null default '{}',
 made_at timestamptz not null default now(),
 edited_at timestamptz,
 unique (id,board_id),
 foreign key (card_id,board_id) references plan_board.cards(id,board_id) on update cascade on delete cascade,
 foreign key (board_id,company_id) references plan_board.boards(id,company_id) on delete cascade
);
create index comments_card on plan_board.comments(card_id,made_at);

-- An emoji a person put on a comment: one of a fixed set, each once per person (db.mjs `reactions`).
create table plan_board.comment_reactions (
 company_id uuid not null,
 board_id uuid not null,
 comment_id uuid not null,
 person_id uuid not null,
 emoji text not null check (emoji in ('👍','👏','❤️','😂','🎉','😮','👀','✅')),
 reacted_at timestamptz not null default now(),
 primary key (comment_id,person_id,emoji),
 foreign key (comment_id,board_id) references plan_board.comments(id,board_id) on update cascade on delete cascade,
 foreign key (board_id,company_id) references plan_board.boards(id,company_id) on delete cascade
);

-- Who watches a card, each person their own, for the notifications #1377 sends them; its reminders reach them too.
create table plan_board.card_watchers (
 company_id uuid not null,
 board_id uuid not null,
 card_id uuid not null,
 person_id uuid not null,
 watched_at timestamptz not null default now(),
 primary key (card_id,person_id),
 foreign key (card_id,board_id) references plan_board.cards(id,board_id) on update cascade on delete cascade,
 foreign key (board_id,company_id) references plan_board.boards(id,company_id) on delete cascade
);

-- Who watches a whole board, each person their own.
create table plan_board.board_watchers (
 company_id uuid not null,
 board_id uuid not null,
 person_id uuid not null,
 watched_at timestamptz not null default now(),
 primary key (board_id,person_id),
 foreign key (board_id,company_id) references plan_board.boards(id,company_id) on delete cascade
);

-- Each comment written, changed or deleted, each reaction, and each watch is an entry of the board's activity, so it
-- reaches everyone on the board as it happens (#1369). A comment's entry names the comment alone: its text is the
-- comment's, and goes when the comment is deleted.
alter table plan_board.activity drop constraint activity_kind_check;
alter table plan_board.activity add constraint activity_kind_check check (kind in ('board.created','list.created','list.renamed','list.moved',
 'list.archived','list.restored','card.created','card.moved','card.renamed',
 'list.copied','list.sorted','list.colourChanged','list.collapsed','list.expanded','list.pinned','list.unpinned',
 'list.watched','list.unwatched','list.limitChanged','card.archived',
 'board.visibility','member.added','member.role','member.removed','member.left','member.joined','link.made','link.deleted','join.asked','join.declined',
 'card.member_added','card.member_removed','card.label_added',
 'card.label_removed','label.created','label.changed','label.deleted','card.start_changed','card.due_changed','card.completed',
 'card.repeat_changed','card.reminder_changed','card.repeated',
 'comment.added','comment.edited','comment.deleted','comment.reacted','comment.unreacted',
 'card.watched','card.unwatched','board.watched','board.unwatched'));

do $$ declare t text; begin
 foreach t in array array['comments','comment_reactions','card_watchers','board_watchers'] loop
  execute format('alter table plan_board.%I enable row level security',t);
  execute format('alter table plan_board.%I force row level security',t);
  execute format($p$create policy own_company on plan_board.%I using (company_id=nullif(current_setting('plan_board.company',true),'')::uuid)
   with check (company_id=nullif(current_setting('plan_board.company',true),'')::uuid)$p$,t);
 end loop;
end $$;
