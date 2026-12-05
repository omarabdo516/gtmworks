// gtmworks's own stickers (#1375, spec #1365 story 47): drawn for gtmworks in its own palette (DESIGN.md), each a file
// of public/stickers, placed on a Plan card's front by its name. No other product's sticker is among them.
/** Each sticker's name, in the order the Stickers popover shows them. */
export const ownStickers=Object.freeze(['star','heart','check','flame','bulb','clock','flag','smile','sparkle','pin','bolt','eyes']);
/** Whether a name is one of gtmworks's own stickers. @param {unknown} name */
export const isOwnSticker=name=>typeof name==='string'&&ownStickers.includes(name);
