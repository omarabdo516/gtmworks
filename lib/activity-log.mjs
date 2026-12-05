import { appByKey } from './app-catalogue.mjs';
import { settingLabelKey } from './engine-setting-labels.mjs';
import { columnLabel } from './board-columns.mjs';
import { lookChoices, lookPartKey, lookValueKey } from './agent-look-words.mjs';
import { dashboardChanges, dashboardPages } from './engine-dashboard-words.mjs';
import { catalogueAddon } from './addons.mjs';

// The Company's one log (#11), as the Activity log page and the Numbers page read it (design-reference: entryHTML,
// logGroupsHTML, renderLogPage). Pure helpers: what a row says, which filter it matches, and its day.
import { knowledgeParts } from './company-knowledge.mjs';
import { subscriptionNames } from './subscription-providers.mjs';

const fieldKeys = { title: 'title', offering: 'offering', segment: 'segment', hook: 'hook', channel: 'channel', format: 'format', go_live: 'publishingDate', goal: 'goal', caption: 'caption', next_actor: 'nextActor' };
// Long or free-form values are named, not quoted, in a log line.
const unquoted = new Set(['caption', 'go_live']);
const short = value => { const text = String(value ?? '').replace(/\s+/g, ' ').trim(); return text.length > 80 ? `${text.slice(0, 79)}…` : text; };
const roleKeys = new Set(['owner', 'manager', 'contributor', 'viewer']);
// "{Role} · Invite sent" after an invitation (#185; design-reference: sendInvite's log line), by the invited Role.
const invitedKeys = { manager: 'logInvitedManager', contributor: 'logInvitedContributor', viewer: 'logInvitedViewer' };
// What an Agent showed its person under its reply (#136), by the card's kind.
const cardActs = { draft: 'logActDraftShown', review: 'logActReviewShown' };
// Good morning's value in its log line (#182): Off, a time read as the page reads it (9:00 AM, 9:00 الصبح), or "another
// time" for a schedule set in a chat that is no daily time.
const morningValue = value => {
 if (value === 'off' || value == null) return { key: 'logOff' };
 const clock = /^(\d{1,2}):(\d{2})$/.exec(String(value));
 if (!clock) return { key: 'logMorningOther' };
 const hour = Number(clock[1]);
 return { key: `logMorningAt${hour < 5 ? 0 : hour < 12 ? 1 : hour < 15 ? 2 : hour < 18 ? 3 : 4}`, values: [String(hour % 12 || 12), clock[2]] };
};
// What a field saved from an Agent's page is called in its log line (#161, #162, #176): the words beside the field's own name.
const settingFields = { about: 'logFieldAbout', instructions: 'logFieldInstructions', voice: 'logFieldVoice', morning: 'logFieldMorning', archive: 'logFieldArchive' };
// Archiving an Agent's idle Conversations (#1470): Off, or the days it archives after.
const archiveValue = value => /^\d{1,12}(\.\d{1,6})?$/.test(String(value ?? '')) ? { key: 'logArchiveAfter', values: [String(value)] } : { key: 'logOff' };
// What a decided permission request went to (design-reference: OUTCOME).
const permissionOutcomes = { once: 'permissionAllowedOnce', always: 'permissionAlwaysAllowed', deny: 'permissionNotAllowed' };
const count = value => Number.isSafeInteger(value) && value >= 0;
// The key names an app row carries (#1021, #1023): environment variable names only, anything else in the row is left out.
const keyNamesOf = d => (Array.isArray(d.keys) ? d.keys.filter(name => typeof name === 'string' && /^[A-Z_][A-Z0-9_]{0,63}$/.test(name)) : []).join(', ');

