import { AsyncLocalStorage } from 'node:async_hooks';
import { engineOf } from '../company-engine.mjs';
import { companyProfile } from '../agent-toolsets.mjs';
import { hermesEngine } from './contract.mjs';
import { openTurns, sendTurn, stopTurn } from './turns.mjs';
import { deleteSession, exportSession, findSessionMessage, readSessionAll, readSessionList, readSessionMessages, readSessionUsage, readUsage, sessionHeld, titleSession } from './sessions.mjs';
import { readRun, readRunEvents, startSessionRun } from './runs.mjs';
import { testHermes } from './version.mjs';
import * as agents from './agents.mjs';
import * as souls from './souls.mjs';
import * as skills from './skills.mjs';
import * as skillHub from './skill-hub.mjs';
import * as memory from './memory.mjs';
import * as routines from './routines.mjs';
import * as apps from './apps.mjs';
import * as providers from './providers.mjs';
import * as models from './models.mjs';
import * as config from './config.mjs';
import * as images from './images.mjs';
import * as toolKeys from './tool-keys.mjs';
import * as speech from './speech.mjs';
import * as files from './files.mjs';
import * as board from './board.mjs';
import * as plugin from './plugin.mjs';
import * as botChat from './bot-chat.mjs';
import { readRunReply } from './routines.mjs';
import { engineDashboardRequest, engineDashboardSocket } from './transport.mjs';
import { holdsSecret, secretCut, secretFrames } from './secret-scan.mjs';
import { isUuid } from '../uuid.mjs';
// The Engine's own cap for a Card's file (#843), for a check before anything is sent.
export { cardFileLimit } from './board.mjs';
// A turn's tool calls as a reply's steps (#875), read beside the messages of the same page; the driver's own reading.
export { stepsBetween } from './sessions.mjs';
// A question's words and choices without the Engine's own hint and mark (#1328), as the live card reads them.
export { askedChoices, askedText } from './runs.mjs';
// The management listener's address of a connection, built where its port is known; the install checks name it (#1080).
export { managementAddress } from './transport.mjs';
// A Conversation's Turns as the socket holder follows them (#1473): read by the Conversation's own id, with no Engine call.
export { followTurns, heldSession, openTurn, thoughtTime, turnEnded, turnRows } from './turns.mjs';

// The Engine handle (ADR 0031, #782): the one way code reaches a Company's Engine. There are two ways in:
// - `companyEngine(company)`: the Company's Engine, or null when it has none this install can reach. `on(profile)` is
//   one profile of it (`default` is the Engine's root profile, which holds the Company's model sign-ins);
// - `agentEngine(db, {company, agent})`: one Agent's profile as the reader whose session `db` is may see it. An Agent
//   hidden from that reader is `missing`, in this one place, for every kind of Engine read.
// A profile's handle carries the Engine's capabilities grouped as the Engine has them: `runs` (the methods of the engine
// contract, ADR 0009) and `sessions` here, and each further capability as it moves behind the handle. The Engine's own
// Kanban board (`board`) is the Engine's, not one profile's, so it hangs on the Company's Engine itself. Every request any of
// them makes goes through the one transport (lib/engine/transport.mjs), which keeps the deadline, the limit on calls at
// once, the health and the cause; no caller passes a raw address, key and profile.
//
// The record of the Company's Engine is the database's (lib/company-engine.mjs), read once per request or worker pass.
//
// The seam (ADR 0031): behind a handle is the Hermes driver, and a test reaches it through the Hermes wire fake
// (tests/fake-hermes.mjs). A test of a place where Runs happen may give the smaller fake of the contract's methods in its
// stead, for the work it runs (`withEngineContract`), and a test that must make one call of a capability answer
// otherwise than the wire fake can (a race, a refusal at one step) may put that one method in its place
// (`withEngineCapabilities`). Both hold only for the work they run; nothing else in the product changes which driver
// answers, and no function takes a driver or a lookup as a parameter.

/** @typedef {{address:string,key:string,managementAddress?:string}} EngineRecord */
/** @typedef {EngineRecord&{profile:string}} ProfileConnection */
/** @typedef {(connection:ProfileConnection)=>import('../engine.mjs').Engine} ContractFor */

