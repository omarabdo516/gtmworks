# The register of tables and worker loops

Generated from `supabase/register.json` by `node scripts/register.mjs write`; never edit it by hand. `tests/register.test.mjs` fails when the register misses a table of `supabase/schema.sql` or a loop of `worker/index.mjs`, names one they lack, gives an entry no reason, puts a table in no group or in `open` (#1100), calls a table off that no switch-off check lists, misses a switched-off column one lists (#1033, #1090), leaves a loop that copies from the Engine out of ADR 0036's exceptions (#1100), the worker runs a loop the register lists as gone (#1098), or a foreign key from `hermes_agents` to a switched-off table is added, removed or changes its action without the register (#1107).

The move onto Hermes is done when no table is `off` and no loop copies from the Engine without a written reason (ADR 0036 item 3). A table carries one of four groups: people, install, exception, off. Today: **not done**.

## Counts

| Tables | 86 |
|---|---|
| people | 24 |
| install | 9 |
| exception | 8 |
| off | 45 |
| Switched-off columns | 30 |

| Loops | 10 |
|---|---|
| pushes to the Engine | 2 |
| checks and corrects | 4 |
| serves the Activity log | 1 |
| drives Runs | 1 |
| copies from the Engine | 2 |

## Removing an Agent reaches switched-off tables only through foreign keys (13)

gtmworks's own code touches no switched-off table when an Agent is removed (#1091). The database's foreign keys onto `hermes_agents` still do: a `cascade` deletes the removed Agent's rows in that table, a `set null` writes its Agent id to null and keeps the row for the history that reads it. Each key leaves with its table in that table's removal spec (ADR 0036 item 6); none is dropped before (#1107).

| Table | Foreign key | When an Agent is removed |
|---|---|---|
| `agent_access_requests` | `agent_access_requests_agent_id_fkey` | cascade |
| `agent_change_proposals` | `agent_change_proposals_agent_id_fkey` | cascade |
| `agent_change_proposals` | `agent_change_proposals_proposed_by_fkey` | cascade |
| `agent_profiles` | `agent_profiles_agent` | cascade |
| `agent_rules` | `agent_rules_agent_id_fkey` | set null |
| `channel_agents` | `channel_agents_company_id_agent_id_fkey` | cascade |
| `channel_runs` | `channel_runs_agent_id_fkey` | set null |
| `good_morning_results` | `good_morning_results_agent_id_fkey` | cascade |
| `good_mornings` | `good_mornings_agent_id_fkey` | set null |
| `invitation_agent_access` | `invitation_agent_access_agent_id_fkey` | cascade |
| `lead_made_agents` | `lead_made_agents_agent_id_fkey` | set null |
| `routine_results` | `routine_results_agent_id_fkey` | cascade |
| `routine_runs_open` | `routine_runs_open_agent_id_fkey` | cascade |

## Tables: people (24)

| Table | Why it exists | Switched-off columns |
|---|---|---|
| `addon_erasures` | Which Administrator asked to delete a Company's data of an Add-on; the Add-on erases it as its own role and marks it (#1367, ADR 0045). |  |
| `agent_looks` | An Agent's Look: its face's colours and features, which only gtmworks draws. |  |
| `agent_permission_allowed` | Who allowed an Agent's command for good from a Conversation (#166): the entry is the Engine's, the person's choice is gtmworks's. |  |
| `agent_reader_marks` | What each person did that changes an Agent's face for them alone: since when they saw its last failure, and when they last opened its chat. |  |
| `companies` | Each Company: its name, its address and its work mode, the root every other row hangs from. |  |
| `company_addons` | Whether an Add-on is on for a Company, and which Administrator turned it on or off (#1367, ADR 0045). |  |
| `company_audit` | Each rename of a Company, with who renamed it, copied into the Activity log. |  |
| `company_link_agents` | The Agents an invited person will see beside the main Agent, moved onto the Member when the link is used. |  |
| `company_links` | An invite or password link to a Company: who made it, its Role, when it ends and whether it was used; only its hash is kept. |  |
| `company_log` | The Activity log: every change in a Company, by a Member, an Agent or gtmworks, with who and when (#11). |  |
| `company_owner_links` | The first-Administrator link of a Company made with no named Owner (ADR 0019): an invitation, held by its hash. |  |
| `conversation_archives` | Each archive and restore of a Conversation, with who did it: the source of its Activity log row. |  |
| `kanban_cards` | The row gtmworks keeps beside a Card of the Engine's board to say whose it is: its assignee, who made it and its publishing day. |  |
| `member_agent_access` | Which Agents beside the main one a Member is shown and may talk to (#15). |  |
| `member_audit` | Each change to a Member (joined, Role changed, removed), kept as the source of its Activity log row. |  |
| `member_invitations` | An invitation to a Company by email, with the Role the person will have. | `grant_publishing`, `grant_money_figures`, `grant_customer_data` |
| `member_notes` | A Member's note to the Agents of a Company, how they like to work in their own words: only that Member reads or writes it. |  |
| `members` | Who belongs to which Company, and with which Role. | `grant_publishing`, `grant_money_figures`, `grant_customer_data` |
| `people` | Each person who signs in: their name, their language and their account. |  |
| `team_chat_opens` | When each Member last opened each Agent's team chat (#1028), so the sidebar marks a chat with a newer message: no message, text or session of the chat. |  |
| `team_chat_writers` | Who wrote each message a person sends in an Agent's team chat (#1027): the Engine's delivery id and the Member, and no text of any message. |  |
| `waiting_items` | "Waiting on you": what is addressed to one Member, by kind, until they act where it came from. |  |
| `conversations` | Each Conversation, which is about people: whose it is, with which Agent, and the Engine session it is; its archived mark is that session's own, and who archived or restored it is conversation_archives's (#1098). open_runs, unseen_run and last_message_at let an Agent's face and the unread mark be drawn without waiting on the Engine (ADR 0030), and the Held Conversation Runs loop lets go of a Run only once it ended; agent_name and kept_agent_id are how history shows a Conversation's Agent. pinned_at and read_at are its person's own pin and the last time they read it (#1479): unread is the session's last activity newer than read_at. | `good_morning`, `good_morning_day`, `model`, `model_before`, `archived_at`, `archived_by`, `session_archived`, `session_mark_after`, `session_missing_since` |
| `hermes_agents` | Each Agent of a Company, which is about people: its name and speciality as people see it, written once when it is made, who may talk to it, who asked for it and when, the mark of the main Agent, and the name of its profile, named nowhere else (#1097). Its instructions, apps and template are read by no product code. | `instructions`, `apps`, `template` |

## Tables: install (9)

| Table | Why it exists | Switched-off columns |
|---|---|---|
| `company_app_sign_ins` | An App's sign-in a person started for a Company, so its answer is handed on only for that sign-in and that person. |  |
| `company_engines` | Each Company's Engine: where it answers and the key gtmworks reaches it with. |  |
| `good_morning_switches` | That the first start after #1030 turned on "send the result to the team chat" for the Good morning job of each Company there was at the update, or found none, so it is done once and a switch a person turns off afterwards stays off. |  |
| `unshared_profiles` | The profiles the previous release made but had not pointed at the Company's shared Skills folder when the update stopped it, listed once by the update's cutover, each marked once the first start after the update shared it (#1074), so it is shared once and a line an Administrator removes afterwards stays removed. |  |
| `install_owner` | Which account is the install owner, the one person who reaches the Engine's own dashboard (#915). |  |
| `install_updates` | Update now: that an Owner asked for an update, what the host's updater did, and the install owner's two switches (#443). |  |
| `install_addons` | Each Add-on of the official catalogue on this install: its version running, and the Administrator's last install or update request and how the host's updater ended it (#1367, ADR 0045). |  |
| `setup_claim` | That first run is done for this install, so deleting product rows never reopens setup. |  |
| `company_profiles` | The worker's record that a Company's first profile, the main Agent's, is made in its Engine, which the one loop that makes it reads (#1057), and the mark of the start-time soul upgrade (lead_soul_checked). Its set-up flags and its model, sub-agent and learning-mode choices are switched off (#1097). | `tools_confirmed`, `tools_pending`, `skills_shared`, `model_choice`, `learning_mode_choice`, `subagents` |

## Tables: exception (8)

| Table | Why it exists | What lets it go |
|---|---|---|
| `agent_key_waits` | An Agent waiting for its own profile to receive the Company's Provider keys before it starts (#660), or, in a Company holding no key, for a removed key a worker pass wrote after the removal to be taken from it (#1152). | When a Provider's API key can be kept once by the Engine for every profile (probe #936). |
| `agent_permission_revoked` | Each entry a revoke took out of an Agent's profile, and when, so a grant older than that revoke names no one and is never written back by a later one (#166). | When the Engine's settings route can remove one entry, or writes the list with a version. |
| `agent_permission_revokes` | The hold a revoke of a standing permission takes on its Agent while it reads and writes the list, and an Always allow from a Conversation takes while it is delivered, so no other revoke runs and no Always allow gtmworks delivers is handed to the Engine meanwhile (#166, #1125). | When the Engine's settings route can remove one entry, or writes the list with a version. |
| `company_key_holds` | Whether a Company holds a Provider's API key, and whether a copy of it into the profiles is changing or uncertain. | When a Provider's API key can be kept once by the Engine for every profile (probe #936). |
| `company_key_unfinished` | The profiles a Provider key's copy has still to reach, so an interrupted copy is finished. | When a Provider's API key can be kept once by the Engine for every profile (probe #936). |
| `held_agent_changes` | A memory or Skill change held until the Engine confirms it, so the Activity log gets its row (#370). | When the Engine logs a memory or Skill change itself, or gtmworks reads it from the Engine's own record. |
| `provider_order` | The Owner's order of a Company's Provider accounts, their switches and names. | When the pinned Engine keeps a "held but not used" state, reorders its pool by a route and takes a name at a sign-in. |
| `company_shared_spaces` | That a Company's shared Skills space is made, and the profile it names, which the Provider keys' copy reads (company_key_profiles, agent_key_wait_work). Its seen_at is read by no product code since #1057: the space is made once with its Company knowledge, and every profile reads it through what was written into it as it was made. | When a Provider's API key can be kept once by the Engine for every profile (probe #936). |

## Tables: off (45)

| Table | Why it exists | Switched-off columns | Guarded by |
|---|---|---|---|
| `agent_access_requests` | The request queues, removed by ADR 0033 (#930). |  | `tests/removed-off.test.mjs` |
| `agent_change_proposals` | The request queues, removed by ADR 0033 (#930). |  | `tests/removed-off.test.mjs` |
| `agent_requests` | Stopped two clicks on the old board's «ask an Agent» from making two Cards (agent_write); nothing writes it since the old board was switched off (#846). |  | `tests/removed-off.test.mjs` |
| `agent_rules` | The rule record, removed by ADR 0033 (#929). |  | `tests/removed-off.test.mjs` |
| `channel_agents` | Channels, switched off (#921, #922). |  | `tests/channels-off.test.mjs` |
| `channel_archives` | Channels, switched off (#921, #922). |  | `tests/channels-off.test.mjs` |
| `channel_attachments` | Channels, switched off (#921, #922). |  | `tests/channels-off.test.mjs` |
| `channel_invitees` | Channels, switched off (#921, #922). |  | `tests/channels-off.test.mjs` |
| `channel_messages` | Channels, switched off (#921, #922). |  | `tests/channels-off.test.mjs` |
| `channel_notes` | Channels, switched off (#921, #922). |  | `tests/channels-off.test.mjs` |
| `channel_people` | Channels, switched off (#921, #922). |  | `tests/channels-off.test.mjs` |
| `channel_permissions` | Channels, switched off (#921, #922). |  | `tests/channels-off.test.mjs` |
| `channel_reads` | Channels, switched off (#921, #922). |  | `tests/channels-off.test.mjs` |
| `channel_runs` | Channels, switched off (#921, #922). |  | `tests/channels-off.test.mjs` |
| `channels` | Channels, switched off (#921, #922). |  | `tests/channels-off.test.mjs` |
| `company_fallback_models` | A Company-wide choice that is applied, not stored (#935). |  | `tests/old-company-choices-off.test.mjs` |
| `company_provider_models` | A Company-wide choice that is applied, not stored (#935). |  | `tests/old-company-choices-off.test.mjs` |
| `conversation_attachments` | The old Conversation record, switched off when a Conversation's messages became the Engine's alone (#883). |  | `tests/old-conversation-off.test.mjs` |
| `conversation_messages` | The old Conversation record, switched off when a Conversation's messages became the Engine's alone (#883). |  | `tests/old-conversation-off.test.mjs` |
| `conversation_notes` | The old Conversation record, switched off when a Conversation's messages became the Engine's alone (#883). |  | `tests/old-conversation-off.test.mjs` |
| `conversation_queued_turns` | The old Conversation record, switched off when a Conversation's messages became the Engine's alone (#883). |  | `tests/old-conversation-off.test.mjs` |
| `conversation_run_ends` | The old Conversation record, switched off when a Conversation's messages became the Engine's alone (#883). |  | `tests/old-conversation-off.test.mjs` |
| `conversation_run_notes` | The old Conversation record, switched off when a Conversation's messages became the Engine's alone (#883). |  | `tests/old-conversation-off.test.mjs` |
| `conversation_run_ran_out` | The old Conversation record, switched off when a Conversation's messages became the Engine's alone (#883). |  | `tests/old-conversation-off.test.mjs` |
| `conversation_run_reservations` | The old Conversation record, switched off when a Conversation's messages became the Engine's alone (#883). |  | `tests/old-conversation-off.test.mjs` |
| `conversation_run_resets` | The old Conversation record, switched off when a Conversation's messages became the Engine's alone (#883). |  | `tests/old-conversation-off.test.mjs` |
| `invitation_agent_access` | The Agents an invitation by email would show; nothing writes it since invite links keep them (company_link_agents). |  | `tests/removed-off.test.mjs` |
| `lead_agent_requests` | The request queues, removed by ADR 0033 (#930). |  | `tests/removed-off.test.mjs` |
| `lead_agent_temperaments` | The temperament Lead gave an Agent it was about to make; nothing writes it since the main Agent makes Agents with the Engine's own tool. |  | `tests/removed-off.test.mjs` |
| `lead_made_agents` | The Conversation an Agent made the old way was asked for in; nothing writes it since the main Agent makes Agents with the Engine's own tool (#884). |  | `tests/removed-off.test.mjs` |
| `provider_names` | A Company-wide choice that is applied, not stored (#935). |  | `tests/old-company-choices-off.test.mjs` |
| `role_permissions` | The Grants, removed by ADR 0033 (#931). |  | `tests/removed-off.test.mjs` |
| `agent_handovers` | The Handover, removed by #1031 (spec #1017): Agents message each other from their team chats. |  | `tests/removed-off.test.mjs` |
| `agent_morning_leases` | The lease an Owner or a Manager took while the Good morning job was settled on the main Agent, switched off by #1030 (spec #1017): Good morning is a Routine of the main Agent. |  | `tests/removed-off.test.mjs` |
| `agent_profile_leftovers` | A removed Agent's profile kept in the Engine, by name, so removing a Provider key still reached it, switched off by #1099: removing an Agent deletes its profile in the Engine, and its trigger is gone. |  | `tests/agent-profile-leftovers-off.test.mjs` |
| `agent_profiles` | Named each Agent's own profile a second time, switched off by #1097: the Agent's own row names it (agent_own_profile), and adopting an Agent the main Agent made writes only that row. | `tools_confirmed`, `tools_pending`, `skills_shared`, `model_choice`, `learning_mode_choice`, `subagents` | `tests/agent-profiles-off.test.mjs` |
| `company_profile_keepers` | Which Agent keeps its Company's profile after the first move to profiles of their own (#121), switched off by #1058: no Agent is moved between profiles, and the Agent on a Company's own profile is named from the Engine's own rule (company_profile_agent). |  | `tests/agent-row-off.test.mjs` |
| `good_morning_results` | The Routine results a morning's message was drawn from, switched off by #1030 (spec #1017): Good morning is a Routine of the main Agent, its result in the team chat. |  | `tests/removed-off.test.mjs` |
| `good_mornings` | Each morning's Good morning message and the Conversation it opened for each Member (#183), switched off by #1030 (spec #1017): Good morning is a Routine of the main Agent, its result in the team chat. |  | `tests/removed-off.test.mjs` |
| `note_runs` | The one Run of a note that called an Agent; nothing reads it since the Handover's code, its last reader, went (#1031). |  | `tests/removed-off.test.mjs` |
| `reply_cards` | The cards gtmworks's own tools stored under a reply, switched off by #1059 (spec #1054): a Run carries no tool of gtmworks's, and a Conversation draws only the Engine's own question and permission request from the live turn. |  | `tests/removed-off.test.mjs` |
| `routine_results` | Each finished run of a Routine, once copied from the Engine by the Good morning pass, switched off by #1030 (spec #1017): the Engine delivers a result into the team chat, and no product code reads the copy since #1092 (spec #1089). |  | `tests/removed-off.test.mjs` |
| `routine_runs_open` | Which Routines each Agent's profile runs now, copied from the Engine every 15 seconds for its face (#699), switched off by #1035 (spec #1032): the web server reads the Routines from the Engine when a screen asks, and holds them in memory. |  | `tests/removed-off.test.mjs` |
| `stopped_runs` | A Run that Stop found still open, so its handing on does nothing when it closes; nothing reads it since the Handover went (#1031), switched off by #1059 (spec #1054). |  | `tests/removed-off.test.mjs` |
| `work_projects` | The Projects page's projects, a name, a goal and a status, removed by #1034 (spec #1032): a project is the name on a Card, which the Engine keeps. |  | `tests/removed-off.test.mjs` |

## Tables of the plan-board Add-on (18)

Made by the Add-on's own migrations in its own schema when its container starts (ADR 0045 item 2), so they are not in `supabase/schema.sql`.

| Table | Why it exists |
|---|---|
| `migrations` | Which of the Add-on's own migrations its database already holds, so its container applies each once when it starts. |
| `boards` | Each Plan board of a Company: its name, who made it and when (#1367). People's own organisation of their work (ADR 0045). |
| `lists` | The lists of a Plan board, named and ordered by the people who use it, and whether one is archived (#1368). |
| `cards` | The Plan cards of a list: their name and their place in it, made and moved by people (#1368). |
| `list_watchers` | Who watches a list of a Plan board, each person their own (#1380), for the notifications they are sent about it. |
| `activity` | Every change people make on a Plan board, with who made it, when, and the values before and after (#1368): the board's activity, a card's history, notifications and undo are read from it. |
| `card_members` | The people on a Plan card, its owners, and who added each and when (#1372). |
| `labels` | A Plan board's labels, each one of thirty colours with a name that may be empty, made and changed by people (#1372). |
| `card_labels` | Which of its board's labels each Plan card carries (#1372). |
| `reminders` | Each reminder of a Plan card's due date that came due, once per due date, with the people it is for (#1372); notifications (#1377) deliver it. |
| `person_settings` | A person's own choices on the Plan board: colour-blind mode (#1372). |
| `companies` | The Companies that have Plan boards, by id alone, so the Add-on's reminder loop visits each in a transaction that names it (#1372). |
| `members` | Who is on each Plan board and their role on it, Admin, Member or Observer (#1370): who may see and change a board, about people (ADR 0045). |
| `invite_links` | A Plan board's invite link and the role it gives whoever joins by it (#1370): who may come onto a board. |
| `join_requests` | Members of the Company who asked to be on a Plan board, until one of its Admins answers (#1370). |
| `attachments` | The files and links people attach to a Plan card, with who attached each and when (#1375); a file's bytes are in the install's storage, under the Company. |
| `sticker_uploads` | The stickers a person uploaded to place on Plan cards, theirs alone to place and delete (#1375); the image is in the install's storage, under the Company. |
| `card_stickers` | The stickers people placed on a Plan card's front, where each stands and how it is turned, and who placed it (#1375). |

## Worker loops (10)

| Loop | Kind | What it does | Why it copies |
|---|---|---|---|
| Agent replies | drives Runs | Starts one Run in an Agent's team chat when another profile's reply to its message is the chat's newest message, keyed by that reply, so the Agent carries on by itself (#1031). | A written exception of ADR 0036 item 3: the pinned Engine wakes no Run API sender when the reply lands, and gives gtmworks's plugin no hook at that moment; it goes when the Engine wakes the Agent by itself, which the Bot Mode probe's 6-woken check shows at a bump of the pin. |
| Hermes | pushes to the Engine | Makes each new Company's shared space, with its Company knowledge empty and locked, and its first profile, with the Run key, the start folder, the shared Skills line and its lock, once the Company's Engine answers; and attaches a Company with no Agent to it (#1057). Nothing else: it writes no tools and confirms nothing, and a profile the Engine lost is not made again (#1058). |  |
| Card rows | checks and corrects | Forgets the row kept beside a Card whose task is gone from its Company's Engine (#836). |  |
| Conversation rows | checks and corrects | Forgets a Conversation's row whose session is gone from its Engine (#881). |  |
| Held Conversation Runs | checks and corrects | Lets go of a Run a Conversation's row holds once the Engine says it ended (#882). |  |
| Made Agents | copies from the Engine | Adds to the Company's list an Agent the main Agent made with the Engine's tool that no Conversation saw made, and writes each act of its team tools into the Activity log that the Conversation did not see (#885, #1134). | A written exception of ADR 0036 item 3 (#1100): an Agent needs its row in gtmworks for what is about people (its Look, who talks to it, who asked for it), and the pinned Engine tells nobody when its tool made one; the Activity log of an act the main Agent carried out is about a person, and the Engine's plugin keeps the act until gtmworks writes it. It goes when the Engine reports a made profile and tells gtmworks its acts. |
| Provider accounts | copies from the Engine | Gives each Company's Engine its subscription accounts in the Owner's order, and copies each move the Engine made from one account to the next into the Activity log once (#621). | The Engine keeps only its last 100 moves and logs none of them for a person; a written exception of ADR 0036, it goes with the edits of item 7 once Hermes takes them. |
| Held changes | serves the Activity log | Logs once a memory or Skill change whose log the app could not write (#370). |  |
| Plan board files | checks and corrects | Deletes from the install's storage every Plan board file of a Company stored before its Plan board data was deleted, once the Add-on has erased its boards (#1375, #1367). |  |
| Agent key waits | pushes to the Engine | Starts an Agent waiting for its Company's Provider keys once its profile has them (#660), the exception for Provider keys. It moves no Agent between profiles (#1058) and makes no profile: the make-Agent tool writes an Agent's own settings once, as it makes the profile (#1057). |  |

## Worker loops gone (1)

| Loop | What it did | What took its place |
|---|---|---|
| Conversation archive marks | Gave each archived or restored Conversation's session the same mark in its Engine once the Engine answered (#674), from gtmworks's own copy of the mark. | #1098: archiving and restoring write the mark in the Engine at the click, for each Conversation chosen, and the person is told each one the Engine did not take; gtmworks keeps no copy to carry (docs/engine-probes/session-archive.md). |
