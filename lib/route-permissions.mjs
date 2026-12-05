// Every server route and server action, and the least a caller must be to reach it. This is the one table: a route
// file or an action that is not in it needs the strongest permission, Owner (requiredFor), and
// tests/route-permissions.test.mjs fails while any route file, method or exported action is missing from it.
//
// The table is a gate in front of the database, not a replacement for it: functions and row-level security still
// decide the finer rules (which approver holds a step, whose conversation it is). A role is read from the database on
// every request (permitted); no role is kept in a cookie or a token claim.

import { roleAtLeast, roleOrder } from './member-roles.mjs';
import { isUuid } from './uuid.mjs';

// Member roles from the weakest (lib/member-roles.mjs); a route that needs one accepts it and every stronger one.
export { roleOrder };
// Reached without a place in a Company: anyone (public), any signed-in person, the install's setup code (the route
// checks setupCodeMatches), a first-Owner link's secret (the route keeps only its hash and spends it once, #383), an
// Invite link's secret (the same, #950), or a password link's (the same, #954).
export const outsideCompany = ['public', 'signedIn', 'setupCode', 'ownerLink', 'inviteLink', 'passwordLink'];
// More than a Role: an Administrator of the Company who is also the install owner (#915, decision 0081), the account
// first-run made with the server's setup code (public.install_owner, asked through is_install_owner).
export const beyondRole = ['installOwner'];
// Less than a Role (#1371, ADR 0045): a Guest of the Company, a person with no Role there whom a board Admin invited to its
// Plan boards (public.company_guests, asked through is_company_guest), or any active Member. Only the Plan board needs it.
export const besideRole = ['guest'];