/** @typedef {{contract?:ContractFor,capabilities?:(connection:ProfileConnection,handle:any)=>Record<string,Record<string,Function>>}} Adapter */
/** @type {AsyncLocalStorage<Adapter>} */
const adapters=new AsyncLocalStorage();
/** Runs `work` with the given fake of the contract's methods answering every Run a handle starts, reads or stops in it
 * (tests of a place). @template T @param {ContractFor} contractFor @param {()=>T} work @returns {T} */
export function withEngineContract(contractFor,work) { return adapters.run({...adapters.getStore(),contract:contractFor},work); }
/** Runs `work` with some methods of a profile's capabilities answered by `capabilities(connection, handle)` in place of
 * the driver's (tests). @template T @param {NonNullable<Adapter['capabilities']>} capabilities @param {()=>T} work @returns {T} */
export function withEngineCapabilities(capabilities,work) { return adapters.run({...adapters.getStore(),capabilities},work); }

/** One profile of an Engine, with its capabilities. `listed` keeps the model list each profile's Engine read gave while
 * this Company's handle lives (one request or pass), so several parts of a page read it once.
 * @param {ProfileConnection} connection @param {Map<string,Promise<any>>} listed */
function profileHandle(connection,listed=new Map()) {
 const adapter=adapters.getStore();
 const runs=(adapter?.contract??hermesEngine)(connection);
 const c=connection;
 const handle={
  profile:connection.profile,
  // Whether the profile's Run API answers this install's key, on the pinned release, with what it offers.
  test:()=>testHermes(c),
  // The methods of the engine contract (ADR 0009): a Run's start, read, Steps, question, Permission request and stop.
  runs,
  // The Agent's team chat, which is its Engine Bot Chat (#1027, ADR 0037): the profile marked a Bot with its name, the one
  // chat found or made, one person's turn started in it, the chat read, and the delivery id its Run answered.
  botChat:{
   /** @param {{name:string,speciality?:string}} bot */ open:bot=>botChat.openBotChat(c,bot),
   /** the chat a profile already has, made only if it is missing */ find:()=>botChat.findBotChat(c),
   /** @param {{session:string,input:string,idempotencyKey:string}} turn */ send:turn=>botChat.sendBotChat(c,turn),
   /** @param {string} session @param {{offset?:number,limit?:number}} [page] */ read:(session,page)=>botChat.readBotChat(c,session,page),
   // The one Run that carries an Agent on once another profile's reply to its message landed in its chat (#1031).
   /** @param {{session:string,notice:string}} wake */ wake:wake=>botChat.wakeBotChat(c,wake),
  },
  sessions:{
   /** @param {string} session */ read:session=>runs.session(session),
   /** @param {string} session @param {{offset?:number,limit?:number}} [page] */ messages:(session,page)=>readSessionMessages(c,session,page),
   /** @param {string} session */ tokenUse:session=>readSessionUsage(c,session),
   // One message as a page shows it, found from the newest back (#880): what a Conversation's file is found from each
   // time it is opened, never a copy.
   /** @param {string} session @param {(message:any)=>boolean} matches */ find:(session,matches)=>findSessionMessage(c,session,matches),
   // Every message of the session, for the files a Conversation's Files tab lists (#1331).
   /** @param {string} session */ all:session=>readSessionAll(c,session),
   /** @param {string} session @param {boolean} archived */ mark:(session,archived)=>runs.markSession(session,archived),
   /** @param {string} session @param {string} title */ title:(session,title)=>titleSession(c,session,title),
   // A Conversation deleted and exported (#1261) on the Engine's own routes: the session removed with all it holds, and
   // the session as the Engine itself exports it (docs/engine-probes/session-delete.md).
   /** @param {string} session */ delete:session=>deleteSession(c,session),
   /** @param {string} session */ export:session=>exportSession(c,session),
   /** @param {{offset?:number,limit?:number}} [page] */ list:page=>readSessionList(c,page),
   /** @param {string} session */ held:session=>sessionHeld(c,session),
   /** @param {number} days */ usage:days=>readUsage(c,days),
   /** @param {string} session */ reply:session=>readRunReply(c,session),
   // A person's message as one Run on their Conversation's session (#876), and that Run's events as they happen: its
   // reply as it is written and its steps as they start and end. Nothing of either is kept in gtmworks.
   /** @param {{session:string,input:unknown,instructions?:string,history?:import('../engine.mjs').HistoryEntry[],idempotencyKey:string,retry?:boolean}} message */ send:message=>startSessionRun({...c,...message}),
   /** @param {string} run @param {{signal?:AbortSignal}} [options] */ follow:(run,{signal}={})=>readRunEvents({...c,run,signal}),
   // Whether a Run waits its turn behind another on its session (#877), as the Engine reads it now.
   /** @param {string} run */ queued:run=>readRun({...c,run}).then(read=>read.queued===true),
  },
  // A private Conversation's Turns on the Engine's own chat socket (#1473, ADR 0046), which this process holds
  // (lib/engine/turns.mjs): its session opened for a Turn (resumed, or made where the Engine holds none), a message sent
  // as its next Turn, and its running Turn stopped. Its events are read by the Conversation's id (`followTurns`).
  turns:{
   /** @param {{conversation:string,session:string|null}} open */ open:open=>openTurns(c,open),
   /** @param {{conversation:string,text:string}} sent */ send:sent=>sendTurn(sent),
   /** @param {{conversation:string,turn?:string}} stop */ stop:stop=>stopTurn(stop),
  },
  // The profile itself: an Agent's profile made, read, and removed, its About.
  agents:{
   /** @param {string} name */ read:name=>agents.readAgent(c,name),
   /** @param {{name:string,description:string}} change */ writeAbout:change=>agents.writeAgentAbout(c,change),
   /** @param {Parameters<typeof agents.provideProfile>[1]} profile */ provide:profile=>agents.provideProfile(c,profile),
  },
  souls:{
   /** @param {{profile:string}} change */ removeSection:change=>souls.removeSoulSection(c,change),
   /** @param {{profile:string,from:string,to:string}} change */ replaceText:change=>souls.replaceSoulText(c,change),
   /** @param {string} name */ readInstructions:name=>souls.readAgentInstructions(c,name),
   /** @param {{profile:string,instructions:string}} change */ writeInstructions:change=>souls.writeAgentInstructions(c,change),
  },
  skills:{
   read:()=>skills.readSkills(c),
   learned:()=>skills.readLearningGraph(c),
   /** @param {{name:string}} skill */ readOwn:skill=>skills.readOwnSkill(c,skill),
   /** @param {{name:string,content:string}} skill */ write:skill=>skills.writeSkill(c,skill),
   /** @param {{name:string,enabled:boolean}} skill */ enable:skill=>skills.setSkillEnabled(c,skill),
   // The Company's shared space with its locked Skills, each empty and locked (#1057, #1155): made once, with the Company's
   // own profile, and given a Skill it lacks once by the first start after an update.
   /** @param {{name:string,skills:{name:string,content:string}[]}} space */ provideCompanySpace:space=>skills.provideCompanySpace(c,space),
   /** @param {{space:string,name:string}} skill */ readShared:skill=>skills.readSharedSkill(c,skill),
   /** @param {Parameters<typeof skills.writeSharedSkill>[1]} skill */ writeShared:skill=>skills.writeSharedSkill(c,skill),
   // A removed Business line's own Skill deleted from the shared space through gtmworks's plugin: the Engine's own Skill
   // routes delete none (#1160).
   /** @param {Parameters<typeof plugin.removeLineSkill>[1]} skill */ removeLineSkill:skill=>plugin.removeLineSkill(c,skill),
   /** @param {{profile:string,skill:string}} sharing */ release:sharing=>skills.releaseSharedSkill(c,sharing),
   // A profile the previous release had not shared, pointed at the shared folder with its lock, once (#1074).
   /** @param {{profile:string,folder:string,skills:string[]}} sharing */ shareFolder:sharing=>skills.shareCompanyFolder(c,sharing),
   // A locked shared Skill a profile made before it joined the space, locked on the profile once (#1155).
   /** @param {{profile:string,skill:string}} sharing */ hold:sharing=>skills.holdSharedSkill(c,sharing),
   // The Engine's own lock on the Skill the Company's shared space holds (#1027), so a Turn started there cannot rewrite it.
   /** @param {{space:string,skill:string}} sharing */ lockSpace:sharing=>skills.lockSharedSkill(c,sharing),
  },
  // The Engine's skills hub on this profile (#1259): searched and one Skill read with its scan before any install, and a
  // hub Skill installed, updated or removed by the Engine itself, read back from the profile's own hub record.
  hub:{
   /** @param {{query:string}} search */ search:search=>skillHub.searchHub(c,search),
   /** @param {{identifier:string}} skill */ read:skill=>skillHub.readHubSkill(c,skill),
   /** @param {{check?:boolean}} [options] */ installed:options=>skillHub.readHubInstalled(c,options),
   /** @param {{identifier:string}} skill */ install:skill=>skillHub.installHubSkill(c,skill),
   /** @param {{name:string,force?:boolean}} skill */ update:skill=>skillHub.updateHubSkill(c,skill),
   /** @param {{name:string}} skill */ remove:skill=>skillHub.removeHubSkill(c,skill),
  },
  memory:{
   read:()=>memory.readMemoryNotes(c),
   reset:()=>memory.resetMemory(c),
   /** @param {{note:string,text:string}} change */ edit:change=>memory.editMemoryNote(c,change),
   /** @param {{note:string}} change */ forget:change=>memory.forgetMemoryNote(c,change),
  },
  routines:{
   read:()=>routines.readRoutines(c),
   /** @param {Parameters<typeof routines.createRoutine>[1]} routine */ create:routine=>routines.createRoutine(c,routine),
   /** @param {Parameters<typeof routines.changeRoutine>[1]} change */ change:change=>routines.changeRoutine(c,change),
   /** @param {{id:string}} routine */ pause:routine=>routines.pauseRoutine(c,routine),
   /** @param {{id:string}} routine */ resume:routine=>routines.resumeRoutine(c,routine),
   /** @param {{id:string}} routine */ trigger:routine=>routines.triggerRoutine(c,routine),
   /** @param {{id:string}} routine */ remove:routine=>routines.deleteRoutine(c,routine),
   /** @param {{id:string,toTeamChat:boolean}} change */ deliver:change=>routines.deliverRoutine(c,change),
   /** @param {Parameters<typeof routines.editRoutine>[1]} change */ edit:change=>routines.editRoutine(c,change),
   /** @param {{id:string}} routine */ lastResult:routine=>routines.readLastResult(c,routine),
   /** @param {{id:string,limit?:number}} routine */ replies:routine=>routines.readRoutineReplies(c,routine),
   running:()=>routines.readRunningRoutines(c),
  },
  apps:{
   /** @param {{test?:boolean}} [options] */ read:options=>apps.readApps(c,options),
   /** @param {string} key */ test:key=>apps.testApp(c,key),
   /** @param {string} key @param {any} [options] */ testServer:(key,options)=>apps.testServer(c,key,options),
   /** @param {string} key @param {string} redirectUri @param {any} [options] */ prepare:(key,redirectUri,options)=>apps.prepareApp(c,key,redirectUri,options),
   /** @param {Parameters<typeof apps.prepareServer>[1]} server */ prepareServer:server=>apps.prepareServer(c,server),
   /** @param {Parameters<typeof apps.prepareCommandServer>[1]} server */ prepareCommandServer:server=>apps.prepareCommandServer(c,server),
   /** @param {string} key @param {{name:string,value:string}[]} keys */ replaceCommandKeys:(key,keys)=>apps.replaceCommandKeys(c,key,keys),
   /** @param {string} key @param {string} redirectUri @param {any} [options] */ startSignIn:(key,redirectUri,options)=>apps.startAppSignIn(c,key,redirectUri,options),
   /** @param {string} flow */ pollSignIn:flow=>apps.pollAppSignIn(c,flow),
   /** @param {string} flow */ cancelSignIn:flow=>apps.cancelAppSignIn(c,flow),
   /** @param {Parameters<typeof apps.finishAppSignIn>[1]} signIn */ finishSignIn:signIn=>apps.finishAppSignIn(c,signIn),
   /** @param {string} key */ disconnect:key=>apps.disconnectApp(c,key),
   /** @param {string} key */ turnOff:key=>apps.turnOffApp(c,key),
  },
  providers:{
   signIns:()=>providers.readSignIns(c),
   /** @param {string} provider */ startSignIn:provider=>providers.startSignIn(c,provider),
   /** @param {string} provider @param {string} session */ pollSignIn:(provider,session)=>providers.pollSignIn(c,provider,session),
   /** @param {string} session */ cancelSignIn:session=>providers.cancelSignIn(c,session),
   /** @param {string} provider */ disconnectSignIn:provider=>providers.disconnectSignIn(c,provider),
   accounts:()=>providers.readSubscriptionAccounts(c),
   /** @param {string} provider @param {string} account */ removeAccount:(provider,account)=>providers.removeSubscriptionAccount(c,provider,account),
   /** @param {string} provider @param {{account:string,off:boolean}[]} entries */ writeAccountOrder:(provider,entries)=>providers.writeAccountOrder(c,provider,entries),
   switches:()=>providers.readAccountSwitches(c),
   /** @param {{space:string,profiles:string[]}} target */ keys:target=>providers.readProviderKeys(c,target),
   /** @param {{space:string,profiles:string[]}} target */ heldKeys:target=>providers.readHeldKeys(c,target),
   /** @param {Parameters<typeof providers.setProviderKey>[1]} key */ setKey:key=>providers.setProviderKey(c,key),
   /** @param {Parameters<typeof providers.removeProviderKey>[1]} key */ removeKey:key=>providers.removeProviderKey(c,key),
  },
  models:{
   read:()=>{ if(!listed.has(c.profile)) listed.set(c.profile,runs.models()); return /** @type {Promise<import('../engine.mjs').AgentModels>} */(listed.get(c.profile)); },
   /** @param {string[]} profiles */ ofProfiles:profiles=>models.readProfileModels(c,profiles),
   /** @param {{profile:string,provider:string,model:string}} change */ write:change=>models.writeProfileModel(c,change),
   fallbackChain:()=>models.readFallbackChain(c),
   /** @param {Parameters<typeof models.writeFallbackChain>[1]} change */ writeFallbackChain:change=>models.writeFallbackChain(c,change),
  },
  // The keys the Company's tools use (#1132): the Engine's own list of them, written to the space and every Agent's
  // profile as a Provider's key is.
  toolKeys:{
   /** @param {{space:string,profiles:string[]}} target */ read:target=>toolKeys.readToolKeys(c,target),
   /** @param {Parameters<typeof toolKeys.setToolKey>[1]} key */ set:key=>toolKeys.setToolKey(c,key),
   /** @param {Parameters<typeof toolKeys.removeToolKey>[1]} key */ remove:key=>toolKeys.removeToolKey(c,key),
  },
  // What the profile makes images with (#1131): the Engine's own image backend picker and the rows it can use now.
  images:{
   read:()=>images.readImageBackend(c),
   /** @param {string} row */ write:row=>images.writeImageBackend(c,row),
  },
  config:{
   read:()=>config.readConfig(c),
   readSaved:()=>config.readSavedConfig(c),
   defaults:()=>config.readConfigDefaults(c),
   schema:()=>config.readConfigSchema(c),
   /** @param {Record<string,unknown>} change */ write:change=>config.writeConfig(c,change),
   standingPermissions:()=>config.readStandingPermissions(c),
   /** @param {Parameters<typeof config.revokeStandingPermission>[1]} change */ revokeStandingPermission:change=>config.revokeStandingPermission(c,change),
  },
  speech:{
   voices:()=>speech.readVoices(c),
   /** @param {{text:string}} say */ speak:say=>speech.speakText(c,say),
   /** @param {{profiles:string[],envs:string[]}} asked */ read:asked=>speech.readSpeech(c,asked),
   /** @param {Parameters<typeof speech.writeSpeech>[1]} change */ write:change=>speech.writeSpeech(c,change),
   // What the profile hears (#160), through the engine contract.
   dictation:()=>runs.dictation(),
   /** @param {{dataUrl:string,mimeType:string}} audio */ transcribe:audio=>runs.transcribe(audio),
  },
  files:{
   sandbox:()=>files.readWorkSandbox(c),
   /** @param {unknown} [folder] @param {unknown} [root] */ list:(folder,root)=>files.listAgentFiles(c,folder,root),
   /** @param {{folder?:unknown,name?:unknown,root?:unknown}} file */ download:file=>files.downloadAgentFile(c,file),
   /** @param {{folder?:unknown,name?:unknown,root?:unknown}} file */ read:file=>files.readAgentFile(c,file),
   // A person's image in a Conversation (#880, #1316), by the path the Engine's line for it names.
   /** @param {string} path */ personImage:path=>files.readPersonImage(c,path),
   /** @param {{folder?:unknown,name?:unknown,root?:unknown}} file */ remove:file=>files.deleteAgentFile(c,file),
   /** @param {{folder?:unknown,name?:unknown,body:Uint8Array}} file */ upload:file=>files.uploadAgentFile(c,file),
   /** @param {{folder?:unknown,name?:unknown}} folder */ makeFolder:folder=>files.makeAgentFolder(c,folder),
  },
  // gtmworks's plugin (#884): mounted with the install and enabled for every profile by the managed configuration (#1056),
  // read to know the Engine loaded this release's, its old per-profile copy taken out once, and told which sessions are an
  // Owner's.
  plugin:{
   offered:()=>plugin.readOfferedPlugin(c),
   removeCopy:()=>plugin.removeProfilePlugin(c),
   removeLine:()=>plugin.removeProfilePluginLine(c),
   /** @param {{session:string,person:string,seconds?:number,tools?:string[],access?:{provider:string,models:string[]|null}[],unread?:boolean}} mark */ markOwner:mark=>plugin.markOwnerSession(c,mark),
   /** @param {{person:string}} who */ forgetOwner:who=>plugin.forgetOwnerSessions(c,who),
   ownerSessions:()=>plugin.readOwnerSessions(c),
   /** @param {{server:string,answer:Record<string,string>}} relay */ relaySignIn:relay=>plugin.relayAppSignIn(c,relay),
   // The Agents' profiles the Engine holds with a name to show, as the tool makes them (#885).
   madeAgents:()=>plugin.readMadeAgents(c),
   // What the team tools carried out, newest first, a session's own when one is named (#1134).
   agentActs:options=>plugin.readAgentActs(c,options),
  },
  screen:{
   read:()=>runs.screen(),
   wake:()=>runs.wakeScreen(),
   picture:()=>runs.screenPicture(),
   viewer:()=>runs.screenViewer(),
  },
 };
 const over=adapter?.capabilities?.(connection,handle);
 if(over) for(const [name,methods] of Object.entries(over)) Object.assign(/** @type {any} */(handle)[name],methods);
 return handle;
}
/** @typedef {ReturnType<typeof profileHandle>} ProfileEngine */

