import { test } from 'node:test';
import assert from 'node:assert/strict';

// A Plan card's description (#1373, spec #1365 story 42) is kept as the Markdown a person typed, and the page reads it
// into blocks it draws as elements, never as HTML (addons/plan-board/public/markdown.js). These are the readings the page
// draws: what a person writes with the editor's slash commands, a mention, an emoji and an image reads back as that.
await import('../addons/plan-board/public/markdown.js');
const { read } = /** @type {any} */(globalThis).planBoardMarkdown;
const text=value=>({kind:'text',text:value});
const paragraph=(...inline)=>({kind:'paragraph',inline});

test('each slash command\'s Markdown reads as its block: headings, lists, a quote, a code block and a divider (#1373)',()=>{
 assert.deepEqual(read('# One\n## Two\n### Three'),[
  {kind:'heading',level:1,inline:[text('One')]},{kind:'heading',level:2,inline:[text('Two')]},{kind:'heading',level:3,inline:[text('Three')]}]);
 assert.deepEqual(read('- a\n- b\n  - b1\n* c'),[{kind:'list',ordered:false,start:1,items:[
  [paragraph(text('a'))],[paragraph(text('b')),{kind:'list',ordered:false,start:1,items:[[paragraph(text('b1'))]]}],[paragraph(text('c'))]]}]);
 assert.deepEqual(read('3. three\n4. four'),[{kind:'list',ordered:true,start:3,items:[[paragraph(text('three'))],[paragraph(text('four'))]]}]);
 assert.deepEqual(read('> said\n> twice'),[{kind:'quote',blocks:[paragraph(text('said'),{kind:'break'},text('twice'))]}]);
 assert.deepEqual(read('```js\nconst a = 1 < 2;\n\n# not a heading\n```'),[{kind:'code',language:'js',text:'const a = 1 < 2;\n\n# not a heading'}]);
 assert.deepEqual(read('before\n\n---\n\nafter'),[paragraph(text('before')),{kind:'rule'},paragraph(text('after'))]);
 // An unclosed code block runs to the end.
 assert.deepEqual(read('```\nopen'),[{kind:'code',language:'',text:'open'}]);
});

test('inline Markdown reads as bold, italic, struck, code and links, and a link goes only where it is safe to (#1373)',()=>{
 assert.deepEqual(read('**bold** and _it_ and *it* and ~~gone~~ and `a*b*`'),[paragraph(
  {kind:'strong',inline:[text('bold')]},text(' and '),{kind:'em',inline:[text('it')]},text(' and '),{kind:'em',inline:[text('it')]},
  text(' and '),{kind:'del',inline:[text('gone')]},text(' and '),{kind:'code',text:'a*b*'})]);
 assert.deepEqual(read('[site](https://example.com/a?b=1) <https://example.com>'),[paragraph(
  {kind:'link',href:'https://example.com/a?b=1',inline:[text('site')]},text(' '),{kind:'link',href:'https://example.com',inline:[text('https://example.com')]})]);
 // A bare address is a link too; a script, data or any other scheme is kept as the text it was.
 assert.deepEqual(read('see https://example.com/x.'),[paragraph(text('see '),{kind:'link',href:'https://example.com/x',inline:[text('https://example.com/x')]},text('.'))]);
 assert.deepEqual(read('[x](javascript:alert(1)) [y](data:text/html,hi)'),[paragraph(text('[x](javascript:alert(1)) [y](data:text/html,hi)'))]);
 assert.deepEqual(read('[mail](mailto:a@example.com)'),[paragraph({kind:'link',href:'mailto:a@example.com',inline:[text('mail')]})]);
 // A backslash keeps a mark as itself, and HTML is only text.
 assert.deepEqual(read('\\*not\\* <b>x</b>'),[paragraph(text('*not* <b>x</b>'))]);
});

test('a mention, an emoji and an image read back as what the editor wrote (#1373)',()=>{
 const person='20000000-0000-0000-0000-000000000002', file='71000000-0000-4000-8000-000000000001';
 assert.deepEqual(read(`Ask [@مدير](mention:${person}) 🎉`),[paragraph(text('Ask '),{kind:'mention',person,name:'مدير'},text(' 🎉'))]);
 // An image the card holds is under the Add-on's own address.
 assert.deepEqual(read(`![cover.png](files/${file})`),[paragraph({kind:'image',src:`files/${file}`,alt:'cover.png'})]);
 // One on the web is not loaded (its host would learn who reads the board, and when): it is the text it was.
 assert.deepEqual(read('![a](https://example.com/a.png)'),[paragraph(text('![a](https://example.com/a.png)'))]);
 // A mention that names no person, or an image from elsewhere, is the text it was.
 assert.deepEqual(read('[@x](mention:nobody) ![a](javascript:x) ![b](files/../x)'),[paragraph(text('[@x](mention:nobody) ![a](javascript:x) ![b](files/../x)'))]);
});

test('paragraphs keep their lines, and nothing a person typed is lost or read as anything but text (#1373)',()=>{
 assert.deepEqual(read(''),[]);
 assert.deepEqual(read('one\ntwo\n\n\nthree'),[paragraph(text('one'),{kind:'break'},text('two')),paragraph(text('three'))]);
 assert.deepEqual(read('a **b'),[paragraph(text('a **b'))]);
 assert.deepEqual(read('#hashtag'),[paragraph(text('#hashtag'))]);
 assert.deepEqual(read('\r\n# Title\r\n'),[{kind:'heading',level:1,inline:[text('Title')]}]);
});