// Route files (from the repository root) and the access each exported method needs.
export const routePermissions = {
  // The Company's own Hermes dashboard (#869, lib/engine-dashboard.mjs): its every page, API route and code file is the
  // install owner's alone, in a Company they are an active Administrator of (#915, decision 0081); anyone else, another
  // Administrator included, gets the missing page. Its sockets, on the web server, ask this same entry, and ask it again
  // while they are open (#870).
  'app/c/[slug]/hermes/[[...path]]/route.ts': { GET: 'installOwner', HEAD: 'installOwner', POST: 'installOwner', PUT: 'installOwner', PATCH: 'installOwner', DELETE: 'installOwner', OPTIONS: 'installOwner' },
  // The Plan board Add-on (#1366, ADR 0045, lib/plan-board-gate.mjs): its every page, API route and file is any active
  // Member's of the Company, a Viewer included, and a Guest's of it (#1371); anyone else gets the missing page. Its
  // sockets, on the web server, ask this same entry, and ask it again while they are open. What each Role, and a Guest,
  // may do on a board is the Add-on's to decide, from the Role the gate passes it.
  'app/c/[slug]/plan/addon/[[...path]]/route.ts': { GET: 'guest', HEAD: 'guest', POST: 'guest', PUT: 'guest', PATCH: 'guest', DELETE: 'guest', OPTIONS: 'guest' },
  // The code its lazily loaded pages ask for at the root, for the install owner whose dashboard page asked for it.
  'app/assets/[...path]/route.ts': { GET: 'installOwner', HEAD: 'installOwner' },
  // An Agent's Library (#194): the Owner and Managers read its own Engine profile's work folder; the download beside
  // each file is refused to a Member below Manager too. The same people delete a file or an empty folder of its generated
  // images or videos (#1260), and upload a file (PUT), make a folder (POST) and delete one in its work folder (#1263);
  // check_library_change checks that Role and that they see the Agent again.
  'app/api/agent-files/route.ts': { GET: 'manager', DELETE: 'manager', POST: 'manager', PUT: 'manager' },
  'app/c/[slug]/agent-files/[agent]/route.ts': { GET: 'manager' },
  // A file opened in the Library's preview (#195): the same people, and the same refusal below Manager.
  'app/api/agent-files/preview/route.ts': { GET: 'manager' },
  // Any Member may ask; open_hermes_agent clears the "new" mark only for the Agent's own requester.
  'app/api/agent-opened/route.ts': { POST: 'viewer' },
  // The made-Agent toast is kept once for the Agent's own requester; mark_agent_toast_shown answers false to anyone else.
  'app/api/agent-toast/route.ts': { POST: 'viewer' },
  // A made Agent's birth is kept once for the Agent's own requester (#701); mark_agent_born answers false to anyone else.
  'app/api/agent-born/route.ts': { POST: 'viewer' },
  // An Agent's About on its page (#161): Owner and Manager; check_agent_setting checks that Role and that they see the
  // Agent again, and log_agent_setting writes the Company log's row.
  'app/api/agent-page/route.ts': { POST: 'manager' },
  // The Voice section's Listen (#162): Owner and Manager, as the sound is made on the Agent's profile; speakAgentSample
  // and check_agent_setting check that Role and that they see the Agent again on the server.
  'app/api/agent-speak/route.ts': { POST: 'manager' },
  // An Agent's memory (#350): any Member reads the notes of an Agent they are shown; only the Owner clears them
  // (hold_agent_change checks it again). A note is edited by an Owner or Manager (#191) and forgotten by the Owner
  // alone, each checked again by hold_agent_change.
  'app/api/agent-memory/route.ts': { GET: 'viewer', POST: 'owner', PUT: 'manager', DELETE: 'owner' },
  // An Agent's Advanced settings (#1211): every setting the Engine publishes for its profile, for an Administrator alone.
  // Another Member is offered no such tab (lib/settings-overlay.mjs agentTab) and is refused here.
  'app/api/agent-advanced-settings/route.ts': { GET: 'owner' },
  // An Agent's standing permissions (#166): an Owner or a Manager revokes one; check_permission_revoke and
  // log_permission_revoked check that Role and that they see the Agent again. Everyone who sees it reads the rows on the page.
  'app/api/agent-permissions/route.ts': { GET: 'viewer', POST: 'manager' },
  // An Agent's Screen (#712): any Member reads the state and the picture of an Agent they are shown; "Wake it" is for a
  // Member who is not a Viewer, and check_screen_wake checks that Role and that they see the Agent again.
  'app/api/agent-screen/route.ts': { GET: 'viewer', POST: 'contributor' },
  'app/api/agent-screen/picture/route.ts': { GET: 'viewer' },
  // The board's Cards (spec #831, #834): any Member reads the Company's Engine's Kanban board; a Card of an Agent hidden
  // from them is left out by company_app_agents.
  'app/api/board/route.ts': { GET: 'viewer' },
  // A Card opened over the board (#835): any Member reads it whole from the Engine; one of an Agent hidden from them is missing.
  'app/api/board/card/route.ts': { GET: 'viewer' },
  // Talking to the work on a Card (#838): an Owner, a Manager or a Contributor comments under their name, answers its
  // Agent's question, stops its open Run and lets a stopped Card go on; a Viewer reads the comments and writes none.
  'app/api/board/card/comments/route.ts': { POST: 'contributor' },
  'app/api/board/card/run/route.ts': { POST: 'contributor' },
  // A review a person decides (#839): an Owner or a Manager passes a Card that waits on a review, or sends it back with a
  // reason; a Contributor and a Viewer read who decided it and decide nothing.
  'app/api/board/card/review/route.ts': { POST: 'manager' },
  // A Card's files (#843): an Owner, a Manager or a Contributor adds a file to a Card; any Member who sees the Card
  // downloads its files, a person's and those its Agent named, a Viewer included.
  'app/api/board/card/files/route.ts': { POST: 'contributor' },
  'app/c/[slug]/files/board/[card]/[file]/route.ts': { GET: 'viewer' },
  // New card and a Card's Assignee (#836): an Owner, a Manager or a Contributor reads whom a Card may be given to, makes
  // a Card on the Company's Engine and gives one to an Agent, a Member or nobody; the row's policies check it again.
  'app/api/board/cards/route.ts': { GET: 'contributor', POST: 'contributor', PATCH: 'contributor' },
  // A Card changed after it is made (#837): its title, description, a to-do, its column, the Cards it waits for, its
  // publishing date and its Business line (#1162), by an Owner, a Manager or a Contributor; the row's policies check the
  // date again.
  'app/api/board/card/edit/route.ts': { PATCH: 'contributor' },
  // The board's archive (#842): any Member reads the archived Cards; an Owner, a Manager or a Contributor archives and
  // restores them on the Company's Engine. A Viewer is refused before the Engine is asked.
  'app/api/board/archive/route.ts': { GET: 'viewer', POST: 'contributor', PATCH: 'contributor' },
  // An Agent's Routines (#31): the Owner and Managers make, reschedule, pause, resume, run now and delete one on the
  // Agent's own Engine profile, and change its text, its model and its Skills (#1258); check_routine_change checks that Role again and log_routine_change logs each change.
  // Any Member reads the Routines of an Agent they are shown, for its details (#205).
  'app/api/agent-routines/route.ts': { GET: 'viewer', POST: 'manager' },
  // What a Routine may be given (#1258): the models the Company may use on that Agent and the Agent's Skills, read when
  // the Owner or a Manager opens a Routine to change its text, model or Skills; anyone below Manager is refused, as the
  // change itself is (POST above, and check_routine_change).
  'app/api/agent-routines/choices/route.ts': { GET: 'manager' },
  // The vendor's way back after an app sign-in (#30): the Company is known only from the person's own open sign-in, which
  // row-level security shows to that Company's Owners alone, and finish_app_sign_in checks the Owner again.
  'app/api/apps/callback/[app]/route.ts': { GET: 'signedIn' },
  // A link card's words in a reply (#1489): any signed-in person, once they agreed to load from the link's site; the
  // server reads that public page alone (lib/link-card.mjs), and nothing is kept.
  'app/api/link-card/route.ts': { GET: 'signedIn' },
  // Update now (#443): an install-wide request, so no Company names it; install_update and request_install_update answer
  // an active Owner of any Company and refuse everyone else, in the database.
  'app/api/install-update/route.ts': { GET: 'signedIn', POST: 'signedIn' },
  // The sidebar's poll (#699): each Agent's state, which agent_face_states answers as the reader for the Agents they see.
  'app/api/sidebar/route.ts': { GET: 'viewer' },
  // The reader opened a place or an Agent's chat (#699): see_agent_failure and wake_agent answer only for what they see.
  'app/api/agent-face/route.ts': { POST: 'viewer' },
  'app/api/client-errors/route.ts': { POST: 'public' },
  // What a person waited for in a Conversation, as their browser measured it (#762): ids and milliseconds only,
  // rate-limited as a client error is.
  'app/api/waits/route.ts': { POST: 'public' },
  // Any Member reads the Company's apps and their states (#201); only an Owner connects or disconnects one.
  'app/api/company-apps/route.ts': { GET: 'viewer', POST: 'owner' },
  // The Owner's own MCP server (#458): adding, testing and removing one is the Owner's alone, checked again in
  // lib/company-servers.mjs.
  'app/api/company-servers/route.ts': { POST: 'owner' },
  'app/api/company-name/route.ts': { POST: 'owner' },
  'app/api/company-sign-in/route.ts': { POST: 'owner' },
  'app/api/config/route.ts': { GET: 'public' },
  // Reading needs a place in the Company (the conversation itself stays its person's, by RLS); sending, stopping,
  // answering the Agent's question and deciding a request to act need a Member who may write (each is narrowed again to
  // the Conversation's own person by start_engine_conversation and lib/conversation-steer.ts, which also keeps Always
  // allow with Owners and Managers).
  'app/api/conversations/route.ts': { GET: 'viewer', POST: 'contributor' },
  // A Conversation exported as the Engine exports its session (#1261): any Member downloads their own; the row is read as
  // them, so another's, and a Team chat, is not found.
  'app/c/[slug]/conversations/[id]/export/route.ts': { GET: 'viewer' },
  // A Conversation's open Run on the Engine, its reply as written and its steps (#876): its own person only, read there.
  'app/api/conversation-live/route.ts': { GET: 'viewer' },
  // Read aloud on a reply (#1482): a Member who may write hears their own Conversation's replies; a Viewer has no box and
  // no voice. The row is read as them, so another person's Conversation is not found.
  'app/api/conversation-speak/route.ts': { POST: 'contributor' },
  // An Agent's team chat (#1027): any Member who sees the Agent reads it, and a Member who is not a Viewer writes there;
  // conversation_can_write checks the writer again before the Run is started.
  'app/api/team-chat/route.ts': { GET: 'viewer', POST: 'contributor' },
  // Voice dictation (#160): any Member reads the language the Agent's profile listens in; a Member who may write has
  // their recording transcribed for an Agent they see. A Viewer has no composer, and the route refuses its POST too.
  'app/api/dictation/route.ts': { GET: 'viewer', POST: 'contributor' },
  'app/api/health/route.ts': { GET: 'public' },
  'app/api/hermes-agents/route.ts': { GET: 'viewer', POST: 'owner' },
  // A Company's provider key (#124): any Member reads whether one is set; only an Owner sets or removes one.
  'app/api/provider-keys/route.ts': { GET: 'viewer', POST: 'owner' },
  // The name of each of the Company's Providers (#618): only an Administrator gives one, which name_provider checks again.
  'app/api/provider-names/route.ts': { POST: 'owner' },
  // The order of the Company's Providers and each one's switch (#619): only an Owner, which the database checks again.
  'app/api/provider-order/route.ts': { POST: 'owner' },
  // The Fallback model applied to every Agent (#937): only an Administrator, which is_company_owner checks again.
  'app/api/fallback-model/route.ts': { POST: 'owner' },
  // The Company's image backend (#1131): an Administrator applies it to every Agent's Engine profile; nothing is stored.
  'app/api/image-provider/route.ts': { POST: 'owner' },
  // The keys the Company's tools use (#1132): an Administrator alone reads the Engine's list of them and enters, replaces
  // or removes one, which lib/tool-keys.mjs checks again with is_company_owner; no other Role is offered the screen.
  'app/api/tool-keys/route.ts': { GET: 'owner', POST: 'owner' },
  // The Skills screen's hub (#1259): an Administrator alone searches the Engine's skills hub, reads a Skill before any
  // install, and installs, updates or removes one for an Agent or for the Company; is_company_owner checks it again before
  // the Engine is asked. Another Member is offered no hub (app/c/[slug]/[[...section]]/skills.tsx) and is refused here.
  'app/api/skill-hub/route.ts': { GET: 'owner', POST: 'owner' },
  // The Company's speech-to-text provider (#430): any Member reads which one is set; an Owner sets or removes it.
  'app/api/speech-provider/route.ts': { GET: 'viewer', POST: 'owner' },
  // Settings → Voice (#863): the Owner and the Managers read the Company's speech options; only the Owner sets them.
  'app/api/voice-settings/route.ts': { GET: 'manager', POST: 'owner' },
  // The Engine settings gtmworks lists (#125): any Member reads them; only an Owner writes one, which
  // lib/engine-settings.mjs and log_engine_setting check again. The same write changes a setting of an Agent's Advanced
  // settings (#1212), so a Member who is not an Administrator changes none of them.
  'app/api/agent-settings/route.ts': { GET: 'viewer', POST: 'owner' },
  // Settings' Engine-backed parts (#791, #898), each read on its own by the browser; the route holds each part to the
  // Roles its section opens for.
  'app/api/settings-parts/route.ts': { GET: 'viewer' },
  // Update ready (#442): only an Owner is told a newer gtmworks exists and the command that installs it.
  'app/api/update/route.ts': { GET: 'owner' },
  'app/auth/callback/route.ts': { GET: 'public' },
  // The licenses Settings › About opens (#616): gtmworks's own and the third-party notices, as public as the repository.
  'app/licenses/[name]/route.ts': { GET: 'public' },
  // A file of the reader's own Conversation on the Engine (#880), read from the Engine: the row is read as theirs alone.
  'app/c/[slug]/files/conversation/[id]/[file]/route.ts': { GET: 'viewer' },
  // The list of those files, for the Conversation's Files tab (#1331): the row is read as theirs alone too.
  'app/c/[slug]/files/conversation/[id]/route.ts': { GET: 'viewer' },
  'app/first-run/submit/route.ts': { POST: 'setupCode' },
  // A first-Owner link (#383, ADR 0019) is reached by whoever holds it: the route finds the link by the secret's hash,
  // refuses one already used, and spends it in the same transaction that makes the Company.
  'app/first-owner/submit/route.ts': { POST: 'ownerLink' },
  // An Invite link (#950, ADR 0019) is reached by whoever holds it: the route finds the link by the secret's hash, and
  // claim_invite_link spends it once, in the transaction that makes the Member.
  'app/join/submit/route.ts': { POST: 'inviteLink' },
  // A password link (#954, ADR 0019) the same way: claim_password_link spends it once, ends the Member's sessions, and
  // the route sets the password and signs the Member in.
  'app/password/submit/route.ts': { POST: 'passwordLink' },
};

