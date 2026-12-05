// A Plan card's comments (#1376, spec #1365 story 50): what the store and the page agree on. A comment is Markdown, at most
// 16384 characters; a person it mentions is written in it as <@their id>, which the page shows with their name as gtmworks
// has it now; and the emoji people react with are a fixed set of Unicode ones (the database checks the same set,
// migrations/0007_comments_watching.sql).

/** The longest comment, in characters. */
export const longestComment=16384;
/** The emoji a person may react to a comment with, in the order the picker offers them. */
export const reactions=Object.freeze(['👍','👏','❤️','😂','🎉','😮','👀','✅']);
/** A mention as a comment's text holds it. */
const mentionPattern=/<@([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})>/gi;
/** The people a comment's text mentions, each once, in the order first mentioned. @param {string} body */
export const mentionsIn=body=>[...new Set([...body.matchAll(mentionPattern)].map(match=>match[1].toLowerCase()))];
