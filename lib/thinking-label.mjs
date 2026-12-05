import { counted } from './i18n.mjs';

// The words a finished thinking block reads (#1487; design-reference-conversation NOTES.md "Thinking"): "Thought for 12s",
// in whole seconds; under two seconds "Thought briefly", since "1s" tells the reader nothing. A Turn whose time is not
// known (its thinking read back from the Engine's session after the server that followed it let the Turn go) reads
// "Thought", as Hermes Desktop's chat says of a block it did not time.
/** @param {number|undefined} ms @returns {[string,...unknown[]]} the catalogue key and its values */
export function thoughtLabel(ms) {
 if(typeof ms!=='number'||!Number.isFinite(ms)) return ['thoughtUntimed'];
 if(ms<2000) return ['thoughtBriefly'];
 return counted('thoughtFor',Math.round(ms/1000));
}