// Server actions by their exported name; an action with operations may name each one, the rest take `default`.
export const actionPermissions = {
  changeMember: 'manager',
  // First run's one question (#9): only the Company's Owner answers it, once (choose_work_mode checks both again).
  chooseWorkMode: 'owner',
  // A skill in an Agent's Engine profile is followed in every Run on it: Owner and Manager write one, as for the
  // Company knowledge; hold_agent_change checks it again.
  writeSkill: 'manager',
  // The details of an Agent picked in New's picker (#769): any Member who sees the Agent; row-level security decides that.
  pickedAgentDetails: 'viewer',
  // A page of All conversations (#673): any Member reads their own; row-level security keeps the rows to them again.
  conversationListPage: 'viewer',
  // The one search box's Conversations (#1476): the names of the reader's own, read as them, as the list above.
  searchBoxConversations: 'viewer',
  // Archiving and restoring Conversations (#674, #881): any Member tidies their own; the rows are read as them and
  // log_conversations_archived keeps it to them again.
  archiveConversations: 'viewer',
  // Pinning a Conversation and marking it read or unread (#1479): any Member marks their own; pin_conversations and
  // read_conversations keep it to their own rows again.
  markConversations: 'viewer',
  // Renaming a Conversation (#881): any Member names their own; the row is read as them.
  renameConversation: 'viewer',
  // Deleting a Conversation (#1261): any Member deletes their own, as they archive their own; the row is read as them,
  // and conversation_deletable and delete_conversation keep it to them again. Another's is refused.
  deleteConversation: 'viewer',
  saveMemberNote: 'viewer',
  // Which Agents each Member sees (#15): Owner and Manager; set_agent_visible checks it again.
  setAgentVisible: 'manager',
  // The Team dialog's table (#187): Owner and Manager read it; a Contributor or a Viewer gets nothing.
  teamChoices: 'manager',
  // An Invite link (#950) is an Administrator's alone; make_invite_link checks it again. Cancelling one (#951) is too;
  // cancel_invite_link checks it again.
  makeInviteLink: 'owner',
  cancelInviteLink: 'owner',
  // A password link (#954): an Administrator for any Member, a Manager for one who is not an Administrator;
  // make_password_link checks both again.
  makePasswordLink: 'manager',
  // Adding a Person from another Company an Administrator administers (#952): the Administrator's alone; add_company_member
  // checks it again.
  addMemberFromCompany: 'owner',

  // A part of the Company knowledge (#27): Owner and Manager; check_company_knowledge and log_company_knowledge check it again.
  saveCompanyKnowledge: 'manager',
  // A Business line (#1157): an Administrator alone; check_business_line and log_business_line check it again.
  makeBusinessLine: 'owner',
  // A Business line's name and description edited (#1159): an Administrator alone, checked again by the same functions.
  editBusinessLine: 'owner',
  // A Business line removed, and the count of its Cards asked first (#1160): an Administrator alone, checked again by
  // check_business_line_removal and log_business_line_removal.
  countBusinessLineCards: 'owner',
  removeBusinessLine: 'owner',
  // The Add-ons page (#1367, ADR 0045): an Administrator alone reads it and installs, updates or removes an Add-on, or
  // deletes its data; company_addons, install_addon, update_addon, remove_addon and delete_addon_data check it again.
  readAddons: 'owner',
  installAddon: 'owner',
  updateAddon: 'owner',
  removeAddon: 'owner',
  deleteAddonData: 'owner',
  // The window that changes an Agent's look (#698): the Owner only; change_agent_look and reset_agent_look check it again.
  changeAgentLook: 'owner',
  resetAgentLook: 'owner',
  saveLanguage: 'signedIn',
  saveTheme: 'signedIn',
  // A person's own voice preferences (#1481): their own row alone, which set_voice_preferences checks again.
  saveVoicePreferences: 'signedIn',
};

