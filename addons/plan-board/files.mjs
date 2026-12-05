// The files people put on a Plan card (#1373): how large one may be, and what an image is, read from its own bytes. Read
// by the Add-on's server (app.mjs), which takes a file's bytes, and its store (db.mjs), which keeps them.

/** The largest file a person puts on a Plan card (#1373): 10 MiB. */
export const largestFile=10*1024*1024;
/**
 * An image's type, read from its own first bytes (#1373): PNG, JPEG, GIF or WebP, whatever its sender called it; null
 * for anything else (an SVG among them, which could carry a script). @param {Buffer} bytes
 */
export function imageType(bytes) {
 if(bytes.length>=8&&bytes.subarray(0,8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]))) return 'image/png';
 if(bytes.length>=3&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff) return 'image/jpeg';
 if(bytes.length>=6&&['GIF87a','GIF89a'].includes(bytes.subarray(0,6).toString('latin1'))) return 'image/gif';
 if(bytes.length>=12&&bytes.subarray(0,4).toString('latin1')==='RIFF'&&bytes.subarray(8,12).toString('latin1')==='WEBP') return 'image/webp';
 return null;
}