// The rows a chat writes (#136 to #139), on its Agent or on its Card (#146), read the same.
function chatEntry(row, d, agent, out) {
 // A card an Agent delivered with its reply (#136): the Agent is the row's actor and the card's title is the object. A
 // kind this version has no words for reads as a change to the Agent.
 const card = d.card && typeof d.card === 'object' ? d.card : {};
 if (row.action === 'agent_card_shown' && Object.hasOwn(cardActs, card.kind)) {
  out.act = [cardActs[card.kind]];
  if (typeof card.title === 'string') out.obj = short(card.title);
  // A review says how many reviewed texts are fine and how many need an edit (#137).
  if (card.kind === 'review' && count(card.fine) && count(card.edits)) out.to = { key: 'logReviewCounts', values: [String(card.fine), String(card.edits)] };
  return out;
 }
 // The person's answer to an Agent's question (#138): the person is the row's actor, the question is the object and
 // the answer what it went to.
 const question = d.question && typeof d.question === 'object' ? d.question : {};
 if (row.action === 'agent_question_answered') {
  out.act = ['logActQuestionAnswered', { text: short(agent || '') }];
  if (typeof question.text === 'string') out.obj = short(question.text);
  // Several picks (#648) read as one list of the choices picked.
  if (typeof question.answer === 'string') out.to = { text: short(question.answer) };
  else if (Array.isArray(question.answer) && question.answer.length && question.answer.every(pick => typeof pick === 'string')) out.to = { text: short(question.answer.join(' · ')) };
  return out;
 }
 // The person's decision on what an Agent's Run asked to do (#163; design-reference: decide's log line): the person is the
 // row's actor and what was asked the object, from "Waiting for OK" to the outcome. A choice this version has no words
 // for reads as a change to the Agent.
 const permission = d.permission && typeof d.permission === 'object' ? d.permission : {};
 if (row.action === 'agent_permission_decided' && Object.hasOwn(permissionOutcomes, permission.choice)) {
  out.act = [permission.choice === 'deny' ? 'logActPermissionRefused' : 'logActPermissionAllowed', { text: short(agent || '') }];
  if (typeof permission.text === 'string') out.obj = short(permission.text);
  [out.from, out.to] = [{ key: 'logPermissionWaiting' }, { key: permissionOutcomes[permission.choice] }];
  return out;
 }
 // A standing permission revoked by an Owner or a Manager (#166; design-reference: the click case revoke's log line): the
 // person is the row's actor and the permission, as its row named it, the object, from "Standing" to "Will ask again".
 if (row.action === 'agent_permission_revoked') {
  out.act = ['logActPermissionRevoked', { text: short(agent || '') }];
  if (typeof permission.text === 'string') out.obj = short(permission.text);
  [out.from, out.to] = [{ key: 'logPermissionStanding' }, { key: 'logPermissionAsksAgain' }];
  return out;
 }
 // The person archives or restores their own Conversation (#674; design-reference-card: cvArchive, cvRestore): the person
 // is the row's actor and the Conversation's title the object, to Archived and back. The row is where the
 // Conversation's other events are (log_chat_event): its Card's, or the person's own.
 if (row.action === 'conversation_archived' || row.action === 'conversation_restored') {
  const archived = row.action === 'conversation_archived';
  out.act = [archived ? 'logActConversationArchived' : 'logActConversationRestored'];
  if (typeof d.title === 'string' && d.title) out.obj = short(d.title);
  if (archived) out.to = { key: 'logArchive' }; else out.from = { key: 'logArchive' };
  return out;
 }
 // The person deletes their own Conversation (#1261): the person is the row's actor and the title the page drew the
 // object, never its content; the row stays where its other events were, though the Conversation is gone.
 if (row.action === 'conversation_deleted') {
  out.act = ['logActConversationDeleted'];
  if (typeof d.title === 'string' && d.title) out.obj = short(d.title);
  return out;
 }
 // The person's "Done it" on a step an Agent handed them (#139; design-reference: handDone's log line): the person is the
 // row's actor and the step's title the object, from "Handed to you" to "Done it".
 const hand = d.hand && typeof d.hand === 'object' ? d.hand : {};
 if (row.action === 'agent_hand_done') {
  out.act = ['logActHandDone'];
  if (typeof hand.title === 'string') out.obj = short(hand.title);
  [out.from, out.to] = [{ key: 'logHandOpen' }, { key: 'logHandDone' }];
  return out;
 }
 return null;
}

// The Owner's Engine dashboard (#873, lib/engine-dashboard-activity.mjs): a visit, a change with the dashboard's page (a
// name, so English keeps its capital) and its kind, a change the Engine did not take, said as one tried and not taken,
// or a refused action by which of the four it was (its words name the Engine or an Agent, which keep their capitals too)
// and its page. A page or kind this version has no words for reads plainly; a refusal it has no words for reads as a
// change.
const capital = text => `${text[0].toUpperCase()}${text.slice(1)}`;
const dashboardRefusals = { engineKey: 'logDashboardRefusedKey', hermesUpdate: 'logDashboardRefusedUpdate', backupImport: 'logDashboardRefusedImport', agentProfile: 'logDashboardRefusedAgent' };
// Each line's words, on a known page and on none.
const dashboardActs = {
 engine_dashboard_changed: ['logActDashboardChanged', 'logActDashboardChangedSomewhere', 'logDashboardChange'],
 engine_dashboard_rejected: ['logActDashboardRejected', 'logActDashboardRejectedSomewhere', 'logDashboardTry'],
 engine_dashboard_refused: ['logActDashboardRefusedOn', 'logActDashboardRefused'],
};
function dashboardEntry(action, d) {
 if (action === 'engine_dashboard_opened') return ['logActDashboardOpened'];
 if (!Object.hasOwn(dashboardActs, action)) return null;
 const [onPage, somewhere, kinds] = dashboardActs[action];
 let what;
 if (kinds) what = { key: `${kinds}${capital(dashboardChanges.includes(d.change) ? d.change : 'changed')}` };
 else if (Object.hasOwn(dashboardRefusals, d.refused)) what = { key: dashboardRefusals[d.refused], proper: true };
 else return ['logActOther'];
 return dashboardPages.includes(d.page) ? [onPage, what, { key: `logDashboardPage${capital(d.page)}`, proper: true }] : [somewhere, what];
}

/**
 * What one log row says: its act (a message key with values), the object it names, a change from → to and a note.
 * A value is either authored text ({text}) or a catalogue key ({key}), with the values it names ({key, values}): each
 * a text, or a value of its own (a Role's name in a line that names more).
 * @param {{action:string,subject:string,details?:Record<string,unknown>|null,body?:string|null,person_id?:string|null,agent_id?:string|null}} row
 * @param {{name?:(id:string)=>string|undefined,agentName?:(id:string)=>string|undefined}} [names]
 */
