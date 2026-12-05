# gtmworks

A self-hosted marketing operating system that the person who installs it runs for one or many companies: monthly strategy, content calendar, captions, designs, publishing, metrics and comments, each company kept apart from the others.

## Language

The UI defaults to English and ships a complete Arabic translation in Egyptian Arabic, worded as in the approved reference. Each person chooses their account language. Direction follows that language; authored content keeps its own direction. Every new interface string is added to both catalogues.

Sidebar labels: Home / الرئيسية; Inbox / الوارد; Work / الشغل; Team / الفريق (Agents / الوكلاء والأتمتة, Skills / المهارات, Activity log / سجل النشاط); Agents / الوكلاء (Company chat / محادثة الشركة, Account manager / مدير الحساب, Writer / الكاتب, Designer / المصمم, Critic / الناقد).

Permission roles: Administrator / أدمن; Manager / مدير; Contributor / مساهم; Viewer / مشاهد.

### Who

**Company / شركة**:
One client business served by the product, with its own data, connected accounts and voice. RS, Aleem and Rayan & Samir are three separate companies.
_Avoid_: tenant, brand, client, account, workspace

**Person / شخص**:
Someone who signs in to the product. A person on their own has access to nothing.
_Avoid_: user, account

**Member / عضو**:
A person's place in one company, carrying the role they hold there. One person can be a member of many companies with a different role in each.
_Avoid_: user, seat, staff

**Agent / وكيل**:
A named worker running in Hermes, attached to a Company with a free name and speciality. On the bundled Engine an Agent is one Engine profile, with its own memory, Skills and settings (ADR 0016); the people who talk to the same Agent share its memory. Each Company has one default Agent for new conversations, its main Agent. A profile serves one Company only, inside that Company's own Engine (ADR 0018); the bundled Hermes is the only kind of Engine (ADR 0017). It gets the Engine's full power: it may publish and spend, through its apps or on its Screen, when a Member asks, with no sign-off first (ADR 0020). Removing an Agent removes it for good: an Owner confirms it, its profile is deleted in the Engine with its memory, Skills, Routines and keys, and every Conversation with it goes; the Activity log keeps the entry, and the Activity log and its Cards keep drawing its name and face. Its Cards stay on the board with no Agent working them.

