-- Guests from outside the Company (#1371, spec #1365, ADR 0045): a board Admin invites a person who is nobody in the
-- Company by their email. The invitation is one of gtmworks's invite links, of its own kind, made by gtmworks for the Add-on
-- (public.plan_board_guest_link); here is the board it is for and the role it gives. Whoever claims the link becomes a
-- Guest of the Company in gtmworks, and is put on the board the first time they open the Plan board (db.mjs, arrived):
-- the link's claim is read through gtmworks's view of the Company's Guest links (plan_board.guest_links). The email is
-- kept for the board's Admins alone, as the activity of the invitation is.
create table plan_board.guest_invitations (
 link_id uuid primary key,
 company_id uuid not null,
 board_id uuid not null,
 role text not null check (role in ('member','observer')),
 email text not null check (length(email) between 3 and 120),
 made_by uuid not null,
 made_at timestamptz not null default now(),
 foreign key (board_id,company_id) references plan_board.boards(id,company_id) on delete cascade
);
create index guest_invitations_board on plan_board.guest_invitations(board_id);
alter table plan_board.guest_invitations enable row level security;
alter table plan_board.guest_invitations force row level security;
create policy own_company on plan_board.guest_invitations using (company_id=nullif(current_setting('plan_board.company',true),'')::uuid)
 with check (company_id=nullif(current_setting('plan_board.company',true),'')::uuid);

-- Inviting a Guest is in the board's activity, for its Admins alone (contract.mjs, adminsAlone).
alter table plan_board.activity drop constraint activity_kind_check;
alter table plan_board.activity add constraint activity_kind_check check (kind in ('board.created','list.created','list.renamed','list.moved',
 'list.archived','list.restored','card.created','card.moved','card.renamed',
 'list.copied','list.sorted','list.colourChanged','list.collapsed','list.expanded','list.pinned','list.unpinned',
 'list.watched','list.unwatched','list.limitChanged','card.archived',
 'board.visibility','member.added','member.role','member.removed','member.left','member.joined','link.made','link.deleted','join.asked','join.declined',
 'card.member_added','card.member_removed','card.label_added',
 'card.label_removed','label.created','label.changed','label.deleted','card.start_changed','card.due_changed','card.completed',
 'card.repeat_changed','card.reminder_changed','card.repeated','guest.invited'));