export function describeEntry(row, names = {}) {
 const d = row.details || {};
 const nameOf = id => (typeof id === 'string' && names.name?.(id)) || undefined;
 const text = value => ({ text: short(value) });
 const key = value => ({ key: value });
 const out = { act: ['logActOther'], obj: undefined, from: undefined, to: undefined, note: undefined };
 const agent = (typeof d.agent_name === 'string' && d.agent_name) || (row.agent_id && names.agentName?.(row.agent_id)) || undefined;
 const chat = chatEntry(row, d, agent, out);
 if (chat) return chat;
 if (row.subject === 'card') {
  switch (row.action) {
   case 'note': out.act = ['logActNote']; out.note = row.body || ''; break;
   // An Agent's reply to a note that called it (#22), written under the note.
   case 'note_reply': out.act = ['logActNoteReply']; out.note = row.body || ''; break;
   case 'card_created': out.act = ['logActCardCreated']; break;
   // A team channel's first Agent called puts the channel's Card on the board (#151): gtmworks is the row's actor.
   case 'channel_card_added': out.act = ['logActCardFromChannel']; break;
   // An Agent that answered in that channel is on the row, so the Card's "Worked on it:" names it.
   case 'channel_reply': out.act = ['logActChannelReply']; break;
   // A job Lead handed another Agent (#147; design-reference: runSteps's handoff row): the Agent it went to is named,
   // and the job is what it went to. The row is on the Card the handover made or changed.
   case 'agent_handed_to': {
    const to = (typeof d.to_name === 'string' && d.to_name) || (row.agent_id && names.agentName?.(row.agent_id));
    if (!to) { out.act = ['logActCardOther']; break; }
    out.act = ['logActHandedTo', text(to)];
    if (typeof d.goal === 'string') out.to = text(d.goal);
    break;
   }
   // "Undo" on a move (#168) reads as its own act, naming both of the board's columns, as the board moved it.
   case 'card_moved_back': out.act = ['logActMovedBack']; if (d.old_column) out.from = key(columnLabel(String(d.old_column), true)); if (d.new_column) out.to = key(columnLabel(String(d.new_column), true)); break;
   // A Card archived (#670) leaves its column for the archive; restored, it comes back to that column.
   case 'card_archived': out.act = ['logActArchived']; if (d.column) out.from = key(columnLabel(String(d.column), true)); out.to = key('logArchive'); break;
   case 'card_restored': out.act = ['logActRestored']; out.from = key('logArchive'); if (d.column) out.to = key(columnLabel(String(d.column), true)); break;
   // An idea added in the Ideas column (#188), with the column it landed in.
   case 'idea_added': out.act = ['logActIdeaAdded']; out.to = key('boardColIdeas'); break;
   case 'checklist_changed': out.act = ['logActChecklist']; if (d.title) out.to = text(`${d.done ? '✓ ' : ''}${d.title}`); break;
   case 'label_changed': out.act = ['logActLabels']; break;
   case 'assignee_changed': out.act = ['logActAssignees']; if (nameOf(d.person_id)) out.to = text(nameOf(d.person_id)); break;
   case 'creative_added': out.act = ['logActDesign']; if (d.name) out.to = text(d.name); break;
   case 'version_added': out.act = ['logActVersion']; break;
   case 'approval_approved': out.act = ['logActApproved']; if (d.step) out.to = text(d.step); break;
   case 'approval_rejected': out.act = ['logActRejected']; if (d.step) out.to = text(d.step); if (d.reason) out.note = String(d.reason); break;
   case 'approval_skipped': out.act = ['logActSkipped']; if (d.step) out.to = text(d.step); break;
   case 'card_changed': {
    const field = String(d.field);
    if (field === 'stage_id') { out.act = ['logActMoved']; if (d.old_name) out.from = text(d.old_name); if (d.new_name) out.to = text(d.new_name); }
    else if (field === 'next_actor') { out.act = ['logActHandedOver']; if (nameOf(d.old)) out.from = text(nameOf(d.old)); out.to = nameOf(d.new) ? text(nameOf(d.new)) : undefined; }
    else if (field === 'project_id') { out.act = ['logActChanged', { key: 'logCardPlace' }]; if (d.old_name) out.from = text(d.old_name); out.to = d.new_name ? text(d.new_name) : key('logNone'); }
    else if (fieldKeys[field]) {
     out.act = ['logActChanged', { key: fieldKeys[field] }];
     if (!unquoted.has(field)) { if (d.old != null && d.old !== '') out.from = text(d.old); if (d.new != null && d.new !== '') out.to = text(d.new); }
    } else out.act = ['logActCardOther'];
    break;
   }
   default: out.act = ['logActCardOther'];
  }
  return out;
 }
 if (row.subject === 'member') {
  const person = (typeof d.person_name === 'string' && d.person_name) || nameOf(row.person_id);
  if (person) out.obj = person;
  const role = value => typeof value === 'string' && roleKeys.has(value) ? key(value) : undefined;
  switch (row.action) {
   case 'member_added': out.act = [d.agent_role ? 'logActAgentJoined' : 'logActMemberAdded']; out.to = role(d.new_role); break;
   case 'member_removed': out.act = ['logActMemberRemoved']; break;
   case 'member_invited':
    out.act = ['logActMemberInvited'];
    if (typeof d.email === 'string') out.obj = d.email;
    if (typeof d.role === 'string' && Object.hasOwn(invitedKeys, d.role)) out.to = key(invitedKeys[d.role]);
    break;
   // An Invite link (#950) made, used by the Person who joined with it, or cancelled by its Administrator (#951): each
   // names the link by its label and its Role. Made and used, it names the Agents it gives besides the main one (#1432):
   // the line keeps their ids, and each is named only for a reader who sees it, so an Agent hidden from the reader, or
   // gone since, is left out.
   case 'invite_link_made':
   case 'invite_link_used':
   case 'invite_link_cancelled': {
    out.act = [row.action === 'invite_link_made' ? 'logActInviteLinkMade' : row.action === 'invite_link_used' ? 'logActInviteLinkUsed' : 'logActInviteLinkCancelled'];
    if (typeof d.label === 'string' && d.label) out.obj = d.label;
    out.to = role(d.role);
    const given = (row.action !== 'invite_link_cancelled' && Array.isArray(d.agents) ? d.agents : []).map(id => typeof id === 'string' && names.agentName?.(id)).filter(Boolean);
    if (out.to && given.length) out.to = { key: 'logInviteRoleAgents', values: [out.to, given.map(short).join(', ')] };
    break;
   }
   // A Guest link (#1371): made by a board Admin for an email of nobody in the Company, used by the Guest who joined with it,
   // and a Guest removed by an Administrator. A Guest has no Role, so none is named.
   case 'guest_link_made':
   case 'guest_link_used':
    out.act = [row.action === 'guest_link_made' ? 'logActGuestLinkMade' : 'logActGuestLinkUsed'];
    if (typeof d.label === 'string' && d.label) out.obj = d.label;
    break;
   case 'guest_removed': out.act = ['logActGuestRemoved']; break;
   // A password link (#954): its maker names the Member it is for, as does a newer link that cancelled it; the Member
   // who used it is the row's actor.
   case 'password_link_made': out.act = ['logActPasswordLinkMade']; break;
   case 'password_link_cancelled': out.act = ['logActPasswordLinkCancelled']; break;
   case 'password_link_used': out.act = ['logActPasswordLinkUsed']; delete out.obj; break;
   // An Agent an Administrator or a Manager showed to the Member, or hid from them (#1354): the Agent is what changed.
   case 'agent_shown':
   case 'agent_hidden':
    out.act = [row.action === 'agent_shown' ? 'logActAgentShownTo' : 'logActAgentHiddenFrom', text(person || '')];
    out.obj = agent;
    break;
   case 'agent_granted': out.act = ['logActAgentGranted']; break;
   case 'agent_revoked': out.act = ['logActAgentRevoked']; break;
   case 'member_changed':
    if (d.old_role && d.new_role && d.old_role !== d.new_role) { out.act = ['logActMemberRole']; out.from = role(d.old_role); out.to = role(d.new_role); }
    else out.act = ['logActMemberChanged'];
    break;
   default: out.act = ['logActMemberChanged'];
  }
  return out;
 }
 if (row.subject === 'company') {
  // A rename (design-reference: co-name-save) shows the old name and the new one. A change of the Agent level, made by a
  // version before ADR 0018 removed levels, stays in the log and still reads by the level's name.
  if (row.action === 'agent_level_changed') {
   out.act = ['logActAgentLevel'];
   const level = value => [1, 2, 3].includes(Number(value)) ? key(`agentLevel${Number(value)}`) : undefined;
   out.from = level(d.old_level); out.to = level(d.new_level);
   return out;
  }
  // An app (#30; design-reference: appConnect's log line) connected or disconnected for one Agent, or given to one by the
  // main Agent for an Administrator (#1135), named as it was
  // called then, or for the whole Company before apps were per Agent; or a model subscription (#123).
  const connected = { app_connected: true, app_disconnected: false, subscription_connected: true, subscription_disconnected: false }[row.action];
  if (typeof connected === 'boolean') {
   out.act = typeof d.agent_name === 'string' && d.agent_name ? [connected ? (d.given === true ? 'logActAppGivenFor' : 'logActAppConnectedFor') : 'logActAppDisconnectedFor', text(d.agent_name)]
    : [connected ? 'logActAppConnected' : 'logActAppDisconnected'];
   if (typeof d.app === 'string') out.obj = appByKey(d.app)?.name || short(d.app);
   if (typeof d.provider === 'string') out.obj = Object.hasOwn(subscriptionNames, d.provider) ? subscriptionNames[d.provider] : short(d.provider);
   [out.from, out.to] = connected ? [key('logAppOff'), key('logAppOn')] : [key('logAppOn'), key('logAppOff')];
   // An App the main Agent gave an Agent for an Administrator (#1135): a browser sign-in waits for that Agent's own.
   if (connected && d.given === true && d.waiting === true) out.to = key('logAppWaitsSignIn');
   // A keyed command server's connect names its keys, and its turn-off for one Agent the keys it removed, never a value
   // (#1021, #1023, ADR 0038).
   const names = keyNamesOf(d);
   if (names) out.to = { key: connected ? 'logAppOnWithKeys' : 'logAppOffKeysRemoved', values: [names] };
   return out;
  }
  // A command server's key given a new value for one Agent (#1023), by its name only.
  if (row.action === 'app_keys_replaced') {
   out.act = typeof d.agent_name === 'string' && d.agent_name ? ['logActAppKeysReplacedFor', text(d.agent_name)] : ['logActAppKeysReplaced'];
   if (typeof d.app === 'string') out.obj = appByKey(d.app)?.name || short(d.app);
   const names = keyNamesOf(d);
   if (names) out.to = { key: 'logAppKeysReplaced', values: [names] };
   return out;
  }
  // A key the Company's tools use (#1132), entered, replaced or removed, named by its name and never by its value.
  const toolKey = { tool_key_entered: 'logActToolKeyEntered', tool_key_replaced: 'logActToolKeyReplaced', tool_key_removed: 'logActToolKeyRemoved' }[row.action];
  if (toolKey) {
   out.act = [toolKey];
   const names = keyNamesOf(d);
   if (names) out.obj = names;
   return out;
  }
  // A Company's API key for a model provider (#124), named by the provider and never by the key.
  if (row.action === 'provider_key_set' || row.action === 'provider_key_removed') {
   out.act = [row.action === 'provider_key_set' ? 'logActProviderKeySet' : 'logActProviderKeyRemoved'];
   if (typeof d.provider === 'string') out.obj = short(d.provider);
   return out;
  }
  // The Engine went on with a request on the next account of the same kind, in the Owner's order (#621): gtmworks is the
  // row's actor, the kind is the object, and the two accounts read under the names they had then. Never a credential.
  if (row.action === 'provider_switched') {
   out.act = ['logActProviderSwitched'];
   if (typeof d.provider === 'string') out.obj = Object.hasOwn(subscriptionNames, d.provider) ? subscriptionNames[d.provider] : short(d.provider);
   if (typeof d.from_name === 'string') out.from = text(d.from_name);
   if (typeof d.to_name === 'string') out.to = text(d.to_name);
   return out;
  }
  // The Engine moved a request to the Company's Fallback model once every account of the model it was to run on ran
  // out (#644): gtmworks is the row's actor, from that model to the one that answered, by the Engine's model ids.
  if (row.action === 'fallback_model_used') {
   out.act = ['logActFallbackModelUsed'];
   if (typeof d.from_model === 'string') out.from = text(d.from_model);
   if (typeof d.to_model === 'string') out.to = text(d.to_model);
   return out;
  }
  // A Skill from the skills hub (#1259) installed, updated or removed by an Administrator, named by the Skill, for the one
  // Agent it was installed for or for every Agent (the Company's shared space).
  const hubSkill = { skill_hub_installed: 'logActSkillHubInstalled', skill_hub_updated: 'logActSkillHubUpdated', skill_hub_removed: 'logActSkillHubRemoved' }[row.action];
  if (hubSkill) {
   out.act = d.for === 'company' ? [`${hubSkill}Every`] : typeof d.agent_name === 'string' && d.agent_name ? [`${hubSkill}For`, text(d.agent_name)] : [`${hubSkill}Every`];
   if (typeof d.skill === 'string') out.obj = short(d.skill);
   return out;
  }
  // A Business line an Administrator made (#1157) is named as it was made, with the slug its Cards carry.
  if (row.action === 'business_line_made') {
   out.act = ['logActBusinessLineMade'];
   if (typeof d.name === 'string') out.obj = short(d.name);
   if (typeof d.slug === 'string') out.to = text(d.slug);
   return out;
  }
  // A Business line edited (#1159) is named as it is now, and a rename shows its old name and its new one.
  if (row.action === 'business_line_edited') {
   out.act = ['logActBusinessLineEdited'];
   if (typeof d.name === 'string') out.obj = short(d.name);
   if (typeof d.old_name === 'string' && typeof d.name === 'string' && d.old_name !== d.name) { out.from = text(d.old_name); out.to = text(d.name); }
   return out;
  }
  // A Business line removed (#1160) is named as it was, with the slug its archived Cards keep.
  if (row.action === 'business_line_removed') {
   out.act = ['logActBusinessLineRemoved'];
   if (typeof d.name === 'string') out.obj = short(d.name);
   if (typeof d.slug === 'string') out.to = text(d.slug);
   return out;
  }
  // An edit of the Company knowledge (#27) names the part by its title, and says when it was cleared.
  if (row.action === 'company_knowledge_changed') {
   const title = knowledgeParts.find(([part]) => part === d.part)?.[1];
   out.act = [d.cleared === true ? 'logActCompanyKnowledgeCleared' : 'logActCompanyKnowledge', ...(title ? [key(title)] : [])];
   return out;
  }
  // A team channel archived or restored (#675; design-reference-card: cvArchive, cvRestore): the channel is the object,
  // from where it was to Archived and back. Only that channel's Members read the row.
  if (row.action === 'channel_archived' || row.action === 'channel_restored') {
   const archived = row.action === 'channel_archived';
   out.act = [archived ? 'logActChannelArchived' : 'logActChannelRestored'];
   if (typeof d.channel === 'string' && d.channel) out.obj = `#${short(d.channel)}`;
   if (archived) out.to = key('logArchive'); else out.from = key('logArchive');
   return out;
  }
  // An Add-on installed, removed or its data deleted for the Company by an Administrator (#1367), named as the
  // catalogue names it; one the catalogue no longer holds reads as another change.
  const addonActs = { addon_installed: 'logActAddonInstalled', addon_removed: 'logActAddonRemoved', addon_data_deleted: 'logActAddonDataDeleted' };
  if (Object.hasOwn(addonActs, row.action) && catalogueAddon(d.addon)) {
   out.act = [addonActs[row.action], key(catalogueAddon(d.addon).name)];
   return out;
  }
  const dashboard = dashboardEntry(row.action, d);
  if (dashboard) { out.act = dashboard; return out; }
  out.act = [row.action === 'company_renamed' ? 'logActCompanyRenamed' : 'logActOther'];
  if (typeof d.old_name === 'string') out.from = text(d.old_name);
  if (typeof d.new_name === 'string') out.to = text(d.new_name);
  return out;
 }
 if (row.subject === 'agent') {
  // A job an Agent handed another inside a channel (#150): the Agent it went to is named, and the job is what it went to.
  if (row.action === 'agent_handed_to') {
   const to = (typeof d.to_name === 'string' && d.to_name) || (row.agent_id && names.agentName?.(row.agent_id));
   if (!to) { out.act = ['logActAgentChanged']; return out; }
   out.act = ['logActHandedTo', text(to)];
   if (typeof d.goal === 'string') out.to = text(d.goal);
   return out;
  }
  // A part of an Agent's look changed by the Owner, or set back to automatic (#698): the Agent and the part in the act,
  // from the value it had to the value it has, each in its own words; a value this version has no words for reads as
  // the row kept it.
  if (row.action === 'agent_look_changed' && typeof d.part === 'string' && Object.hasOwn(lookChoices, d.part)) {
   const words = value => typeof value !== 'string' ? undefined : lookChoices[d.part].includes(value) ? key(lookValueKey(d.part, value)) : text(value);
   out.act = [d.automatic === true ? 'logActLookReset' : 'logActLookChanged', text(agent || ''), key(lookPartKey(d.part))];
   out.from = words(d.from); out.to = words(d.to);
   return out;
  }
  // A lasting rule told to an Agent (#18), removed, and brought back (#28): the rule is the object and the Agent is
  // named in the act; a rule in force again says so.
  const ruleActs = { agent_rule_saved: 'logActRuleSaved', agent_rule_removed: 'logActRuleRemoved', agent_rule_restored: 'logActRuleRestored' };
  if (Object.hasOwn(ruleActs, row.action)) {
   out.act = [ruleActs[row.action], text(agent || '')];
   if (typeof d.rule === 'string') out.obj = short(d.rule);
   if (row.action !== 'agent_rule_removed') out.to = key('logRuleInEffect');
   return out;
  }
  // A person woke an Agent's Screen (#712): the person is the row's actor and the Agent is named in the act.
  if (row.action === 'agent_screen_woken') {
   out.act = ['logActScreenWoken', text(agent || '')];
   return out;
  }
  // A person took control of an Agent's Screen, or gave it back (#713).
  if (row.action === 'agent_screen_taken' || row.action === 'agent_screen_given_back') {
   out.act = [row.action === 'agent_screen_taken' ? 'logActScreenTaken' : 'logActScreenGivenBack', text(agent || '')];
   return out;
  }
  // A file or an empty folder deleted from an Agent's generated images or videos (#1260), and a file uploaded, a folder
  // made or a file or an empty folder deleted in its work folder (#1263): the Agent is named in the act and the path
  // inside that folder is the object; nothing of the file's content is on the row.
  const libraryAct = {
   agent_library_deleted: { images: 'logActLibraryDeletedImages', videos: 'logActLibraryDeletedVideos', work: 'logActLibraryDeletedWork' },
   agent_library_uploaded: { work: 'logActLibraryUploaded' },
   agent_library_folder_made: { work: 'logActLibraryFolderMade' },
  }[row.action]?.[d.root];
  if (libraryAct && typeof d.path === 'string') {
   out.act = [libraryAct, text(agent || '')];
   out.obj = short(d.path);
   return out;
  }
  // The Agent's memory cleared by the Owner (#350): the Agent is named in the act, and no note of it ever is.
  // A change the Engine's answer never confirmed is logged by the worker's pass (#370): it reads as asked for, not as
  // done, and says it is not confirmed.
  const unconfirmed = d.unconfirmed === true ? key('logUnconfirmed') : undefined;
  const asked = act => unconfirmed ? `${act}Asked` : act;
  if (row.action === 'memory_reset') {
   out.act = [asked('logActMemoryReset'), text(agent || '')];
   if (unconfirmed) out.to = unconfirmed;
   return out;
  }
  // One note edited, or forgotten by the Owner (#191): the Agent is named, and no note of it ever is.
  const noteAct = { memory_edit: 'logActMemoryEdit', memory_forget: 'logActMemoryForget' }[row.action];
  if (noteAct) {
   out.act = [asked(noteAct), text(agent || '')];
   if (unconfirmed) out.to = unconfirmed;
   return out;
  }
  // A Routine of an Agent made, rescheduled, paused, turned back on, run now or deleted in Settings (#31): the Agent is
  // named in the act and the Routine is the object.
  const routineAct = { routine_created: 'logActRoutineCreated', routine_changed: 'logActRoutineChanged', routine_paused: 'logActRoutinePaused', routine_resumed: 'logActRoutineResumed', routine_run: 'logActRoutineRun', routine_deleted: 'logActRoutineDeleted', routine_team_chat_on: 'logActRoutineTeamChatOn', routine_team_chat_off: 'logActRoutineTeamChatOff' }[row.action];
  if (routineAct) {
   out.act = [routineAct, text(agent || '')];
   if (typeof d.routine === 'string') out.obj = short(d.routine);
   return out;
  }
  // A Routine's text and name, its own model or its own Skills changed (#1258): the Routine is the object, and what it
  // changed to follows: the parts of its text, the model or the Skills, or the Agent's own when it was put back.
  const routineEdit = { routine_text_changed: 'logActRoutineTextChanged', routine_model_changed: 'logActRoutineModelChanged', routine_skills_changed: 'logActRoutineSkillsChanged' }[row.action];
  if (routineEdit) {
   out.act = [routineEdit, text(agent || '')];
   if (typeof d.routine === 'string') out.obj = short(d.routine);
   const parts = { name: 'logRoutineChangedName', text: 'logRoutineChangedText', 'name text': 'logRoutineChangedNameText' };
   if (row.action === 'routine_text_changed') { if (typeof d.new === 'string' && Object.hasOwn(parts, d.new)) out.to = key(parts[d.new]); }
   else out.to = typeof d.new === 'string' && d.new ? text(d.new) : key(row.action === 'routine_model_changed' ? 'logRoutineAgentModel' : 'logRoutineAgentSkills');
   return out;
  }
  // A skill written into an Agent's profile in the Engine, or switched for it (review of #340): the skill is the object.
  const skillAct = { skill_written: 'logActSkillWritten', skill_enabled: 'logActSkillEnabled', skill_disabled: 'logActSkillDisabled' }[row.action];
  if (skillAct) {
   out.act = [asked(skillAct), text(agent || '')];
   if (typeof d.skill === 'string') out.obj = short(d.skill);
   if (unconfirmed) out.to = unconfirmed;
   return out;
  }
  // A field saved from the Agent's page (#161, #176): the Agent is named in the act and the field is what changed. The
  // row keeps no text, so it reads "Edited"; a field whose words this version does not know reads as a change to the Agent.
  const settingField = typeof d.field === 'string' && Object.hasOwn(settingFields, d.field) ? settingFields[d.field] : null;
  if (row.action === 'agent_setting_changed' && settingField) {
   out.act = ['logActSettingChanged', key(settingField), text(agent || '')];
   if (d.field === 'about' || d.field === 'instructions') out.to = key('logEdited');
   // Good morning (#182): the time before and after, or Off.
   if (d.field === 'morning') { out.from = morningValue(d.old); out.to = morningValue(d.new); }
   if (d.field === 'archive') { out.from = archiveValue(d.old); out.to = archiveValue(d.new); }
   return out;
  }
  // A setting on the Agent's Engine profile changed (#125): named by its label, with the value before and after. A setting
  // gtmworks has no label for was changed on the Agent's Advanced settings (#1212) and is named as Hermes names it, so it
  // can be looked up by the name Hermes's documentation uses.
  // The main Agent changing an Agent's learning mode for an Administrator (#1134) is one act of two approvals: the mode
  // reads in the words the Learning screen uses, mixed included.
  if (row.action === 'agent_setting_changed' && d.setting === 'learning_mode') {
   const mode = value => value === 'ask' ? key('settingsLearnAsks') : value === 'auto' ? key('settingsLearnOnItsOwn')
    : value === 'mixed' ? key('settingsLearnMixedName') : value == null ? key('logNone') : text(value);
   out.act = ['logActSettingChanged', key(settingLabelKey('learning_mode')), text(agent || '')];
   [out.from, out.to] = [mode(d.old), mode(d.new)];
   return out;
  }
  if (row.action === 'agent_setting_changed' && typeof d.setting === 'string') {
   const label = settingLabelKey(d.setting);
   out.act = ['logActSettingChanged', label === 'settingUnknown' ? text(d.setting) : key(label), text(agent || '')];
   out.from = d.old === true ? key('logOn') : d.old === false ? key('logOff') : d.old == null ? key('logNone') : text(d.old);
   out.to = d.new === true ? key('logOn') : d.new === false ? key('logOff') : d.new == null ? key('logNone') : text(d.new);
   return out;
  }
  // A Contributor's rule suggested for the team (#25), and an Owner's or a Manager's decision on it, naming who taught it.
  const suggestion = { agent_rule_suggested: ['logActRuleSuggested', 'logRuleWaiting'], agent_rule_approved: ['logActRuleApproved', 'logRuleTeamWide'], agent_rule_rejected: ['logActRuleRejected', 'logRuleOwnWork'] }[row.action];
  if (suggestion) {
   out.act = [suggestion[0], text(agent || ''), text(typeof d.taught_by === 'string' ? d.taught_by : '')];
   if (typeof d.rule === 'string') out.obj = short(d.rule);
   out.to = key(suggestion[1]);
   return out;
  }
  // A change proposed to an Agent's settings (#19; design-reference: the log's "proposed a change to its settings"): the
  // Agent that proposed it, then the Owner's answer, each naming the setting and the value after it (never instructions).
  const changeAct = { agent_change_proposed: 'logActChangeProposed', agent_change_approved: 'logActChangeApproved', agent_change_declined: 'logActChangeDeclined' }[row.action];
  if (changeAct) {
   const what = d.setting === 'instructions' ? 'logFieldInstructions' : d.setting === 'delegation' ? 'logChangeSubagents' : settingLabelKey(d.setting);
   out.act = [changeAct, key(what), text(agent || '')];
   const value = d.new === true ? key('logOn') : d.new === false ? key('logOff') : typeof d.new === 'string' || typeof d.new === 'number' ? text(d.new) : undefined;
   if (row.action === 'agent_change_proposed') { out.from = value; out.to = key('logChangeWaiting'); }
   else if (row.action === 'agent_change_approved') { out.from = key('logChangeProposal'); out.to = value ?? key('logChangeApplied'); }
   else { out.from = key('logChangeProposal'); out.to = typeof d.reason === 'string' ? text(d.reason) : key('logChangeNothing'); }
   return out;
  }
  const asker = typeof d.asked_by === 'string' ? d.asked_by : '';
  if (row.action === 'agent_request_sent') {
   out.act = ['logActAgentRequestSent', text(agent || '')]; out.to = key('logAgentRequestWaiting');
   if (typeof d.asked_for === 'string') out.obj = short(d.asked_for);
   return out;
  }
  if (row.action === 'agent_request_made' || row.action === 'agent_request_declined') {
   const made = row.action === 'agent_request_made';
   out.act = [made ? 'logActAgentRequestMade' : 'logActAgentRequestDeclined', text(asker)];
   out.obj = made ? agent : typeof d.asked_for === 'string' ? short(d.asked_for) : undefined;
   out.from = key('logAgentRequest');
   out.to = made ? { key: 'logAgentShowsFor', values: [asker] } : typeof d.reason === 'string' ? text(d.reason) : undefined;
   return out;
  }
  // A Member's request for an Agent hidden from them (#167), answered: opened for them, which they now see, or kept hidden.
  if (row.action === 'agent_opened_for' || row.action === 'agent_kept_hidden') {
   const opened = row.action === 'agent_opened_for';
   out.act = [opened ? 'logActAgentOpenedFor' : 'logActAgentKeptHidden', text(asker)];
   out.obj = agent;
   out.from = key('logAgentAccessRequest');
   out.to = opened ? { key: 'logAgentShowsFor', values: [asker] } : key('logAgentStaysHidden');
   return out;
  }
  if (agent) out.obj = agent;
  out.act = [({ agent_added: 'logActAgentAdded', agent_made_main: 'logActAgentMain', agent_removed: 'logActAgentRemoved', agent_provided: 'logActAgentProvided', agent_own_profile: 'logActAgentOwnProfile', agent_own_space: 'logActAgentOwnSpace', agent_requested: 'logActAgentRequested', agent_made_by_main: 'logActAgentMadeByMain', agent_found: 'logActAgentFound' })[row.action] || 'logActAgentChanged'];
  // An Agent the main Agent made (#885) says its job too, as one asked for before.
  if (['agent_requested', 'agent_made_by_main', 'agent_found'].includes(row.action) && typeof d.job === 'string') out.to = text(d.job);
 }
 return out;
}