**Main Agent / الوكيل الرئيسي**:
The Company's default Agent, the one people talk to first, and the manager of the Company's team: it gives a job to the Agent that does it (in its Team chat it messages that Agent; in a person's private Conversation it does the job itself, with sub-agents if it needs them), makes a Card on the board only when a person asks for one, offers to make an Agent for recurring or specialist work no Agent does, and does small one-off jobs itself. It makes an Agent itself, in a Conversation with an Administrator who says yes, with one tool that gtmworks's plugin gives it inside the Company's Engine, which the Engine calls natively: the tool makes the new Agent's profile with its name, its speciality and its first instructions, and the Agent appears in the sidebar and the Agents list with an automatic Look, ready to talk to. In that same private Conversation it changes another Agent's model, Fallback model, thinking effort or instructions with the plugin's second tool, removes another Agent with its third, only after saying what goes for good and the Administrator's answer in their next message, and gives another Agent the Apps it has with the fourth; an Agent it makes starts with every App it has, those signed in with a key working at once and those with a browser sign-in waiting for the Administrator's sign-in. Each act is in the Activity log under the Administrator's name (spec #1124). Anyone else who asks is refused, and the main Agent tells them only an Administrator manages the team; nothing waits on anyone (spec #865). On a new Company it opens the first Conversation, with a few questions about the Company and the first Agents it proposes to make (Omar, 2026-11-20). The bundled Engine names it Lead; it is the Company's own Agent, the one on the Company's own profile `co-<company id>`, and it cannot be changed or removed: no other Agent can be made main, and an update puts a moved mark back on it. The Agent that was main when its Company moved to a profile per Agent keeps that profile with everything in it; every other Agent gets `ag-<agent id>`.
_Avoid_: default bot, assistant, orchestrator

**Look / شكل الوكيل**:
An Agent's shape, colour and temperament, the same for everyone in its Company. It is given when the Agent is made and stays its own, after the Agent is removed too. Each of the three is automatic until an Administrator picks it, and may be reset to automatic. Only an Administrator changes it.
_Avoid_: avatar, theme, skin, picture

**Temperament / طبع**:
The character an Agent's face carries: calm, energetic, warm, dreamy, neat or caring, shown by its eyes, its breath and the way it looks around. It changes nothing in how the Agent works or writes.
_Avoid_: personality, mood, tone, soul

**Expression / تعبير**:
What an Agent's face shows of its state, as far as the reader may know it: idle, listening (the reader is typing to it), thinking, working, done, waiting on the reader, stuck (its last Run the reader can see failed; a person stopping it is not being stuck) or asleep (no work for 7 days).
_Avoid_: emotion, mood, status icon

**Run / تشغيل**:
One attempt by an Agent to do a piece of work, started on and kept by its Company's Engine: a Card's work is a Run on that Card. A Routine's is a Run too, and so is a message in a Conversation: one Run on that Conversation's session, except in a Company whose switch moves its Conversations onto the Engine's socket (the test Company first, ADR 0046), where the message is a Turn and no Run. While a Conversation's Run works, its row holds the Run's id until its end is seen; a message sent meanwhile is a Run of its own that waits in the Engine's queue for the session. A Run can stop, ask its person a question or wait on them to allow an action, and each is answered through the Run itself. Execution happens outside gtmworks.

**Conversation / محادثة**:
One person's exchange with one Agent, started from New. It stays with that Agent for its whole life and is one session in the Agent's Engine (a Hermes session today), and that session is its only record: its messages, the Agent's replies, their Steps and the files either side sent are read from the Engine each time it is opened, fifty messages at a time. gtmworks keeps one row for it: whose it is, in which Company, with which Agent, the session's id, and the Run it has open. In a Company whose switch is on (the test Company first, ADR 0046) each message is a Turn on the Engine's own chat socket, which gtmworks's web server holds, not the person's page: the Turn goes on, with its Steps followed, when the page is closed, and a page opened again or in another tab reads the Steps so far and the rest live. The Engine names the session when its first Turn makes it, and the row keeps that id. Its title is the session's title and its archived mark the session's own. A conversation is private to the person who started it. Any Member except a Viewer may start or write in one, with an Agent they may talk to. The record gtmworks kept of a Conversation before this (its stored messages, waiting turns and Run notes) is not read any more and is not carried over.
_Avoid_: chat, thread, session

**Team chat / شات الفريق**:
The one chat every Member who may talk to an Agent reads and writes in, above that Agent's Conversations in the sidebar; pressing the Agent still opens the person's own private Conversation. It is that Agent's profile's Bot Chat in the Engine, and gtmworks keeps none of its messages: the Engine holds them, and each time a Member opens the chat they are read from the Agent's session. The Member's name is written over every message they send, and at the head of the text the Agent is given, because the Engine keeps no person's name; gtmworks keeps one row for it, the Engine's delivery id and the Member, and nothing of the words. While a turn runs the screen says the Agent is writing; a team chat turn shows no Steps and cannot be stopped, and a private Conversation keeps both (ADR 0037). Agents message each other from their team chats with the Engine's own tool: the message and the reply show in both Agents' chats, the other Agent with its face and name, and a message to or from a profile that is no Agent of the Company as a plain line naming it; when the reply lands, the asking Agent carries on by itself.
_Avoid_: group chat, bot chat (that is the Engine's own name for it)

**Step / خطوة**:
One tool call an Agent's Run or Turn made, listed under the sender line of the reply it belongs to: the tool's name, the Engine's own preview of the call (left out when it holds a path, a key or the Engine's name), and whether the call ended ("Done") or failed ("Skipped"). While the Run works its Steps arrive live from the Run's own events, and while a Turn on the Engine's socket works, from the socket gtmworks holds; afterwards they are the tool calls the session holds beside that reply. gtmworks writes no step of its own and stores none (ADR 0017, ADR 0030).
_Avoid_: action, task, activity

**Turn / جولة**:
One message a person sends in a chat and everything the Agent does until its reply ends: its Steps, its question or Permission request, and the reply. A person can stop it or steer it while it runs.
_Avoid_: round, exchange, دور (that is a Role)

**Steer / توجيه**:
A message a person sends into a Turn that is still running, to change its direction without stopping it: the Agent reads it after its current Step and carries on.
_Avoid_: redirect, interrupt, nudge

**Queued message / رسالة في الطابور**:
A message a person sends while a Turn runs and that waits its own Turn, kept by the Engine in the order sent. Its person can edit it, remove it or send it now.
_Avoid_: pending message, waiting turn

**Engine / المحرك**:
The agent program that runs a Conversation's replies, today the Hermes that ships inside the install (ADR 0010). gtmworks reaches a Company's Engine through one handle (`lib/engine/handle.mjs`, ADR 0031), by capability: Runs through the engine contract (start a run with an idempotency key, read its state, usage and steps, stop it), and the Agent's profile, skills, memory, apps, providers and the rest each as their own capability; a driver is the code that speaks to one engine behind it. gtmworks writes no model loop of its own. Each Company has its own Engine, kept apart from every other Company's.
_Avoid_: model, provider, backend

**Provider / مزوّد**:
One way a Company's Engine reaches models: a subscription the Company signed in to, such as Claude or ChatGPT, or an API key, with the name an Administrator gives it, such as "Claude · Said". A Company may hold several, of one kind or of different kinds. They belong to the whole Company, never to one Agent: an Agent chooses a model, and the Engine chooses the Provider it reaches that model through, moving to the next one of the same kind, in the Administrators' order, when one runs out. Only an Administrator adds, orders or switches off a Provider. Each Provider lists the models it offers, and while it is switched on every one of them is offered when a model is chosen; a model has no switch of its own.
_Avoid_: account, subscription, key, connection

**Fallback model / الموديل البديل**:
The model an Agent moves to when every Provider of the model it chose has run out. Each Agent holds its own in its Engine profile, and gtmworks keeps none: an Administrator applies one to every Agent of the Company at once, after a confirmation that names each Agent holding another, and an Agent changed alone stays as it is until the next apply. A new Agent starts with the main Agent's. There is none until one is applied, and with none an Agent never moves to another kind of Provider.
_Avoid_: backup model, failover

**Side job / الشغلانة الجانبية**:
A small job the Engine runs beside an Agent's work, on a model of its own: a Conversation's title, a summary when a Conversation is compressed, reading a picture, and the others the Engine's description of settings names. Each Agent holds each side job's model in its Engine profile, and gtmworks keeps none: an Administrator applies one model, or the Engine's own choice, to every Agent of the Company at once, from the Models screen. Left to the Engine, a side job runs on the Agent's own model. A new Agent starts with the main Agent's.
_Avoid_: auxiliary task, background model

**Default model / الموديل الافتراضي**:
The model an Agent runs on, in every Conversation and on its work; a Conversation has none of its own. Each Agent holds its own in its Engine profile, and gtmworks keeps none: an Administrator changes one Agent's on its page, or applies one to every Agent of the Company at once, after a confirmation that names each Agent holding another. It is applied to every Agent, never kept for an Agent to take later: an Agent changed alone stays as it is until the next apply. A new Agent starts with the main Agent's.
_Avoid_: company model, inherited model, follows the company

**Learning mode / طريقة التعلّم**:
Removed (#1483, ADR 0046). Every Agent saves what it learns, its notes and its Skills, by itself, and every save is in the Activity log; no Agent asks first, and no one chooses how an Agent learns. It returns only if the Engine lets a person see and approve what an Agent held back.
_Avoid_: approval mode, learning setting

**Key / مفتاح**:
A value an Administrator gives a command MCP server on the apps sheet so it can start: its name is the environment variable the server reads, and its value is hidden while typed and never shown again. A key may be given **as a file / كملف**, for a server that wants a path: the server's variable then holds the path of a file with the value, kept in the sandbox's memory only while the server runs. The value is kept in the Engine, in each Agent profile's own secrets, and reaches the server by name, never on a command line or the work disk; the card lists the names only. A key belongs to one command server on one Agent's profile, and removing the server removes its keys (ADR 0038).
_Avoid_: token, secret (a token is a remote server's sign-in, ADR 0021)

**Work sandbox / صندوق الشغل**:
A Company's own machine for its Agents' work: commands, files, code, a Screen with a browser, and video rendering. Every Agent of the Company works in the same one, so anything in it can be seen by any Member who talks to any of the Company's Agents. It holds no key of gtmworks's own; a command server that has keys keeps them in its memory under the names the server reads, for as long as it runs (ADR 0038). From inside it nothing of another Company, of the Engine or of the install can be reached; it reaches the internet only.
_Avoid_: container, VM, workspace, environment

**Screen / الشاشة**:
The desktop and browser an Agent works on, inside its Company's Work sandbox. A Company has one, shared by its Agents: one display and one browser profile, so one Screen is awake per Company at a time, whichever Agent is using it (vault decision 0068). A Member can watch it and take it over, for example to sign in to an account. Whatever a person signs in to on the Screen, every Agent of the Company can use, within that account's own permissions.
_Avoid_: bot screen, remote desktop, browser session

**Waiting / في الانتظار**:
The planned run status `waiting`: the run delivered its work or asked a question and is waiting for a person. An open interrupt blocks progress until answered or abandoned; no answer is never yes.

**Cancelled / ملغي**:
The planned run status `cancelled`: a person or gtmworks stopped the run.

**Role / دور**:
The named set of permissions a member holds in one company: Administrator, Manager, Contributor, or Viewer. Administrators and Managers pass a Review or send it back; Contributors and Viewers never do.
_Avoid_: group, user type, access level

**Permission / صلاحية**:
One thing a role allows in a company, such as approving a post, sending a comment reply, or connecting accounts.
_Avoid_: right, privilege, scope

**Administrator / أدمن**:
The role that can do everything in its company; only an Administrator can make another member an Administrator, and only an Administrator changes or removes an Administrator. The first person through first-run is the first company's Administrator; a Company made later gets its first Administrator through a first-Administrator link from the install owner, which works once. A company always has at least one, and may have several. The code and the database call this Role `owner` (`members.role = 'owner'`).
_Avoid_: Owner (old name until 2026-11-26), super admin

**Install owner / صاحب التثبيت**:
The person who runs the install from its server: installs and updates it, makes Companies, and sets how people reach it. An install owner enters a Company only as one of its Members. Their account in the app is the one first-run made with the server's setup code; only they open a Company's Engine dashboard, and only in a Company they are an Administrator of (#915).
_Avoid_: admin, super admin, agency, instance admin

**Updater / المحدّث**:
The small timer the install puts on its server, run as the install owner, that carries out Update now and automatic updates by running `gtmworks update` itself. The app only asks it; it chooses the version (ADR 0020).
_Avoid_: auto-updater service, update daemon

**Invite link / لينك دعوة**:
A link an Administrator makes to bring one new Person into a Company, with the Role they will hold and the Agents they will see. It works once, ends after 7 days, and can be cancelled before it is used. It never gives the Administrator role: an Administrator makes an existing Member an Administrator.
_Avoid_: invitation email, magic link

**Password link / لينك كلمة المرور**:
A link an Administrator or a Manager makes for a Member of their Company who forgot their password. It works once, ends after 24 hours, and ends every other session of the Member when it is used. A Manager never makes one for an Administrator. A password opens every Company the Member is in, so its maker needs that authority in each of them; a Company's last Administrator, and the install owner, get theirs from `gtmworks company password-link` on the server. For an account with an authenticator it asks for its code before it sets the password. A newer password link for the same Member ends the earlier one.
_Avoid_: reset email, recovery link

**Connection / ربط**:
A company's link to an outside account or tool, such as Facebook, Google Ads, Odoo or an MCP tool. It belongs to one company and is made by a member allowed to connect accounts. Keys are encrypted and never shown to agents; model credentials stay outside gtmworks.
_Avoid_: integration, account, credential, token

### What a company sells, and to whom

**Business line / خط عمل**:
A lasting part (plural «خطوط عمل») of one Company's business with its own audience, Offerings, prices and currency, rules, language, look, monthly target and way of being measured, under the same Company and the same accounts. It has no end. An Administrator makes one; what it is, is written as one of the Company's shared Skills. Every Card belongs to at most one, given when the Card is made as the Engine's `tenant` of the Card (its slug, made once from the line's first name and never changed), by which the board, the list and the calendar filter: a Card an Agent makes while working on another Card belongs to the same line, and a Card that belongs to none is work for the whole Company («الشركة كلها»); a person who may change the Card may change its line, which leaves a comment on it. Work with a start and an end inside a line is a Card with Cards under it. RS Academy has two: RS Learning (the platform) and the offline and live courses; an event or a workshop is an Offering inside a line, never a line.
_Avoid_: project, مشروع, brand, sub-company, division, event, نشاط (the Activity log is «سجل النشاط»), قطاع, فرع, مسار, قسم

**Offering / عرض**:
The thing a company's content promotes, named the way its marketing names it: a course, a service, a collection. Each company's team writes its own list, and an offering may be linked to one or more of the company's Odoo products so its sales and dates can be read.
_Avoid_: product, offer, workshop, service, SKU

**Segment / شريحة**:
A group of people a company's content speaks to, with a name, a description and the problem they have. Each company keeps its own list; one offering can target many segments, and one segment can be shown many offerings.
_Avoid_: audience, persona, target

**Key date / تاريخ مهم**:
A date a company's content is built around: the start of a run of an offering, a season, a deadline. It belongs either to one offering or to the whole company. It is written by the team, or read from the company's Odoo events for a linked offering.
_Avoid_: event, cohort, run, season event

### How content is organised

**Card / بطاقة**:
One item of work on the Company's board, which is its Engine's own Kanban board: a Hermes Kanban task with a title, a description, an Assignee or nobody yet, a status (the column it is in), comments everyone who sees it reads, and, once done, the summary its Agent finished with. A person or an Agent makes it. Its comments, files, Runs and log are the Engine's; gtmworks keeps beside it only its Member Assignee, its publishing date and the person who made it. A Card is archived, never deleted. The Arabic plural is «بطاقات».
_Avoid_: كارت, كروت, task, ticket

**Assignee / المسؤول**:
The one Agent or Member whose job a Card is. A Card has at most one: given to an Agent, the Engine's dispatcher starts the Agent on it at once; given to a Member, no Agent picks it up and it waits on them; with nobody, it stays where it is, worked by nobody. Giving it to one takes it from the other.
_Avoid_: next actor, owner, assigned to several

**Plan board / بورد الخطة**:
A board where people organise the content plan and their own work, in lists of Plan cards, built from the Plan board Add-on. It is the people's board: an Agent never works on it, it is only mentioned in a Plan card and answers there with comments. A Company may have many, each with its own members and visibility. It is not the Company's board of Cards, which is the Agents' (vault decision 0121).
_Avoid_: Trello, people board, content board, second board

**Plan card / كارت**:
One item on a Plan board, made, moved and worked by people. An Agent mentioned in its comments reads it and answers with comments; it never moves it, edits it or becomes its member. It is not a Card.
_Avoid_: Card, بطاقة, task, ticket

**List / قايمة**:
A column of a Plan board, named and ordered by the people who use it; a Plan card is in exactly one. Lists are not statuses: what each means is the team's own.
_Avoid_: column, status, stage

**Add-on / إضافة**:
A package that a gtmworks user installs or not, with its own version, adding a whole feature for people to gtmworks, such as the Plan board. An Administrator installs it from gtmworks's official catalogue on the Add-ons page and turns it on for their Company; people reach it inside gtmworks, signed in as they already are (ADR 0045). It is not gtmworks's plugin (ADR 0039), and not a Skill from the Skills hub.
_Avoid_: plugin, Power-Up, extension, app, module

**Guest / ضيف**:
A person outside the Company invited to one or more Plan boards. A Guest sees only those boards and has no Role in the Company: no Agents, no Conversations, nothing else of gtmworks.
_Avoid_: external member, client account, Viewer

**Board role / دور في البورد**:
What a person may do on one Plan board: an Admin (أدمن) changes the board's settings and its people, a Member (عضو) changes its lists and Plan cards, an Observer (مراقب) only reads it. It is not a Role in the Company, which it never raises: a Company Administrator acts as Admin on every board of the Company, and a Company Viewer is at most an Observer. A board Member is not a Company Member; say "board member" where the two could be confused.
_Avoid_: board permission, Power-Up role

**Board visibility / مين يشوف البورد**:
Who reads a Plan board without being on it: nobody (private), every Member of the Company (Company), or anyone with its address, signed in or not, read only (public). Someone who reads a public board without being a Member of the Company is a visitor to it, never a Guest.
_Avoid_: Workspace visibility, sharing setting

**Board invite link / لينك دعوة للبورد**:
A link a board Admin makes for one Plan board, with the Board role it gives (Member or Observer, never Admin). Any Member of the Company who opens it joins the board; it works until the Admin deletes it. It is not an Invite link, which brings a new Person into the Company.
_Avoid_: Invite link (the Company's), share link

**Board setting / إعداد البورد**:
A choice a board Admin makes for one Plan board about what it lets people do and what it shows: who may comment, who may add and remove its members, Company editing, the complete status on card fronts, card covers, card counts and card aging. It is not a Board feature, which turns a part of the board on or off.
_Avoid_: board preference, Power-Up setting

**Company editing / تعديل الشركة**:
A Board setting: every Member of the Company who reads a Plan board that is not private may change it as a board Member does, and join it without asking. A Company Viewer stays an Observer.
_Avoid_: Workspace editing, open board

**Closed board / بورد مقفول**:
A Plan board its Admin closed: everyone who read it still reads it, nobody changes it, and it leaves the list of boards for the closed ones. Its Admin reopens it or, only once it is closed, deletes it for good.
_Avoid_: archived board, deleted board

**Board feature / ميزة البورد**:
A built-in part of a Plan board that its Admin turns on or off for that board, such as Custom Fields, Voting or the Map.
_Avoid_: Power-Up, Add-on, plugin

**Archived / مؤرشف**:
Out of the board, the lists and the counts, with everything in it kept, until a person restores it. Said of a Card (the Engine's own archived status, which stops its open Run first, after one confirmation) or a Conversation; neither is deleted.
_Avoid_: deleted, removed, hidden, closed

**Attachment / مرفق**:
A file on a card. A person's is a Kanban attachment on the company's Engine, which the Agent working the card opens from the company's work sandbox, where the Engine's attachments folder is mounted read-only; a file an Agent made is named by a MEDIA line in its summary or one of its comments and stays in its own work folder. gtmworks keeps no copy of either: every member who can see the card reads and downloads them through gtmworks, and nobody outside the company reaches them.
_Avoid_: upload, evidence file

**Review / مراجعة**:
An Agent's work on a Card handed in for someone to check: the Card waits under Waiting on you with the review symbol. A reviewing Agent the Engine starts, or an Administrator or a Manager, passes it, which makes the Card done with its Agent's summary, or sends it back with a reason, written as a comment, and the Card's Agent goes on with its next Run. The Card names who passed it or sent it back: an Agent, or the person by name. It is the team's record, not a gate an Agent's tools wait on (ADR 0020).
_Avoid_: approval, sign-off, version

**Permission request / طلب موافقة**:
The engine's own stop inside a run before an action: the agent waits until the conversation's person answers "Allow once", "Always allow" or "Don't allow", or the engine stops waiting, which counts as not allowed. It is not a Review of a Card. "Always allow" stays with Administrators and Managers, and only on an agent's own engine profile.

**Routine / مهمة متكررة**:
Recurring work specifying who, what and when; each occurrence creates an ordinary card. The team may pause or reschedule it; three untouched occurrences raise an alert. A Routine's result may be sent to its Agent's Team chat: an Administrator or a Manager turns on "send the result to the team chat" on the Routine, which is the Engine's own delivery setting on its job, off unless turned on; the result then arrives in the chat by itself under the Routine's name and the Agent answers it, one more reply for each run. A run that chose to stay silent leaves nothing there, and a failed one leaves one line saying so. Every Routine's row also opens its last result, read from the Engine when asked for; gtmworks keeps neither the setting nor a result (#1029). Good morning is a Routine of the main Agent with that switch on, listed and managed among its Routines like any other (#1030).

**Skill / مهارة**:
Instructions in SKILL.md, kept only in the Engine (ADR 0017): in an Agent's own profile, or in the Company's shared Skills. An Administrator or a Manager writes one into an Agent's own profile or switches it off or on for that Agent; each change is checked on the server and written in the company's log. A shared Skill's name (`company-knowledge`, `business-lines`, or any Business line's own `line-<slug>`) is never taken by an Agent's own skill written there, or it would hide the shared one from that Agent (#1206).

**Skills hub / مكتبة المهارات**:
The Engine's catalogue of Skills other people wrote: its own official ones and the online sources it searches. An Administrator alone searches it on the Skills screen, reads a Skill and the Engine's install check of it before installing, installs it for one Agent or for the Company (into the Company's shared Skills, so every Agent has it), takes its updates and removes it; each change is in the Activity log. A hub Skill, or the hub's update of one, that takes a shared Skill's name is refused before the Engine installs it, for one Agent and for the Company (#1301). An installed hub Skill is the Engine's: gtmworks keeps no list of them (#1259, docs/engine-probes/skills-hub.md).
_Avoid_: marketplace, store

**Company's shared Skills / مهارات الشركة المشتركة**:
One folder of Skills per Company, kept in the Company's shared space (`cs-<company id>`), which every Agent of that Company reads. The Company knowledge is kept there: what the whole team shares. No Run ever starts on the shared space.
_Avoid_: team skills, global skills

**Install-wide / للتثبيت كله**:
A setting the install holds once for every Company, such as the address people reach it at. Changing it changes it for every Company. A model sign-in is never install-wide: each Company signs in on its own Engine.
_Avoid_: global, system-wide, default

**Inbox / الوارد**:
What waits for one person: the Cards of the board that wait on them (a question, a Review they may decide, a Card given to them), agents' questions and requests, and what they were mentioned in. Includes notifications and My work.

**Pillar / ركيزة محتوى**:
A kind of content a company publishes, with a target share of its posts (RS: promotional, educational, interactive). Each company keeps its own list.
_Avoid_: content type, category

**Diagnosis / تشخيص**:
The monthly read of a Company's business and marketing, from its connected sources and what the team entered, written by an Agent and naming its Weak points; approved inside the company before the monthly plan is made.
_Avoid_: POV, audit, report

**Weak point / نقطة ضعف**:
One problem a Diagnosis names: the number that shows it, the fix proposed, and the number the fix should move. Each becomes a Card for the Agent whose job it is.
_Avoid_: finding, issue, insight, problem

**Monthly plan / خطة شهرية**:
A company's posts for one month, each with a date, pillar, offering, segment and hook, built from the approved diagnosis and shown as the calendar.
_Avoid_: strategy, content plan, campaign

**Post / منشور**:
One piece of content in the monthly plan: a caption and its media (an image, a carousel or a video), approved inside the company, then published on its own at its scheduled time.
_Avoid_: content, creative, publication

**Ad campaign / حملة إعلانية**:
A campaign as Meta or Google Ads define it, with its own budget. The product has no campaign of its own.
_Avoid_: campaign, for any grouping of posts

### How a company sounds

**Voice / صوت الشركة**:
How a company's posts sound: its base tone, its dialect, examples of posts that worked, its fixed calls to action and hashtags, and an optional tone note per platform and per pillar. Each company keeps its own, and every change makes a new version.
_Avoid_: brand book, tone of voice guide, persona

**Content rule / قاعدة محتوى**:
One thing a company's posts must not say or must follow, such as a banned word, a ban on prices, or "never promise a medical result". Each company writes its own; the AI is told every rule before writing, and every rule is checked after.
_Avoid_: guideline, policy, compliance rule, anti-pattern

**Brand check / فحص هوية الشركة**:
The check of a post against its company's voice and content rules, run after the caption is written and on every edit. It marks problems on the post; the member who approves decides.
_Avoid_: quality gate, compliance check, review

### How results are measured

**Result / نتيجة**:
A number about a company's marketing for a period (leads by source, sales per offering, ad spend, clicks), read from one of its connections or typed in by the team. Money results (ad spend, sales amounts) are shown only to members whose role allows it.
_Avoid_: KPI, metric, report, analytics