/** The Engine of a record. @param {EngineRecord} record @param {string|null} [company] */
function engineHandle(record,company=null) {
 const listed=new Map();
 return {
  company,
  // Where the Engine answers, for a log line or the upkeep's pacing; never a way to call it.
  address:record.address,
  // Every profile the Engine holds, by name: the read that finds a profile the Engine lost (#1058).
  agents:{
   list:()=>agents.listProfiles(record),
   // Deletes one Agent's profile with all it holds (#1099): removed, missing (the Engine has none), refused or unreachable.
   /** @param {string} name */ remove:name=>agents.removeAgent(record,name),
  },
  // The Engine's own Kanban board (spec #831): the Engine's default board, which is the Company's one board. It belongs
  // to the Engine, not to one profile.
  board:{
   read:()=>board.readBoard(record),
   /** One Card whole, comments, events and Runs (#835). @param {string} id */ task:id=>board.readTask(record,id),
   // The board's live changes (#840): the ids of the Cards that changed, as the Engine's event stream names them.
   /** @param {Parameters<typeof board.followBoard>[1]} listener */ follow:listener=>board.followBoard(record,listener),
   /** @param {Parameters<typeof board.makeCard>[1]} card */ make:card=>board.makeCard(record,card),
   /** @param {Parameters<typeof board.assignCard>[1]} change */ assign:change=>board.assignCard(record,change),
   // A Card's title, body or status changed, and the Cards it waits for (#837).
   /** @param {Parameters<typeof board.editCard>[1]} change */ edit:change=>board.editCard(record,change),
   /** @param {Parameters<typeof board.linkCards>[1]} link */ link:link=>board.linkCards(record,link),
   /** @param {Parameters<typeof board.unlinkCards>[1]} link */ unlink:link=>board.unlinkCards(record,link),
   dispatch:()=>board.dispatchNow(record),
   // A comment under a person's name, the Engine's stop for a Card's open Run, and a move that holds it or lets it go on (#838).
   /** @param {Parameters<typeof board.commentTask>[1]} comment */ comment:comment=>board.commentTask(record,comment),
   // A Card's Business line set and one counted comment left, through gtmworks's plugin, on the Engine's root profile: the
   // Engine's own routes cannot change a tenant (#1156).
   /** @param {Parameters<typeof plugin.changeCardLine>[1]} change */ changeLine:change=>plugin.changeCardLine({...record,profile:'default'},change),
   /** @param {Parameters<typeof board.reclaimTask>[1]} stop */ stop:stop=>board.reclaimTask(record,stop),
   // A person's Stop that holds the Card where no tick starts it, even when the Engine claims it again meanwhile (#1178).
   /** @param {Parameters<typeof board.holdTask>[1]} hold */ hold:hold=>board.holdTask(record,hold),
   /** @param {Parameters<typeof board.moveTask>[1]} move */ move:move=>board.moveTask(record,move),
   /** A review a person passed (#839). @param {Parameters<typeof board.completeTask>[1]} done */ complete:done=>board.completeTask(record,done),
   // A Card's files (#843): a person's added, and one read back by its id.
   /** @param {Parameters<typeof board.attachCardFile>[1]} file */ attach:file=>board.attachCardFile(record,file),
   /** @param {number} id */ file:id=>board.readCardFile(record,id),
   taskIds:()=>board.readTaskIds(record),
   // Archiving and restoring a Card (#842): the archived Cards, the Engine's archive, and the move back where it was.
   archived:()=>board.readArchived(record),
   /** @param {string} id */ archive:id=>board.archiveCard(record,{id}),
   /** @param {string} id @param {{resume?:boolean}} [how] */ restore:(id,how={})=>board.restoreCard(record,{id,...how}),
  },
  /** One profile of this Engine; null for a Company profile that is not this Company's own (ADR 0014).
   * @param {string|null|undefined} profile @returns {ProfileEngine|null} */
  on(profile) {
   if(!profile) return null;
   if(company&&/^co-[0-9a-f]{32}$/.test(profile)&&profile!==companyProfile(company)) return null;
   return profileHandle({...record,profile},listed);
  },
  // The Engine's own dashboard (#869), passed through for gtmworks's gate (lib/engine-dashboard.mjs), which asks who
  // may open it first: one request, or one socket joined to the browser's.
  dashboard:{
   /** @param {Parameters<typeof engineDashboardRequest>[1]} asked */ request:asked=>engineDashboardRequest(record,asked),
   /** @param {Parameters<typeof engineDashboardSocket>[1]} asked @param {import('node:stream').Duplex} browser @param {Buffer} early */
   socket:(asked,browser,early)=>engineDashboardSocket(record,asked,browser,early),
   // Whether an answer on its way to the browser holds the Engine's own key (#871), which the gate never lets pass; and
   // a stream that ends an answer read as it comes before the key would pass. The key itself stays here.
   /** @param {Buffer} bytes */ holdsKey:bytes=>holdsSecret(bytes,record.key),
   keyCut:()=>secretCut(record.key),
   // And a socket's guard (#892): its head read whole, its frames read as they come, ending it before the key would pass.
   keyGuard:()=>({holds:(/** @type {Buffer} */ bytes)=>holdsSecret(bytes,record.key),frames:secretFrames(record.key)}),
  },
 };
}
/** @typedef {ReturnType<typeof engineHandle>} CompanyEngine */