const known = new Set([...roleOrder, ...outsideCompany, ...beyondRole, ...besideRole]);

// What one entry needs; anything missing or misspelled needs Owner.
export function requiredFor(table, key, part) {
  const entry = Object.hasOwn(table, key) ? table[key] : undefined;
  const value = typeof entry === 'string' ? entry : entry && (Object.hasOwn(entry, part) ? entry[part] : entry.default);
  return known.has(value) ? value : 'owner';
}

// Whether the caller of `db` (their own session) has what `required` names in `company`. The role is read now, from
// the database: a role changed between two requests is the role of the second one.
// Whether the caller may: 'allowed', 'refused', or 'failed' when the membership read failed (#777), which a route that
// tells the two apart answers as an error, never as "not found".
export async function permission(db, required, company, person) {
  if (required === 'public' || required === 'setupCode' || required === 'ownerLink' || required === 'inviteLink' || required === 'passwordLink') return 'allowed';
  const caller = person || (await db.auth.getUser()).data?.user?.id;
  if (!caller) return 'refused';
  if (required === 'signedIn') return 'allowed';
  if (!isUuid(company)) return 'refused';
  const { data, error } = await db.from('members').select('role').eq('company_id', company).eq('person_id', caller).is('removed_at', null).maybeSingle();
  if (error) return 'failed';
  if (!data) {
    // No Member: a Guest of the Company reaches what needs a Guest alone (#1371), and nothing else.
    if (required !== 'guest') return 'refused';
    const guest = await db.rpc('is_company_guest', { c: company });
    if (guest.error) return 'failed';
    return guest.data === true ? 'allowed' : 'refused';
  }
  if (required === 'guest') return 'allowed';
  if (required === 'installOwner') {
    if (!roleAtLeast(data.role, 'owner')) return 'refused';
    const flag = await db.rpc('is_install_owner');
    if (flag.error) return 'failed';
    return flag.data === true ? 'allowed' : 'refused';
  }
  return roleAtLeast(data.role, required) ? 'allowed' : 'refused';
}
/**
 * The person's standing in a Company, read now (#1371): their Role when they are an active Member, 'guest' when they are
 * a Guest of it, null when neither; undefined when it could not be read.
 * @param {any} db the person's own client @param {string} company @param {string} person
 * @returns {Promise<string|null|undefined>}
 */
export async function standingIn(db, company, person) {
  const { data, error } = await db.from('members').select('role').eq('company_id', company).eq('person_id', person).is('removed_at', null).maybeSingle();
  if (error) return undefined;
  if (data?.role) return String(data.role);
  const guest = await db.rpc('is_company_guest', { c: company });
  if (guest.error) return undefined;
  return guest.data === true ? 'guest' : null;
}
export const permitted = async (db, required, company, person) => (await permission(db, required, company, person)) === 'allowed';

export const routeAllowed = (db, file, method, company, person) => permitted(db, requiredFor(routePermissions, file, method), company, person);
export const routePermission = (db, file, method, company, person) => permission(db, requiredFor(routePermissions, file, method), company, person);
export const actionAllowed = (db, name, company, operation, person) => permitted(db, requiredFor(actionPermissions, name, operation), company, person);