// The "who" filter: everyone, one person (p:<id>), one Agent (a:<id>, the Agent that acted or the Agent the row is
// about) or gtmworks itself (s). Anything else is everyone.
export function parseWho(value) {
 if (typeof value !== 'string') return { kind: 'all' };
 if (value === 's') return { kind: 'system' };
 const match = /^([pa]):([0-9a-f-]{36})$/i.exec(value);
 return match ? { kind: match[1] === 'p' ? 'person' : 'agent', id: match[2].toLowerCase() } : { kind: 'all' };
}
// A page of the Activity log: enough for a seeded Company's whole log, as the approved screen shows it, and small
// enough that the page appears within the navigation budget (#56); older rows are a click away.
export const logPageSize = 50;

// What the Activity log says when no row is shown, read from the Company's whole log (every row, before any filter):
// a log with rows says nothing matches the filters and offers everything back; an empty log says it is empty.
export function logEmptyNote({ companyRows }) {
  return companyRows > 0 ? 'noMatch' : 'empty';
}

// Older rows are reached by a cursor in the log's own order (created_at, then id, both newest first): the time and id
// of the last row shown. Rows written meanwhile never shift a page, and rows of the same moment are split by id.
/** @param {{created_at:string,id:number}} row */
export const logCursor = row => `${row.created_at}~${row.id}`;
export function parseBefore(value) {
 if (typeof value !== 'string') return null;
 // A '+' in an address reads back as a space.
 const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2}))~([1-9]\d{0,17})$/.exec(value.replace(' ', '+'));
 return match && !Number.isNaN(Date.parse(match[1])) ? { at: match[1], id: match[2] } : null;
}
/** @param {{actor_kind:string,actor_id:string|null,agent_id?:string|null,card_id?:number|null}} row */
export function matchesFilters(row, who, card) {
 if (card != null && row.card_id !== card) return false;
 if (who.kind === 'system') return row.actor_kind === 'system';
 if (who.kind === 'person') return row.actor_kind === 'person' && row.actor_id === who.id;
 if (who.kind === 'agent') return (row.actor_kind === 'agent' && row.actor_id === who.id) || row.agent_id === who.id;
 return true;
}

