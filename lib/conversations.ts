import type { PermissionChoice } from './engine.mjs';
export type { PermissionChoice };
// The conversation record as the page shows it: run ids stay on the server. A note is a person's message addressed to
// another Member (`to`, no run); a queued message waits for the Agent to finish the current reply (`queued`), or was
// not sent because the engine would not start it (`failed`). A person's answer to a question (`answer`, #138) is
// `failed` when it never reached the Engine: the Run had ended or stopped waiting before it was delivered.
// The Handover is gone (#1031): a Conversation draws no "Handed to" row; Agents message each other from their team chats
// (`kind` fromAgent, toAgent and the profile lines). The rule record is gone (#929). The request queues are gone (#930).
// gtmworks's own cards are gone (#1059): a Conversation draws only the Engine's own question and permission request,
// from the Run's live turn.
export type MadeAgent={id:string,connection_id:string,name:string,job:string,apps:string[],fresh:boolean,created_at:string};
// A question and a permission request are the Engine's own: open until its person answers it, then answered with that
// answer (a claimed answer still on its way to the Engine is drawn answered), or closed once the Engine no longer waits.
type Permission={id:number,kind:'permission',title:string,description:string,command:string,choices:PermissionChoice[]};
type Question={id:number,kind:'question',title:string,question:string,choices:string[],multiple:boolean};
export type ReplyCard=(Question&({state:'open'}|{state:'answered',answer:string|string[]}|{state:'closed'}))
 |(Permission&({state:'open'}|{state:'decided',choice:PermissionChoice,at:string}|{state:'closed'}));
export type LeadCard={kind:'made',agent:MadeAgent}|{kind:'reply',card:ReplyCard};
// The tool calls the Engine made for the Run of an Agent's reply (#141), in the Engine's order, and the Run's length in
// seconds, read from the Agent's session when the chat opens (#346). A call whose result never came is `started`; one
// the Engine could not run because the Company's work sandbox is down is `failed` with `sandbox` (#398).
// A step that made a Card (#844) names it: its task id, its title, and the Agent it was given to as the reader sees it
// (null when the Card went to no Agent of the Company), never the profile.
export type RunStepCard={id:string,title:string,agent:{id:string,name:string,face:string}|null};
// An App the main Agent gave an Agent that waits for the Administrator's sign-in for that Agent (#1135).
export type RunStepSignIn={app:string,agent:{id:string,name:string}};
export type RunStep={tool:string,preview:string|null,state:'started'|'done'|'failed',sandbox?:true,routine?:{name:string,schedule:string},card?:RunStepCard,signIns?:RunStepSignIn[]};
export type RunSteps={list:RunStep[],seconds:number|null};
// A file a person sent with a message (#155; design-reference: filesHTML), or an Agent handed over in its reply (#708):
// its name, the id its own route serves it by, and whether it is a raster image the page draws as a thumbnail.
// One of a Conversation on the Engine (#880) is served by its `key` instead, read again from the Engine each time it is
// opened (lib/conversation-messages.ts readConversationFile), and its `id` is its place under its message; a person's
// image there has no name of its own, and an Agent's file whose work sandbox is stopped is `notNow`, listed and not opened.
export type MessageFile={id:number,name:string,image?:true,key?:string,state?:'notNow'};
// A message its person just sent is drawn by the page before its record holds it (`sending`, #756, lib/sending.ts),
// `posting` until the send is answered; no record the server reads has one. On the Engine (#877) it names its Run once
// the Engine took it (`run`), and is `behind` while the Engine says it waits its turn behind another.
// An Agent's turn its person stopped (#1330) is `stopped`: its words are those it had written by then, if any.
// One that ended with steps and neither a reply nor a stop, as an Engine restart cuts it (#1408), or that the Engine
// closed with its own "did not complete" row (a lost turn discarded, #1407), is `cut`, drawn as a stopped one is.
// An Agent's reply written in more than one part, its words split by its steps, carries every part in order (`parts`,
// #1477), the last its `body`.
/** A reply that can be read aloud (#1482): an Agent's reply to a turn, not stopped or cut, with words. The thread draws
 * Read aloud under it and the speech route speaks only it, so interim words the thread does not show are never spoken. */
export function readAloudable(message:Pick<ConversationMessage,'author'|'kind'|'turn'|'stopped'|'cut'|'body'>) {
 return message.author==='agent'&&!message.kind&&!!message.turn&&!message.stopped&&!message.cut&&!!message.body.trim();
}
export type ConversationMessage={id:number,author:'person'|'agent'|'engine',author_name:string,body:string,turn?:string,lost?:boolean,created_at:string,kind?:'note'|'queued'|'made'|'asked'|'answer'|'sending'|'summary'|'plain'|'routine'|'routineFailed'|'fromAgent'|'toAgent'|'profileFrom'|'profileTo'|'profileReply'|'undelivered',to?:string,failed?:boolean,behind?:true,key?:string,posting?:true,ended?:true,stopped?:true,cut?:true,parts?:string[],agent_id?:string|null,face?:string,cards?:LeadCard[],steps?:RunSteps,files?:MessageFile[],missed?:string[],run?:string,row?:number,thought?:Thought};
// The Agent's thinking in a Turn (#1487): the reasoning the Engine kept with it, read from the session, never kept here, and how
// long the Turn thought (`ms`) while the server that followed it still knows; a read without it shows none.
export type Thought={text:string,ms?:number};
// A question the Agent asked (#1328) is drawn as a turn of the thread, yet it is neither the person's message nor the
// Agent's reply: the reply's wait, the no-reply check and Try again look past it.
export const isAsked=(message:{kind?:ConversationMessage['kind']})=>message.kind==='asked';
// An Agent's turn that ended with no reply, stopped (#1330) or cut off (#1408): drawn after the person's message it
// answered, and no answer to it, so Try again sends that message.
export const unanswered=(message?:{author?:string,stopped?:true,cut?:true})=>message?.author==='agent'&&!!(message.stopped||message.cut);
export const conversationColumns='id,agent_id,kept_agent_id,agent_name,hermes_session_id,hermes_agents(connection_id,is_default)';
// The buttons one person sees on the Engine's open permission request: the choices their role may send (`may`,
// permission_choices) that the Engine offered, in the reference's order.
export const offeredChoices=(card:Extract<ReplyCard,{kind:'permission'}>,may:readonly PermissionChoice[]):PermissionChoice[]=>
 (['deny','always','once'] as const).filter(choice=>card.choices.includes(choice)&&may.includes(choice));
// A chat is named by its first message: its first line, or, for a message that carries images alone, its first file
// (design-reference: send's title). A chat with no message yet keeps the Agent's name.
// The Agent's face is asked for by the Agent's id (components/agent-face). A Conversation keeps its Agent's id when
// that Agent is removed (#702), so it keeps the look it had; one detached before that names none, and shows the first
// letter of the name it keeps.
export const faceOf=(conversation:{agent_id:string|null,kept_agent_id?:string|null})=>conversation.agent_id||conversation.kept_agent_id||'';