/**
 * The Company's Engine, or null when it has none this install can reach. Given a `reader` (a person's own session), it is
 * the Company's Engine as that person may see it: null unless they are a Member, and with the Company's own profile
 * (`profile`, null while it has none) and every Engine profile of the Company, its own first (`profiles`), as the
 * database answers for them (company_engine_target).
 * @param {string|null|undefined} company @param {{reader?:any}} [options]
 * @returns {Promise<(CompanyEngine&{profile:string|null,profiles:string[]})|null>}
 */
export async function companyEngine(company,{reader}={}) {
 if(!reader) {
  const record=await engineOf(company);
  return record?{...engineHandle(record,company??null),profile:null,profiles:[]}:null;
 }
 const [{data,error},record]=await Promise.all([reader.rpc('company_engine_target',{c:company}),engineOf(company)]);
 const target=Array.isArray(data)?data[0]:data;
 if(error||!record||!target) return null;
 const profiles=Array.isArray(target.profiles)?target.profiles.filter((/** @type {unknown} */ name)=>typeof name==='string'):[];
 return {...engineHandle(record,company??null),profile:typeof target.profile==='string'&&target.profile?target.profile:null,profiles};
}

/**
 * The Agents the reader sees in a Company, each with the profile it runs on, as the database answers for the reader's
 * own session (company_app_agents): an Agent hidden from them is not among them. Null when the database does not answer.
 * This is the one place the question is asked.
 * @param {any} db the reader's session @param {string} company
 * @returns {Promise<{agent:string,name:string,profile:string,main?:boolean,own?:boolean,connection?:string,[field:string]:unknown}[]|null>}
 */