// Building a date formatter costs far more than using one, and the log formats a day and a time for each of up to 300
// rows while its page opens: each formatter is built once per locale, options and zone, then reused.
const formatters = new Map();
/** @param {string} locale @param {Intl.DateTimeFormatOptions} options */
export function dateFormatter(locale, options) {
 // With no zone given the runtime's own zone applies, read now, so a device that changes zone gets a new formatter.
 const zone = options.timeZone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone;
 const key = `${locale}|${zone}|${JSON.stringify({ ...options, timeZone: undefined })}`;
 let formatter = formatters.get(key);
 if (!formatter) formatters.set(key, formatter = new Intl.DateTimeFormat(locale, { ...options, timeZone: zone }));
 return formatter;
}

// A row's day in the reader's time zone (undefined: the runtime's own), as YYYY-MM-DD.
export function dayOf(iso, timeZone) {
 const parts = dateFormatter('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone }).formatToParts(new Date(iso));
 const get = type => parts.find(part => part.type === type)?.value;
 return `${get('year')}-${get('month')}-${get('day')}`;
}
// Days back from today (0 today, 1 yesterday) between two YYYY-MM-DD days.
export function daysBack(day, today) {
 return Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / 86400000);
}
/** Rows grouped by day, newest day first and newest row first inside a day. */
export function groupByDay(rows, timeZone) {
 const groups = new Map();
 for (const row of [...rows].sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id)) {
  const day = dayOf(row.created_at, timeZone);
  if (!groups.has(day)) groups.set(day, []);
  groups.get(day).push(row);
 }
 return [...groups].map(([day, items]) => ({ day, items }));
}
