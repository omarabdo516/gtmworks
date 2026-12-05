# gtmworks roadmap

Where gtmworks is going, one line per feature, grouped by area. The short list is in the [README](README.md#roadmap).

- ✅ done: merged and released, so a running install has it (an install that follows releases updates within minutes)
- 🟡 in progress: being built, partly built, or merged and waiting for its release
- ⚪ planned: decided or an idea, nothing built yet

Evidence in brackets: `#n` is an issue or pull request here, `ADR n` is in `docs/adr/`, and `decision n` or `rs 0082` is one of the owner's decision records, kept outside this repo. A pull request that builds a line marks it here in the same pull request (`AGENTS.md`).
## Next

The order Omar set on 2026-11-21 (rs 0082, rounds 3 and 4):

1. **RS Academy goes live on gtmworks.** One Company with two Business lines, each Card under its line (ADR 0038).
   - Knowledge: deep, read from every source, one section per line [rs 0082 Q3, Q12].
   - First Agents: Lead, customer problems first, then training manager, leads and follow-up, content and ads as two Agents [rs 0082 round 2].
   - Connections: the platform's MCP server already works as a remote server (`rspaac.com/api/mcp`); Google Drive (one folder), GitHub and Odoo come next [rs 0082 Q11, Q13, Q14].
   - Analysis: an Analyst Agent writes the monthly Diagnosis of the business and the marketing once Odoo, GA4 and the Meta Page are connected, Lead turns each Weak point into a Card for the Agent whose job it is, and a weekly check reads whether each fix moved its number [rs 2026-11-29].
2. ✅ **A key for a command MCP server.** An Administrator gives a command server running in the work sandbox its key or token file, which opens Google Drive (one folder), Odoo, GA4 and the Meta Page through ready-made servers [spec #1019, rs 0082 Q33, rs 2026-11-29].
3. **Triggers and efficiency.** The event door, the routine check that runs before the model wakes, and a cheaper model for routine work [rs 0082 Q16, Q20, Q21].
4. **The rest**, in the order the team's real work asks for it: publishing, presenter videos, ad campaigns, results, the monthly plan.
5. **Building from gtmworks, last.** After everything is stable [rs 0082 Q18, Q19].

Blocked now: no release since 2026-11-21 07:28 UTC (#572), so lines marked "waiting for the release" are merged but not yet on a running install.

In flight now: the Agent's screen, one awake Screen per Company shared by its Agents (spec #710, decision 0068).

---

## 1. Install and updates

- ✅ **One-line install.** One `curl` line installs a ready, tested release into `~/gtmworks`; nothing is built on the server. [#51, #60, tag v0.1.0, decision 0015]
- ✅ **`gtmworks update` from release to release.** Backs up first, refuses to go older than the data, and rolls back a failed migration. [#52, #60, ADR 0023]
- ✅ **Update ready.** Administrators see when a newer gtmworks exists and what it brings, and only versions that have an image. [#442, #444, #468, #481, decision 0051]
- ✅ **Update now.** One click updates the install through a small updater on the host, never from the web app. [#443, #445, ADR 0020 "update now"]
- 🟡 **A failed update leaves no half-made sandbox.** The previous release keeps serving and what the update made is removed. Merged; waiting for the release (#572). [#479, #549]
- ✅ **Every release is tested.** Releases publish the newest commit whose CI passed, and a release is immutable. [#49, #448, decision 0019]
- ✅ **First-run link only for the server's owner.** Setup is protected by an installer link with the code in the URL fragment. [#50, #53, decision 0016]
- ✅ **Works behind an HTTPS proxy.** Links and redirects follow the proxy address. [#40, #43, decision 0014]
- 🟡 **Backup and restore.** A backup holds every Company's database rows, Engine and work folder, and restores into an empty install. Merged; waiting for the release (#572). [#33, #357, #349, #386, #399]
- 🟡 **Fewer keys in the app.** The app and the worker get only the values they read. Merged; waiting for the release (#572). [#446, #539]
- 🟡 **Server sizes measured.** The README states two sizes (with and without video) from the install job's numbers. Merged; waiting for the release (#572). [#400]
- 🟡 **Safer failed updates.** An update that fails before its Engines start leaves the previous release's own Engine files on disk. Merged; waiting for the release (#572). [#554]
- 🟡 **A disk limit for each work sandbox.** Each Company's sandbox writes only to its own work disk of a fixed size (10 GB by default, `--disk` on `company add` and `company limits`), so one Company can no longer fill the install's disk. Merged; waiting for the release. [#507, ADR 0032]

## 2. Team and Agents

- ✅ **Lead runs the team.** The main Agent hands a job to the Agent that does it, offers to make an Agent for recurring work, and opens a new Company's first Conversation. [#434, #441, decision 0050]
- 🟡 **The main Agent manages the team from the chat.** In a private Conversation an Administrator asks the main Agent to change another Agent's model, Fallback model, thinking effort or instructions; it does it in the Engine, says the value before and after, and each act is in the Activity log under the Administrator's name. A Manager's Conversation and a Team chat are refused with the reason. Merged; waiting for the release (#572). [#1134, spec #1124, ADR 0043]
- 🟡 **The main Agent gives an Agent its Apps.** In a private Conversation an Administrator asks the main Agent to give another Agent one App or all of its Apps, and an Agent it makes starts with them. An App signed in with a key works for that Agent at once; one with a browser sign-in waits for the Administrator's sign-in, offered under the reply. The answer says which is which, and each App given is in the Activity log under the Administrator's name. Merged; waiting for the release (#572). [#1135, spec #1124, ADR 0043]
- 🟡 **The main Agent removes an Agent for an Administrator, after asking once.** Asked in a private Conversation, the main Agent says what goes for good (the Agent's memory, Skills, Routines, keys and every Conversation with it) and asks; only after the Administrator's answer, in their next message, does it remove the Agent, which leaves the Agents list, the sidebar and the Conversations lists as it does from Settings, and the Activity log has the removal under the Administrator's name. It never removes itself, and anyone else is refused. Merged; waiting for the release (#572). [#1136, spec #1124, ADR 0043]
- ✅ **Lead makes an Agent from a plain request.** The Administrator says what is needed and Lead creates it in the Engine. [#12, #13, #89, #91]
- ✅ **Ready-made roles.** Lead starts from a proven role (ads, ad reviewer, article writer, numbers, coder) and the gallery sits beside its composer. [#14, #102, #104, #189]
- ✅ **One Engine profile per Agent.** An Agent is its own profile with its own memory, Skills and settings, and the main Agent keeps the Company's first profile. [#119, #120, #121, ADR 0016, decision 0035]
- ✅ **Agent settings are the Engine's real settings.** Name, About, How it works, thinking level, model, Skill switches, saved with a bar, in five groups with Advanced last. [#125, #161, #175, #176, #179, #180, #352, #615]
- ✅ **The main Agent is the Company's own.** It is the Agent on the Company's own profile, written once when that profile is attached: no screen or function moves the mark, removing it is refused, and the database refuses a second main or one off the Company's own profile. An update puts a moved mark back and logs it once, or refuses and names a Company with no Agent on its own profile. [#425, #431, #1096]
- ✅ **Agents propose changes to themselves.** An Agent proposed a change to its model, instructions or settings; the Administrator edited, then approved, and the Agents list showed "Proposal waiting". Ended by #887: no Agent proposes a change any more, and an Administrator changes an Agent's settings in Settings. Removed by #930 (spec #926, ADR 0033 item 6): no screen lists, marks or answers a proposal, also one left from before, and a Manager or a Contributor who wants a setting changed tells an Administrator; the table is kept, unread, until the removal spec drops it. [#19, #178, #482, #484, #887, #926, #930]
- ✅ **Every Agent asks any other Agent (Handover).** In a Conversation, any Agent handed a job to any other, and the asked Agent could hand on in turn. Replaced by #1031 (spec #1017, ADR 0037 item 6): Agents message each other from their team chats with the Engine's own tool, the team sees the message and the reply in both chats and the asking Agent carries on by itself, and from a private Conversation an Agent makes a Card for another; the Handover's table is kept, unread, until the removal spec drops it. [#475, #476, #477, decision 0057, #1017, #1031]
- ✅ **A Member asks for an Agent hidden from them.** The main Agent said so without naming it, and an Administrator or Manager opened it. Ended by #887: the main Agent no longer makes a request for an Agent or to open one. Removed by #930 (spec #926, ADR 0033 item 6): no screen lists or answers a request, also one left from before, and a Manager or a Contributor who wants an Agent, or one opened for them, tells an Administrator, who chooses which Agents each Member talks to; the tables are kept, unread, until the removal spec drops them. [#17, #167, #500, #887, #926, #930]
- ✅ **Per-Member Agent visibility.** The Administrator chooses which Agents each Member sees. [#15, #190]
- 🟡 **Agent faces and status.** Faces look, blink and hop, a dot shows state, and the sidebar tile flashes when Lead makes an Agent. Merged; waiting for the release (#572). [#133, #134, #184]
- ✅ **Agent faces as living orbs.** Every Agent is an animated gradient orb in its own look, kept on the Agent from the moment it is made: a shape, a colour and a temperament, given automatically, a ready-made role's face in the gallery the face it gets (#696, #697). It breathes, blinks, glances and looks toward the pointer, and stays still with reduced motion (#697). The Administrator changes any Agent's look in a small window from its face, its card or Settings, or resets it to automatic, each change in the Activity log (#698). Its face tells its state for the reader, waiting on them, working, stuck, asleep or idle, in the sidebar within 5 seconds (#699); in the open chat it listens while the person writes, thinks, works and is done, the reply being worked on 24px and moving (#700); a made Agent is born once for whoever asked for it, greets, and perks up when named (#701); a removed Agent keeps its face and name in its Conversations, Handovers, Cards and the log (#702). The look is approved in `design-reference-orb/`. [#694, #696, #697, #698, #699, #700, #701, #702, decision 0067, ADR 0027]
- 🟡 **Full power first.** An Agent gets the Engine's whole power, publishing and spending included when a Member asks; a limit is added only after a real problem. Agent levels were removed. Merged; waiting for the release (#572). [#391, ADR 0020 "full power", decision 0053]
- 🟡 **Standing permissions with Revoke.** "Always allow" answers are listed with who and when, and an Administrator or Manager can revoke one. Merged; waiting for the release (#572). [#163, #164, #165, #166, #499]
- ✅ **The Agent's details show its files and its screen.** [#21, #194, #195, #208]
- ✅ **Stop ends the whole Handover chain.** Stop in a chat also stopped every Handover started from it. Replaced with the Handover by #1031: Stop in a Conversation stops its own Run, as before, and a team chat turn cannot be stopped. [#474, #478, PR #571, #1031]
- 🟡 **Add a file for the Agent to work from.** The files tab is disabled today; needs a proof on the pinned Engine first. [#196]
- ✅ **The Agent's screen: watch and wake.** Its real state and picture in the Agent's details, a large view that keeps refreshing, and "Wake it". [#712, replaces #197]
- ✅ **The Agent's screen: take control.** Take control for one session, live through gtmworks's own stream, then "Done"; closing, leaving or losing the connection gives it back, and anyone else watching sees who has control. [#713, replaces #198, ADR 0029]
- ✅ **A handed step opens the screen.** An Agent hands a step over "on my screen": its card's "Open the screen" opens the view on "Done it", the Screen waits on its person with a banner, and "Done it" there is the chat card's one record. [#714, replaces #199]
- 🟡 **Pause and resume an Agent.** The Settings page has the button, but the pinned Engine cannot pause one Agent, so the issue is closed while the control stays "Soon" in the test (unclear). [#177, commit 4748aca4]
- ✅ **Business line inside a Company.** A Company's lines (RS Academy: the platform and the offline and live courses), each written as a shared Skill and made by an Administrator in the Company's settings; every Card sits under its line or the whole Company, the board filters by line, and the Diagnosis gives every number by line. Writing RS Academy's two lines and the Diagnosis by line is install work on Omar's install. [ADR 0038, gtmworks 0092, #1050, #1157–#1165]
- ⚪ **Repo manager Agent.** A specialist Agent that follows each repo; deferred until the other Agents prove efficient and stable. [rs 0082 Q14, Q18]

## 3. Conversations

- ✅ **Conversations with an Agent.** One person's private exchange with one Agent; any Member except a Viewer may start one. [#6, #8, #25, #39]
- ✅ **A Conversation is kept on the Engine only.** A Conversation is one session in its Agent's Engine: it opens on its last 50 messages read from there, a message is one Run on that session whose reply, Steps, question and request to act arrive live, a second message waits in the Engine's queue, and gtmworks keeps one row about whose it is. The old record is switched off and left untouched for Omar to remove. [#864, #875, #876, #877, #878, #879, #880, #881, #882, #883, ADR 0033]
- ✅ **Cards inside replies.** Draft card, review card, question card, handed step card, and "Used N tools" under a reply. [#136, #137, #138, #139, #140, #141]
- ✅ **Each step live while an Agent works.** The line under the transcript names the Agent and the tool it runs now, and the turn's steps list fills in before the reply, in a Conversation, read from the Run's own event stream in the Engine. [#646]
- ✅ **Permission requests in the chat.** "Allow once / Always allow / Don't allow", also waiting in "Waiting on you". [#163, #165, #321]
- ✅ **Composer.** "+" menu, `@` and `/` suggestions, image attach, and the `/agent` command, offered to an Administrator only (#1202). Commands that handed a job to an Agent, /campaign, /report, /review and /article, were offered too. Ended by #1097: each named an Agent made from a ready-made template, and no Agent is made from one now. [#153, #154, #155, #156, #158, #159, #1097, #1202]
- ✅ **Dictation in Egyptian Arabic.** The Administrator picks a speech-to-text provider; Deepgram Nova-3 first. [#160, #430, #435]
- ✅ **An Agent's voice settings.** Voice, speed and "Listen". [#162]
- ✅ **A reply read aloud.** "Read aloud" under a reply speaks it in the Agent's own voice through the Engine's speech route, with Stop and "Reading aloud", and a person's own switch reads every new reply aloud. [#1482]
- ✅ **Voice settings for the whole Company.** The Administrator sets Hermes's own speech-to-text options once: provider, model, language (Automatic included), vocabulary and silence trim, for every Agent. [#863]
- ✅ **Dictation by a shortcut, and a Member's own voice.** Ctrl+Shift+Space starts and stops dictation; on Your voice each Member sets their own longest recording, the pause that ends their turn and the thinking sound, which override the Agent's for them alone. [#1481]
- ✅ **Channels.** A general channel and team channels with chosen Members and Agents, with unread counts, where an Agent answered only when called by name. Ended by #922 and #923 (spec #921, ADR 0036 item 5): Channels were removed, and the team talks in a Card's comments on the board and each person in their own Conversation; the Channel tables are kept, unread, until the removal spec drops them. [#23, #24, #109, #118, #152, #921, #922, #923, #924]
- ✅ **Channel replies carried cards and steps; mentions reached the right person.** Ended with Channels by #922 and #923; calling a Member by "@" left with them. [#148, #149, #150, #151, #200, #921]
- ✅ **An Agent sends a file in its reply.** Any file it made in its own work folder (a PDF, a spreadsheet, an image) comes as a file to open and download, images as thumbnails, in a Conversation; one it cannot send is named, never shown as a path. [#708, ADR 0028]
- ✅ **Team-work rules.** The author comes from the session, a busy Agent queues the next Member's message, a message to a person does not wake the Agent, and a Member keeps a private note. [#65, ADR 0015, FEATURES.md rules a to g]
- 🟡 **Errors that say why.** No model connected, a model error that cannot pass (in a Conversation, a handover or a Card note), a missing image, and a stopped Engine that waits up to ten minutes. Merged; waiting for the release (#572). [#368, #413, #422, #428, #457, #530, #602]
- 🟡 **A chat with no AI provider says so, and the message stays.** A Run that fails before its model call stops thinking within seconds, names the missing provider with the way to Settings › Providers for an Administrator (another Member is told to ask one), and the person's message is still in the Conversation after a reload. Merged; waiting for the release (#572). [#1101]
- ✅ **Good morning.** A Routine of the main Agent with "send the result to the team chat" on: its message arrives in the main Agent's team chat and the Agent answers it there, and it is listed, timed, paused and deleted among that Agent's Routines. The first start after #1030 switched an existing Good morning job to the team chat once, keeping its time; a new Company has none until a person adds a Routine. Its own machinery (the new chat with a card for each Member, its lease, the worker's loop and its copies of Routine results, the row on the main Agent's page) left the product; its tables are kept, unread, until the removal spec. [#182, #183, #506, #524, #1017, #1030]
- ✅ **Empty chats help.** Lead's four suggestions, and "Try starting with this sentence" for a new Agent. [#170, #171, #292]
- ✅ **A chat starts a Card, and a Card has its Chat.** [#144, #145, #146, #147]
- 🟡 **Reliable queued turns.** A retried turn whose stored image is gone still holds up its Conversation; a job command became a Card given to the Agent of its role, which asked on the Card (#844), until the job commands ended with #1097. A stopped Engine no longer fails the start of queued turns and Handovers: they wait within their own time limits (#514). [#465, #470, #530]
- ⚪ **Talk to an Agent live by voice.** A full-duplex voice mode while the Agent works in the background, separate from dictation; candidate `gpt-live-1`. [decision 0052]

## 4. Work: board, cards, projects, routines

- ✅ **The board.** The Company's Engine's own Kanban board: five columns over the Engine's statuses, followed live, with drag and Undo and filters by Assignee and Project; the old board is switched off and its tables were dropped after a checked backup. [#34, #131, #168, #174, ADR 0013, ADR 0033, #831, #846, #1296]
- ✅ **The Card window.** A Card opens over the board in the Engine's Card window, with its Comments, Activity, Runs and files. [#116, #835, #843]
- ✅ **Board, calendar and list views of Cards.** The list and the calendar read the board's own Cards from the Engine: the list sorts and filters them by Assignee, status and Project, and the calendar places each on its publishing date, undated Cards beside it. [#34, #845]
- ✅ **Reviews.** A Card handed in for review is passed or sent back by an Administrator, a Manager or an Agent that reviews the work; the old board's Versions and Approvals left with it (#846). [#839, GLOSSARY.md Review]
- ✅ **"Waiting on you".** One list for the board's Cards that wait on you, questions and permissions, on the Engine's board's first column; the request queues left it (#930). [#16, #165, #200, #841, #846, #930]
- ✅ **New card.** Make a Card from the board with a title, a description, an Assignee and a publishing date. [#188, #452, #836]
- ✅ **Alone or with a team.** First run asks one question; "Alone" hides the team parts until the first Member joins. [#9, #10, #186]
- ✅ **Comments.** A Card's comments are the Engine's, each under its writer's name; the old board's notes stay in the Activity log as written. [#22, #114, #200, #838, #846]
- ✅ **Activity log.** One log for the Company with paging and filters. [#11]
- 🟡 **Routines.** Each Agent's recurring work in its details and in Settings, added with one sentence, run now, paused, with the last result, and its text, its own model and its own Skills changed after it is made. Merged; waiting for the release (#572). [#31, #205, #488, #517, #1258]
- ✅ **A Card's Project.** A project is the name a Card's work goes under, given only when the Card is made, by which the board, the list and the calendar filter; the Projects page is gone and its old address opens the board. The word left with spec #1050 (ADR 0038): the `tenant` is now the Card's Business line. [#1034, #1165, GLOSSARY.md Business line]
- 🟡 **A Card in review whose Manager cannot see its Agent.** It can wait on a person who cannot open it. [#513]
- 🟡 **Board polish.** A drop leaves the board where the Card was let go instead of scrolling back to its old place (#556 ✅); a Card hidden by its Agent stays hidden everywhere. [#228, #367]
- ✅ **A board like the Hermes Kanban board.** Cards assigned to an Agent or a person ("Assign to me"), Agents claim and move their Cards themselves, and a Card's details cut to the minimum: the board is the Engine's own Kanban board, in the look approved in `design-reference-card/`. [decision 0065, ADR 0026, ADR 0033, #831]
- ✅ **Archive Cards and Conversations.** One or several, with Undo and an archived filter, and an "All conversations" page. [decision 0065, ADR 0026, #667]
- 🟡 **Delete and export a Conversation of your own.** From its menu or its row in All conversations a Member downloads it as the Engine exports its session, or deletes it for good after confirming: the Engine's session first, then gtmworks's row with what waited on it, and the Activity log names who and its title. A Run still open, or an Engine that does not answer, deletes nothing and says so. Merged; waiting for the release (#572). [#1261, #1126]
- 🟡 **Plan board.** The people's board, where the team organises the content plan and its own work in lists of Plan cards, an Add-on an Administrator installs inside gtmworks: a container of its own behind gtmworks's sign-in, every feature of the board the team works on today, an Agent only mentioned in a Plan card's comments. Built so far: the Add-on's page opens inside gtmworks's frame behind its gate, and an Administrator installs, updates and removes it from the Add-ons page, the updater on the server carrying it out, its boards kept in its own schema when it is removed, on a source install (a release leaves it out until its image is published); a Member makes boards, adds, renames, reorders, archives and restores lists, adds Plan cards at the top or end and drags them within and between lists, and acts on a whole list from its menu (copies it, moves it on its board or to another with its cards, moves, sorts or archives all its cards, watches, pins, colours or collapses it, and sets a card limit that warns when passed), each change an entry of the board's activity; a Plan card opens at its own address with its title, list, members, labels in 30 colours (with a colour-blind mode) and its start, due date, repeat and reminder, the arrow keys going to the next card; every change reaches everyone on the board within a second, and a board whose connection dropped catches up when it is back; each board has its Admins, Members and Observers and is private, the Company's or public by its link, its Admin inviting people of the Company by name, email or an invite link and answering requests to join, a Company Administrator Admin of every board and a Company Viewer at most an Observer; the board menu renames, describes, stars, watches, copies (with or without its cards), closes, reopens and deletes a closed board, its Admin sets who may comment, who may add members, Company editing, the complete status, covers, card counts and card aging, and its Activity (All and Comments) and Archived items (searched, restored, deleted, one or many at once) open from it. [spec #1365, ADR 0045, decision 0121, #1366, #1367, #1368, #1369, #1370, #1372, #1380, #1381]
- 🟡 **Search.** Ctrl K (⌘ K on a Mac), or the sidebar's search button, opens one search box over any page: a person's own Conversations by their titles, the views they may open, the actions and the settings their Role allows, nothing they may not see. Merged; waiting for the release (#572). [#1476, A148]
- ⚪ **Monthly plan.** A month of Posts with date, pillar, offering, segment and hook, built from the approved Diagnosis and shown as the calendar. [GLOSSARY.md Monthly plan, Post, Pillar; no code in app/ or lib/]

## 5. Knowledge and skills

- ✅ **gtmworks stores nothing Hermes already keeps.** Skills, knowledge, rules, run steps and usage live in the Engine and are read from it. [#340, #343, #344, #345, #346, #347, ADR 0017, ADR 0022]
- ✅ **Company knowledge.** What every Agent's Run is given, kept as the shared Skill `company-knowledge`. [#27, #111, #344]
- ✅ **The Company's shared Skills folder.** One folder every Agent reads; the Company knowledge is kept there. [#122, #222, #929]
- ✅ **Skills per Agent.** Switch a Skill on or off, write one into an Agent's profile, and open a learned Skill's page with its own text in one column under Steps. The reference's "See before and after" was not shipped (#365): the pinned Engine has no management route over a Skill's earlier versions, so the page has no Before and After, no version, no Why and no restore. [#180, #181, #343, #365]
- ✅ **Lessons.** An Agent saved a lasting rule it was told, and a Contributor's rule was suggested to the team and waited for an Administrator or Manager. Ended by #929 (spec #926, ADR 0033 item 6): the rule record and the approval of a lesson were removed, and a person tells an Agent what to remember, which it keeps in its own memory, while what the whole team shares is written in Company knowledge; the rules an Agent held stay in its instructions, and the rule table is kept, unread, until the removal spec drops it. [#18, #25, #106, #110, #926, #929]
- 🟡 **Learning mode, "Forget this", "Restore the previous version".** Merged; waiting for the release (#572). Every Agent learns by itself: the learning mode is removed, and the Engine's write approvals are held off for every Agent; it returns only if the Engine offers a way to list and approve held writes (#1483, ADR 0046). "Forget this" on a rule left with the rule record (#929). [#28, #436, #938, #1483]
- 🟡 **Agent memory.** The Memory tab: read, edit in place, search, forget with undo, reset; a change the Engine holds always gets its log row. Merged; waiting for the release (#572). [#191, #192, #193, #350, #353, #370]
- ✅ **Usage.** Token use read from Hermes. [#32, #347]
- 🟡 **Settings writes that cannot go stale.** A conditional write for an Agent's settings, and removing one standing permission atomically. [#486, #503]
- 🟡 **Find a setting by name.** `/` or the search above Settings' sections finds a section by its name in the interface language, only among those the Role may open. Merged; waiting for the release (#572). [#613]
- ⚪ **Offerings and Segments as lists.** A Company's own list of what it sells and to whom, each Offering linked to its Odoo products; today a Card carries "offering" and "segment" as plain text. [GLOSSARY.md Offering, Segment; `work-actions.ts` fields]
- ⚪ **Key dates.** Dates the content is built around, written by the team or read from Odoo events. [GLOSSARY.md Key date; no code]
- ⚪ **Stronger memory, like Omar's vault and Hindsight.** A memory provider per Company on its Engine, one bank shared by its Agents. [decision 0056]
- ⚪ **Deep Company knowledge for RS Academy.** Read from every source (the Odoo, platform and sales-agent repos and vault notes), not a summary of one folder. [rs 0082 Q12]

## 6. Connections and tools

- ✅ **Connect apps.** A sheet from the sidebar, the account menu and the composer; the Engine's own catalogue of apps, each turned on or off per Agent. [#30, #112, #201, #202, #320]
- ✅ **The "Connect X" card.** An Agent asks for an app it needs, with "Later" and "Connect". [#203, #204]
- ✅ **Any remote MCP server.** By address, with no sign-in, a token or OAuth, and every app comes with all its tools. [#458, #461, ADR 0021]
- 🟡 **Command MCP servers run in the work sandbox.** Merged; waiting for the release (#572). [#550, #459 (the issue stays open for Open Design), ADR 0024]
- ✅ **Model connection per Company.** A ChatGPT or Claude subscription signed in once on the Company's own Engine, or an API key written to every profile. [#3, #123, #124, #251, #384, #438]
- 🟡 **A work sandbox per Company.** Terminal, files, code, fonts and a Screen, reaching the internet only, with the Library showing its work folder. Merged; waiting for the release (#572). [#389, #390 to #400, ADR 0018, ADR 0020 "work sandbox image"]
- ✅ **Each Company runs on its own Engine.** `gtmworks company add` makes one, with a first-Administrator link. [#378, #379 to #387]
- ✅ **The install owner's Hermes dashboard.** The install owner, as an Administrator, opens their Company's own Hermes dashboard from Settings for technical pages such as logs (every other Administrator has gtmworks's own settings only, #915), behind gtmworks's sign-in, in gtmworks's colours and their language, with every Hermes page and setting; showing a key, updating Hermes, importing a backup and making or removing a profile are refused, and an open page closes within five seconds of losing the Administrator Role. [#866, #869 to #874, ADR 0033]
- ✅ **A key for a command MCP server.** A command server in the work sandbox gets its key or token file from the Administrator, never from an Agent; it is what Google Drive and Odoo need. [rs 0082 Q33]
- 🟡 **The app list follows the person.** The browser's copy of a Company's apps is the signed-in person's alone, and is dropped when someone else signs in without the tab reloading. Merged; waiting for the release (#572). [#552, #599]
- ⚪ **Google Drive, one folder only.** Agents read, write and organise inside one folder, "RS Academy", through a separate Google account the Administrator shares that folder with (a Google sign-in cannot be limited to one folder), on a ready-made Drive MCP server in the sandbox. [rs 0082 Q11, Q13, Q31]
- ⚪ **GitHub, read and issues.** GitHub's own remote MCP server with fine-grained tokens on the chosen repos: Agents open issues labelled `from-agent`, Lead reads pull requests, checks and issues. Works with today's remote MCP support. [rs 0082 Q14]
- ⚪ **Odoo.** A ready-made Odoo MCP server, read-only first with its own Odoo user; later the Agents read the whole ERP, find problems and propose fixes. gtmworks is not a CRM and leaves leads in Odoo. [rs 0082 Q5, Q32]
- ✅ **Several model accounts with failover.** Add more than one Claude or ChatGPT account and an API key; the Engine already switches, gtmworks needs the screen to add and order them. Adding and naming each one is built (#618), and so are ordering them and switching one off without signing out (#619); so is a request going on on the next account of its kind in that order when one runs out (#621), and moving to the Fallback model only once every one of them ran out (#622), each such move logged in Activity (#644); an Administrator applies the Fallback model to every Agent at once and gtmworks keeps none of it, each Agent's page showing the one its profile holds (#937); the default model is applied the same way, and no Agent follows the Company (#938); a model has no switch of its own, so every model a switched-on Provider lists is offered (#939); a Provider's name is kept beside its order and its switch, in one row (#940). [decision 0055, spec #611]
- ⚪ **T3 Code as a connection.** Route 1 (any MCP server) is built; a ready-made T3 entry is open and less likely now that Omar builds on Claude Code cloud sessions. [decision 0054, rs 0082 Q19]
- ⚪ **Messenger conversations as a source.** The customer problems Agent reads them. [rs 0082 Q15]

## 7. Content, design and publishing

- ✅ **Hand a step to a person.** What no Agent may do (publish where there is no API) is prepared by the Agent and marked "Done it" by a person. [#139, #140]
- 🟡 **The Library.** Files each Agent made in the work sandbox, with a read-only preview and download. Merged; waiting for the release (#572). [#194, #195, #395]
- ✅ **Ready-made roles for content.** An article writer (leaves drafts in WordPress), an ad reviewer, a numbers reader. [#14, `ready-made.en.json`]
- ✅ **A Card carries its publishing date.** Kept beside the Engine's Card, set in New card, the Card window and the calendar; the old board's caption fields and design Versions left with it (#846). [#116, #836, #845]
- ✅ **Buffer and Hootsuite as connected apps.** An Agent can schedule through them today. [#458, `lib/app-catalogue.mjs`]
- 🟡 **Designs made by Agents with an Open Design the Owner runs.** The Owner puts Open Design in the Company's work folder and starts its daemon (`docs/open-design.md`); the apps sheet's Open Design card is the command card filled in, so an Agent with it on makes designs with the model set up inside Open Design. gtmworks ships none of it: neither the app (#910) nor the work sandbox image (#911), which is smaller for it. Merged; waiting for the release (#572). [spec #909, ADR 0035, decision 0079]
- ⚪ **Publishing to Meta, Instagram and TikTok.** gtmworks publishes at the approved time; no key enters a sandbox. No ticket yet. [decision 0045, decision 0046, GLOSSARY.md Post]
- ⚪ **Presenter videos made from a Card.** The ad presenters (Mariam, Mansour) move from Omar's Hermes into gtmworks; the sandbox already offers the machine for rendering. [decision 0045, ADR 0018]
- ⚪ **Company Voice.** Tone, dialect, examples, calls to action, hashtags; every change is a new version. [GLOSSARY.md Voice; no code]
- ⚪ **Content rules and Brand check.** Rules a post must follow, checked after the caption is written and on every edit. [GLOSSARY.md Content rule, Brand check; no code]
- ⚪ **Content pillars.** Kinds of content with a target share of posts. [GLOSSARY.md Pillar; no code]
- ⚪ **Publishing page.** The sidebar's Publishing and Campaigns entries are empty today. [`lib/navigation.ts`]

## 8. Ads and campaigns

- ✅ **Meta Ads and TikTok Ads as apps.** Connect them by sign-in and every tool comes with them. [#458, `lib/app-catalogue.mjs`]
- ✅ **A ready-made ads Agent.** Plans Facebook and Instagram campaigns, watches cost per lead, proposes pausing waste. [#14, `ready-made.en.json` line.meta]
- ✅ **Hand a job with /campaign.** [#159]
- ⚪ **Sign in with Facebook for the Meta Page.** The Page's read token comes from a sign-in button, as Meta Ads does, instead of being pasted from the Company's Meta app. No ticket yet. [decision 0091, #1024]
- ⚪ **Google Ads as a ready-made connection.** Not in the catalogue today. [`lib/app-catalogue.mjs`, rs 0082 integrations]
- ⚪ **Ad campaigns in gtmworks.** A campaign as Meta or Google define it, with its own budget, linked to a Project; gtmworks has none of its own. [GLOSSARY.md Ad campaign; the Campaigns page is empty]
- ⚪ **Content and ads as two separate Agents that work together.** RS Academy's Team v1. [rs 0082 round 2]

## 9. Results and numbers

- ✅ **The Numbers page.** Four figures (spend, leads, cost per lead, revenue), a period switch, a leads chart and a channel table, with "waiting for approval" and "what the agents did this week". [#35, #134, #172]
- 🟡 **Numbers from connected apps.** The page reads through `connectedApps()`, which returns an empty list today, so no live figure shows; the issue is closed but the source is a stub (unclear). [#35, `lib/numbers.mjs`]
- ⚪ **Results as records.** A number for a period, read from a connection or typed in by the team, such as leads by source and sales per offering. [GLOSSARY.md Result]
- ⚪ **Monthly Diagnosis.** An Agent's read of the business and the marketing that names its Weak points, each a Card for the Agent whose job it is, approved inside the Company before the monthly plan. RS Academy runs it first, as Agent work on the Engine's Routines and board. [GLOSSARY.md Diagnosis, Weak point; rs 2026-11-29; no code]
- ⚪ **Results for a Project.** Sales and leads per Project. [GLOSSARY.md Project]
- ⚪ **Sales, Performance and Strategy pages.** Sidebar entries that open empty. [`lib/navigation.ts`]

## 10. People, roles and access

- ✅ **Roles.** Administrator, Manager, Contributor, Viewer, and no agency layer. [#7, ADR 0012, GLOSSARY.md Role]
- ✅ **Sign in with email and password.** [#41]
- ✅ **Invite links without email.** One use, seven days, with the role and the Agents the person will see. [#948, ADR 0019]
- ✅ **Password links without email.** An Administrator or a Manager makes one from the Team page for a Member who forgot their password; one use, 24 hours, and it signs out the Member's other devices. A Company's last Administrator, and the install owner, get theirs from `gtmworks company password-link` on the server. [#954, #955, ADR 0019]
- ✅ **Several Companies in one install.** Each with its own data, Engine and work sandbox; a role in one grants nothing in another; proven by database tests. [#378, #382, #383, #337, ADR 0004, ADR 0018]
- ✅ **Every route checks the role.** A route-to-permission table, re-checked on each request. [FEATURES.md rule b]
- ✅ **Team table and Team dialog.** Invite a Member inline, "Invite sent" rows. [#185, #187, #207]
- ✅ **Separate Grants.** Publishing, money figures and customer data were switches on a Member and an invitation that decided nothing. Removed by #931 (spec #926, ADR 0033 item 6): Settings › Members changes a Member's Role and removes a Member (#1351; the old Members page opens there) and shows no Grant switch, Administrator, Manager, Contributor and Viewer keep their fixed meanings, and the Grant columns and `role_permissions` are kept, unread by product code, until the removal spec drops them. [foundation migration `members`, #926, #931]

## 11. Triggers and efficiency

- 🟡 **Routines on a schedule.** An Agent works while the person is away. Merged; waiting for the release (#572). [#31, #205]
- ✅ **The morning message.** Good morning is a Routine like any other, delivered into the main Agent's team chat by the Engine (#1030). [#182, #183, #1030, rs 0082 Q20]
- ✅ **Usage from Hermes.** What each Agent spent. [#32, #347]
- ✅ **Routine results kept as they end.** Ended by #1030: the morning no longer reads a night, so nothing copies a Routine's results; a Routine's row opens its last result from the Engine, and one switched to the team chat delivers it there. The copies are kept, unread, until the removal spec. [#535, #1029, #1030]
- 🟡 **Routine writes in order.** Ordering guarantees for a Routine's writes; "making another Agent main stops an interval schedule". [#555, #527, #532]
- ⚪ **Event door.** A webhook signal from the platform (payment, report) or GitHub reaches the right Agent, built on Hermes webhook subscriptions. [rs 0082 Q20, Q21]
- ⚪ **Routine check before the model wakes.** A cheap script runs first (Hermes cron `script` gate with `wakeAgent=false`) for sources that cannot send events, such as Odoo and Messenger history. [rs 0082 Q20, Q21]
- ⚪ **A cheaper model for routine work.** Routine runs use a cheaper model than Omar's conversations. [rs 0082 Q20]

## 12. Building from gtmworks

Last on the roadmap, after everything is stable [rs 0082 Q19].

- 🟡 **A work sandbox with terminal, files and code.** What a coding Agent needs, in the Company's own sandbox. Merged; waiting for the release (#572). [#389, ADR 0018]
- ✅ **A ready-made "coder" role.** Builds a written change request, runs tests, opens a pull request and stops. [`ready-made.en.json` line.coder]
- ⚪ **Code Cards and the coding Agent.** Software work on the same board, read from its pull request. Closed as not planned for v1 and reversible. [#36, decision 0043]
- ⚪ **The coding process inside gtmworks.** Grill, spec, tickets, build, verify, run from gtmworks the way Omar runs it with Hermes. [rs 0082 Q14, Q19]
- ⚪ **Repo manager Agent.** See section 2. [rs 0082 Q18]

## 13. Quality and how gtmworks is built

- ✅ **Fast, trustworthy checks.** A draft runs the fast checks only, a ready PR runs the full suites it needs, 7-day quarantine for flaky tests, install areas of their own. [#255, #332, #333 to #338, #402 to #410, decision 0049]
- ✅ **Screens held to the design system.** No screenshot is compared in CI: each screen is checked once at delivery against `DESIGN.md` and the approved reference, and text contrast is measured by the browser suite in both languages. The tokens, every stylesheet's colours, shadows, radii and fonts, and each component `DESIGN.md` names are held to its values, read from the drawn page in light and dark, Arabic and English. The navigation budgets run on main only and open one issue on a failure. [#257, #291, #805, #808]
- 🟡 **The approved design is matched screen by screen.** Merged; waiting for the release (#572). [#4, #8, FEATURES.md, #127 to #135]
- 🟡 **Cloud Claude Code sessions.** One command brings up the full local app and walks it as a person; Matt's skills are vendored. Merged; waiting for the release (#572). [#473, #485, #487]
- 🟡 **Flaky tests and CI.** About two dozen open issues (flaky journeys, dockerd in cloud sessions, a missing visual baseline, a hydration mismatch). [#497, #501, #510, #520, #521, #522, #526, #528, #529, #534, #537, #540, #542, #546, #547, #548, #553, #557, #559, #560, #561, #564, #566, #568]
- 🟡 **The parent spec of the team workspace.** Spec #1 is still open with its remaining tickets. [#1]

---

## Not on the roadmap (decided against or out of scope)

- gtmworks is not a CRM; leads stay in Odoo. [rs 0082]
- The assistant a customer talks to lives in the platform, never in gtmworks. [rs 0082 Q8]
- No second task engine: Hermes owns agent work. [PRODUCT.md, ADR 0017]
- An outside-agent API and "connect a Hermes you already have" were removed. [#341, #342]