export async function seenAgents(db,company) {
 if(!isUuid(company)) return null;
 const {data,error}=await db.rpc('company_app_agents',{c:company});
 return error||!Array.isArray(data)?null:data.filter(row=>typeof row?.agent==='string');
}

/**
 * One Agent's profile as the reader may see it: found with the Agent's row and its profile's handle; invalid for an id
 * that is none; failed when the database does not answer; missing for an Agent the reader does not see (hidden from them,
 * of another Company, or gone); noEngine when the Company has no Engine this install can reach (the row is still given).
 * Given `presence`, the Engine's own profile list is read too, and an Agent whose profile it no longer holds is
 * profileMissing (#1058: it is not made again); only the reads that show an Agent ask for it.
 * @param {any} db the reader's session @param {{company:string,agent:unknown,presence?:boolean}} target
 * @returns {Promise<{state:'found',agent:NonNullable<Awaited<ReturnType<typeof seenAgents>>>[number],engine:ProfileEngine}|{state:'profileMissing',agent:NonNullable<Awaited<ReturnType<typeof seenAgents>>>[number],engine:null}|{state:'noEngine',agent:NonNullable<Awaited<ReturnType<typeof seenAgents>>>[number],engine:null}|{state:'invalid'|'failed'|'missing',agent:null,engine:null}>}
 */
