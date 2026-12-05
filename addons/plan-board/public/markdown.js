// A Plan card comment's Markdown, read into a tree the page draws with elements of its own (#1376, spec #1365 story 50):
// nothing a person wrote is ever put on the page as HTML. It reads what the comment box's formatting bar writes:
// paragraphs and line breaks, headings (#, ##, ###), quotes (>), bulleted (-, *, +) and numbered (1.) lists, code
// blocks (```), and inside a line **bold**, *italic* or _italic_, ~~strikethrough~~, `code`, [text](address), a bare
// web address, and a mention, <@person id>. A link is only to http, https or mailto; anything else stays text.
//
// It also keeps a comment box's mentions (`mentions`). It is a plain script, loaded before app.js, which reads
// `planBoardMarkdown`; the Add-on's tests import it.
(() => {
  /** An address a link may go to, as written, or null. */
  const safe = href => {
    try {
      const url = new URL(href);
      return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? url.href : null;
    } catch { return null; }
  };
  const mention = /^<@([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})>/i;

  /** A line's own marks: a list of inline nodes. */
  function inline(source) {
    const out = [];
    let text = '';
    const flush = () => { if (text) { out.push({ t: 'text', text }); text = ''; } };
    let i = 0;
    while (i < source.length) {
      const rest = source.slice(i);
      const before = i === 0 ? '' : source[i - 1];
      let m;
      if (source[i] === '\n') { flush(); out.push({ t: 'br' }); i++; continue; }
      if (source[i] === '\\' && /[\\`*_~[\]()<>#+\-.!>]/.test(source[i + 1] ?? '')) { text += source[i + 1]; i += 2; continue; }
      if ((m = /^`([^`\n]+)`/.exec(rest))) { flush(); out.push({ t: 'code', text: m[1] }); i += m[0].length; continue; }
      if ((m = mention.exec(rest))) { flush(); out.push({ t: 'mention', id: m[1].toLowerCase() }); i += m[0].length; continue; }
      if ((m = /^\[([^\]\n]+)\]\(([^()\s]+)\)/.exec(rest))) {
        const href = safe(m[2]);
        if (href) { flush(); out.push({ t: 'a', href, c: inline(m[1]) }); i += m[0].length; continue; }
      }
      if ((!before || /[\s(]/.test(before)) && (m = /^(?:https?:\/\/)[^\s<>]*[^\s<>.,:;"')\]!?]/.exec(rest))) {
        const href = safe(m[0]);
        if (href) { flush(); out.push({ t: 'a', href, c: [{ t: 'text', text: m[0] }] }); i += m[0].length; continue; }
      }
      if ((m = /^\*\*(?=\S)([\s\S]*?\S)\*\*/.exec(rest))) { flush(); out.push({ t: 'strong', c: inline(m[1]) }); i += m[0].length; continue; }
      if ((m = /^~~(?=\S)([\s\S]*?\S)~~/.exec(rest))) { flush(); out.push({ t: 'del', c: inline(m[1]) }); i += m[0].length; continue; }
      if ((m = /^\*(?=[^\s*])([^*]*?[^\s*])\*/.exec(rest)) || ((!before || /[^\p{L}\p{N}_]/u.test(before)) && (m = /^_(?=\S)([^_]*?\S)_(?![\p{L}\p{N}_])/u.exec(rest)))) {
        flush(); out.push({ t: 'em', c: inline(m[1]) }); i += m[0].length; continue;
      }
      text += source[i];
      i++;
    }
    flush();
    return out;
  }

  const fence = /^\s{0,3}```/;
  const heading = /^\s{0,3}(#{1,3})\s+(.*?)\s*#*\s*$/;
  const quote = /^\s{0,3}>\s?/;
  const bullet = /^\s{0,3}[-*+]\s+(.*)$/;
  const number = /^\s{0,3}(\d{1,9})[.)]\s+(.*)$/;
  const startsBlock = line => fence.test(line) || heading.test(line) || quote.test(line) || bullet.test(line) || number.test(line);

  /** A comment's text read into blocks: each with its inline nodes. */
  function parse(source) {
    const lines = String(source).replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }
      if (fence.test(line)) {
        const code = [];
        i++;
        while (i < lines.length && !fence.test(lines[i])) code.push(lines[i++]);
        i++;
        out.push({ t: 'pre', text: code.join('\n') });
        continue;
      }
      let m;
      if ((m = heading.exec(line))) { out.push({ t: 'h', level: m[1].length, c: inline(m[2]) }); i++; continue; }
      if (quote.test(line)) {
        const inner = [];
        while (i < lines.length && quote.test(lines[i])) inner.push(lines[i++].replace(quote, ''));
        out.push({ t: 'quote', c: parse(inner.join('\n')) });
        continue;
      }
      if (bullet.test(line) || number.test(line)) {
        const ordered = !bullet.test(line);
        const pattern = ordered ? number : bullet;
        const items = [];
        const start = ordered ? Number(number.exec(line)[1]) : 1;
        while (i < lines.length && pattern.test(lines[i])) {
          const said = pattern.exec(lines[i]);
          items.push(inline(ordered ? said[2] : said[1]));
          i++;
        }
        out.push(ordered ? { t: 'ol', start, items } : { t: 'ul', items });
        continue;
      }
      const paragraph = [];
      while (i < lines.length && lines[i].trim() && (!paragraph.length || !startsBlock(lines[i]))) paragraph.push(lines[i++]);
      out.push({ t: 'p', c: inline(paragraph.join('\n')) });
    }
    return out;
  }

  /**
   * The mentions in one comment box: written as @ and the person's name while typed, kept as <@their id> when saved.
   * When two people mentioned have one name, the later is written with a number, "Name (2)", so each mention stays its
   * own person. `nameOf` is a person's name by their id.
   */
  function mentions(nameOf) {
    /** Each mention written, by what follows its @, and the person it is. */
    const picked = new Map();
    /** What follows the @ of a person's mention (the same each time they are mentioned in the box). */
    const handle = person => {
      for (const [written, id] of picked) if (id === person.id) return written;
      let written = person.name;
      for (let n = 2; picked.has(written); n++) written = `${person.name} (${n})`;
      picked.set(written, person.id);
      return written;
    };
    const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return {
      handle,
      /** A saved comment's text as the box shows it. */
      written: body => String(body).replace(/<@([0-9a-f-]{36})>/gi, (_, id) => `@${handle({ id: id.toLowerCase(), name: nameOf(id.toLowerCase()) })}`),
      /** The box's text as kept: each mention whose name is still written after an @, as the person's id. */
      kept: text => {
        let out = String(text).trim();
        for (const [written, id] of [...picked].sort((one, other) => other[0].length - one[0].length)) {
          out = out.replace(new RegExp(`@${escape(written)}(?![\\p{L}\\p{N}_])`, 'gu'), `<@${id}>`);
        }
        return out;
      },
      clear: () => picked.clear(),
    };
  }

  globalThis.planBoardMarkdown = Object.freeze({ parse, mentions });
})();
