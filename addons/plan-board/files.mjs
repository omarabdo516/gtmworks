// The kinds of file a Plan card shows in place (#1375, spec #1365 stories 45 to 47): what the viewer opens, and what a
// cover or an uploaded sticker may be. Any other file is saved, never opened as a page of gtmworks's address.
/** The types an image is shown in place as, and may be a cover or an uploaded sticker. SVG is not one: it is a page. */
export const imageTypes=Object.freeze(['image/png','image/jpeg','image/gif','image/webp']);
/** Whether a file of this type is shown in place, in the viewer: an image, or a PDF. @param {unknown} type */
export const viewable=type=>imageTypes.includes(/** @type {string} */(type))||type==='application/pdf';