export async function agentEngine(db,{company,agent,presence=false}) {
 if(!isUuid(company)||!isUuid(agent)) return {state:'invalid',agent:null,engine:null};
 const [seen,engine]=await Promise.all([seenAgents(db,company),companyEngine(company)]);
 if(!seen) return {state:'failed',agent:null,engine:null};
 const row=seen.find(found=>found.agent===agent&&typeof found.profile==='string');
 if(!row) return {state:'missing',agent:null,engine:null};
 if(!engine) return {state:'noEngine',agent:row,engine:null};
 const profile=engine.on(row.profile);
 if(!profile) return {state:'noEngine',agent:row,engine:null};
 if(presence) {
  const listed=await engine.agents.list().catch(()=>({state:'unreachable'}));
  if(listed.state==='found'&&!listed.names.includes(row.profile)) return {state:'profileMissing',agent:row,engine:null};
 }
 return {state:'found',agent:row,engine:profile};
}

// What the driver knows that is no call to the Engine: names, limits and shapes the library reads beside the handle.
// They come through here, so nothing outside the handle imports the driver (ADR 0009, #784).
export { signInProviders } from './providers.mjs';
export { essentialSkill } from './skills.mjs';
// What a hub Skill's identifier and name may be (#1259), checked before the Engine is asked.
export { hubIdentifier, hubSkillName } from './skill-hub.mjs';
export { speakLimit, speechEnvs } from './speech.mjs';
export { listedBotChat, agentTurn, handleOfProfile, isWakeTurn, replyWaiting } from './bot-chat.mjs';
export { isRoutineSchedule, isRoutineSkills } from './routines.mjs';
export { generatedFolder, libraryRoot, workSegments } from './files.mjs';
