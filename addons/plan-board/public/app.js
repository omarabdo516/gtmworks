// The Plan board's page script (#1366, #1368): the Company's boards and making one, a board's lists and Plan cards, every
// write of them through the Add-on's API (behind gtmworks's gate like every request of the Add-on), its live socket and
// its keyboard shortcut.
//
// Every change anyone makes reaches everyone on the board as it happens (#1369): the board's socket carries each one once
// it is saved and in the board's activity, and the page puts it on the board. The page reads the board after its socket
// says hello, so it holds the board up to a change and takes every later one from the socket. A socket that drops is
// opened again and the board read again, so nothing made meanwhile is missed; one the gate closed because the person's
// Role, membership or session ended stays closed, as the gate refuses another or tells another Role.
//
// The board, as a person uses it (spec #1365, lines 25, 26, 30, 31): a list is added at the end, renamed in place,
// dragged by its head into a new order, archived from its menu and restored from Archived items; a Plan card is added at
// the end of a list or, from the list's menu, at its top, Enter adding it and keeping the composer open for the next;
// a card is dragged within its list or to another, and lands at the position between its new neighbours; the board
// scrolls sideways with Shift and the wheel, and by dragging its background.
//
// A list's menu (#1380, spec #1365 stories 27 and 28) acts on the whole list: add card, copy it, move it on its board or
// to another, move all its cards, sort them, archive all or the completed ones, watch it, pin it (pinned lists come
// first and stay in view while the board scrolls), collapse it to a strip, give it a colour and set a card limit, past
// which the list warns.
(() => {
  const words = JSON.parse(document.getElementById('words')?.textContent || '{}');
  const t = (name, ...values) => (words[name] ?? name).replace(/\{(\d+)\}/g, (_, index) => values[Number(index)] ?? '');
  const canChange = document.body.dataset.canChange === 'true';
  const rtl = document.documentElement.dir === 'rtl';
  // Where a list or a Plan card stands, as the Add-on's store puts it (store.mjs): the first at 2^47, one at the end 16384 on.
  const origin = 2 ** 47, step = 16384;
  const status = document.getElementById('status');
  const say = text => { if (status) status.textContent = text; };
  // This page's own name, chosen at random as it opens and sent with each write, so it knows its own changes when they
  // come back on its socket.
  const pageId = [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, '0')).join('');

  /** How long to wait before trying again, after `tries` tries: at once nearly, then 1 s, 2 s, 4 s… up to 15 s. */
  const later = tries => tries === 0 ? 200 : Math.min(1000 * 2 ** (tries - 1), 15000);

  /** The Add-on's API, under the gate's address (the page's base). */
  async function api(method, path, body) {
    const answer = await fetch(new URL(`api/${path}`, document.baseURI), {
      method, headers: method === 'GET' ? {} : { ...(body ? { 'Content-Type': 'application/json' } : {}), 'X-Plan-Board-Page': pageId }, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin',
    });
    const read = await answer.json().catch(() => ({}));
    if (!answer.ok) throw Object.assign(new Error(read.error || String(answer.status)), { status: answer.status, reason: read.error });
    return read;
  }
  /** An element with its attributes and children; text is always set as text. */
  function el(tag, attributes = {}, ...children) {
    const made = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) {
      if (value === undefined || value === null || value === false) continue;
      if (name === 'text') made.textContent = value;
      else if (name.startsWith('on')) made.addEventListener(name.slice(2), value);
      else made.setAttribute(name, value === true ? '' : value);
    }
    for (const child of children.flat()) if (child) made.append(child);
    return made;
  }
  /** The position between two neighbours' positions (either may be missing). */
  const between = (before, after) => before !== undefined && after !== undefined ? (before + after) / 2
    : before !== undefined ? before + step : after !== undefined ? after / 2 : origin;
  const failedWith = error => t(error?.reason === 'nameTooLong' ? 'nameTooLong' : error?.reason === 'nameMissing' ? 'nameMissing' : 'saveFailed');

  // ---------- one board ----------
  const boardPage = document.getElementById('board');
  const canvas = document.getElementById('canvas');
  if (boardPage && canvas) {
    const boardId = boardPage.dataset.board;
    /** @type {{id:string,name:string,lists:any[],archivedLists:any[]}|null} */
    let board = null;
    // What is open on the board: the card composer (its list and where it adds), the list composer, the list whose
    // name is being changed, and the list whose menu is open. The board menu's own state is with it, below.
    let composer = null, draft = '', addingList = false, listDraft = '', renaming = null, menu = null;
    // Which panel of the open list menu shows (#1380): its acts, or one act's own panel; and the collapsed lists a Viewer
    // opened on this page for themselves.
    let panel = 'menu';
    const openedHere = new Set();
    let dragged = false, dragging = false;
    const listOf = id => board.lists.find(list => list.id === id);

    // A card's own address opens the board with that card open on it (#1372).
    let startCard = boardPage.dataset.card;
    /**
     * The board as the store holds it, up to its change `lastChange`; asked while a read is on its way, it is read again
     * once that one is back, as the first may have been read before something it must hold.
     */
    let loading = false, loadAgain = false, lastChange = 0;
    // A read that failed is tried again, at once and then less often; until one is back, others' changes wait (the board
    // shown may be missing some made before them).
    let readTries = 0, readAgain = 0, behind = false;
    const busy = () => dragging || renaming !== null;
    const load = () => {
      clearTimeout(readAgain);
      if (loading) { loadAgain = true; return; }
      // A drag or a rename under way keeps the board it started on: the board is read once it ends (idle). A write of
      // this page's waiting may be missing from a read now: the board is read once it is saved (write).
      if (busy() || waiting > 0) { stale = true; return; }
      loading = true;
      const writesBefore = writesMade;
      api('GET', `boards/${boardId}`).then(read => {
        if (busy()) { stale = true; return; }
        // A write made on the page while the board was read may be missing from what was read: the page keeps its own
        // board, and reads it again once that write is saved (its own change comes back marked as its own, not applied).
        if (writesMade !== writesBefore) { if (waiting > 0) stale = true; else loadAgain = true; return; }
        board = read;
        lastChange = read.lastChange ?? 0;
        // Every write of this page is saved and in what was read.
        ownOnItsWay = 0;
        readTries = 0;
        if (behind) { behind = false; say(canChange ? '' : t('readOnly')); }
        if (composer && !listOf(composer.list)) composer = null;
        draw();
        if (menuPanel === 'archived') readArchived();
        if (startCard) { openCard(startCard, { push: false }); startCard = undefined; }
        else if (opened && !cardOf(opened)) closeCard(false);
      }, error => {
        // A board deleted, or no longer the person's to see, is not read again.
        if (error.status === 404 || error.status === 403) {
          board = null;
          canvas.replaceChildren(el('p', { class: 'empty', text: t(error.status === 404 ? 'boardMissing' : 'loadFailed') }));
          return;
        }
        // The board read last stays shown, and is read again.
        if (board) say(t('loadFailed'));
        else canvas.replaceChildren(el('p', { class: 'empty', text: t('loadFailed') }));
        behind = true;
        // Every change that came meanwhile was saved before the next read begins, which holds it.
        inbox.length = 0;
        readAgain = setTimeout(load, later(readTries++));
      }).finally(() => {
        loading = false;
        if (loadAgain) { loadAgain = false; load(); } else drain();
      });
    };
    /** The board read again: now, or once every write of this page waiting is saved, so none of them is dropped. */
    const refresh = () => { if (waiting === 0) load(); else stale = true; };
    /** A drag or a rename ended: the board read again if it was asked for meanwhile, and others' changes put on it. */
    const idle = () => { if (stale && waiting === 0) { stale = false; load(); } else drain(); };
    /**
     * A write: the board is drawn as it will be, then the API is asked, one write after another in the order they were
     * made, so a list or a Plan card just added has its id before the next write names it (its path and body are read
     * when its turn comes). When the store spread a list's neighbours out again, their new positions come with the answer
     * and are put on the page. After a refusal the board is read again, once no write waits any more, so nothing added
     * on the page meanwhile is dropped from it.
     */
    let writes = Promise.resolve(), waiting = 0, stale = false, writesMade = 0;
    // This page's writes saved whose change has not come back on its socket yet: a change of someone else's that comes
    // before it was made before it, and put on the page it could undo it there, so the board is read again instead.
    let ownOnItsWay = 0;
    /** The lists whose move is still waiting, and how many of their moves wait. */
    const moving = new Map();
    const write = (method, path, body) => {
      waiting++;
      writesMade++;
      const run = writes.then(async () => {
        try {
          const made = await api(method, typeof path === 'function' ? path() : path, typeof body === 'function' ? body() : body);
          ownOnItsWay++;
          if (made?.spreadOut) placed(made.spreadOut);
          return made;
        }
        catch (error) { say(failedWith(error)); stale = true; return null; }
        finally { if (--waiting === 0 && stale) { stale = false; await load(); } }
      });
      writes = run.then(() => {}, () => {});
      return run;
    };
    /** Where the store put each list or Plan card it spread out. */
    const placed = moved => {
      const at = new Map(moved.map(one => [one.id, one.position]));
      for (const list of [...board.lists, ...board.archivedLists]) {
        if (at.has(list.id)) list.position = at.get(list.id);
        for (const card of list.cards ?? []) if (at.has(card.id)) card.position = at.get(card.id);
      }
    };

    // ---------- everyone's changes, as they happen ----------
    /**
     * The changes the socket brought that are not on the page yet, in the order they were made. They are put on the
     * board while nothing of this page's own is under way: a write of its own waiting means the board is read again once
     * it is saved (so neither undoes the other on the page), and a drag or a rename in progress takes them when it ends.
     */
    const inbox = [], largestInbox = 1000;
    const received = message => {
      if (!(message.id > lastChange)) return;
      // Waiting to read the board again after a read failed: that read will hold this change.
      if (behind && !loading) return;
      // Too many waiting (behind a slow read, a drag, a rename or this page's own writes): they are let go, and the
      // board read again once nothing holds it, a read that holds them all.
      if (inbox.length >= largestInbox) {
        inbox.length = 0;
        if (loading) loadAgain = true; else if (busy() || waiting > 0) stale = true; else load();
        return;
      }
      inbox.push(message);
      drain();
    };
    function drain() {
      if (!board || loading || behind || busy()) return;
      let changed = false;
      while (inbox.length) {
        const message = inbox.shift();
        if (!(message.id > lastChange)) continue;
        lastChange = message.id;
        // A Plan card changed is no longer old, for card aging (#1381), whoever changed it.
        if (message.entry?.card) touch(message.entry.card, message.entry.at);
        // This page's own change is on it already.
        if (message.own) { ownOnItsWay--; changed = true; continue; }
        if (waiting > 0) { stale = true; continue; }
        if (ownOnItsWay > 0) { inbox.length = 0; refresh(); return; }
        if (!apply(message)) { inbox.length = 0; refresh(); return; }
        changed = true;
      }
      if (changed) {
        draw();
        // The open card's list went to another board.
        if (opened && !cardOf(opened)) closeCard(false);
      }
    }
    /** When a Plan card the page holds was last changed. */
    const touch = (id, at) => { for (const list of board.lists) { const card = list.cards.find(one => one.id === id); if (card) card.touched = at; } };
    const byPosition = (one, other) => one.position - other.position;
    /**
     * One change of someone else's put on the board, as the store made it; false when the page cannot (a list restored
     * comes back with Plan cards the page does not hold, or a change it does not know), and the board is read again.
     */
    function apply({ entry, spreadOut }) {
      const after = entry.after ?? {};
      const anyList = id => listOf(id) ?? board.archivedLists.find(list => list.id === id);
      const cardOf = id => {
        for (const list of board.lists) { const card = list.cards.find(one => one.id === id); if (card) return { list, card }; }
        return null;
      };
      switch (entry.kind) {
        case 'board.created': break;
        case 'list.created':
          if (!anyList(entry.list)) board.lists.push({ id: entry.list, name: after.name, position: after.position, archivedAt: null, colour: null, collapsed: false, pinned: false, cardLimit: null, watching: false, cards: [] });
          break;
        case 'list.renamed': { const list = anyList(entry.list); if (!list) return false; list.name = after.name; break; }
        case 'list.moved': {
          const list = anyList(entry.list);
          // To another board (#1380): it leaves this one; one that came here with its Plan cards is read with them.
          if (after.board && after.board !== boardId) {
            if (!list) break;
            const from = list.archivedAt ? board.archivedLists : board.lists;
            from.splice(from.indexOf(list), 1);
            if (composer?.list === list.id) composer = null;
            if (menu === list.id) menu = null;
            break;
          }
          if (!list) return false;
          list.position = after.position;
          break;
        }
        case 'list.archived': {
          const list = listOf(entry.list);
          if (!list) return false;
          board.lists.splice(board.lists.indexOf(list), 1);
          list.archivedAt = entry.at;
          board.archivedLists.push(list);
          if (composer?.list === list.id) composer = null;
          if (menu === list.id) menu = null;
          break;
        }
        case 'card.created': {
          const list = listOf(after.list);
          if (!list) return false;
          // A copy of a card (#1380) has its dates, members and labels (#1372).
          const source = after.copiedFrom ? cardOf(after.copiedFrom)?.card : null;
          if (after.copiedFrom && !source) return false;
          if (!cardOf(entry.card)) list.cards.push({ start: null, due: null, complete: false, repeat: null, reminder: null,
            ...(source && { start: source.start, due: source.due, complete: source.complete, repeat: source.repeat, reminder: source.reminder }),
            members: [...(source?.members ?? [])], labels: [...(source?.labels ?? [])], id: entry.card, list: list.id, name: after.name, position: after.position });
          break;
        }
        case 'card.moved': {
          const found = cardOf(entry.card), to = listOf(after.list);
          if (!found || !to) return false;
          found.list.cards.splice(found.list.cards.indexOf(found.card), 1);
          Object.assign(found.card, { list: to.id, position: after.position });
          to.cards.push(found.card);
          break;
        }
        case 'card.renamed': { const found = cardOf(entry.card); if (!found) return false; found.card.name = after.name; break; }
        // The open card's changes (#1372): its members, its labels, its dates, and the board's labels.
        case 'card.member_added': case 'card.member_removed': case 'card.label_added': case 'card.label_removed': {
          const found = cardOf(entry.card);
          const [field, id] = entry.kind.includes('member') ? ['members', (entry.after ?? entry.before).person] : ['labels', (entry.after ?? entry.before).label];
          if (!found || (field === 'members' && !board.people.some(person => person.id === id)) || (field === 'labels' && !board.labels.some(label => label.id === id))) return false;
          const others = found.card[field].filter(one => one !== id);
          // A card's labels stand in the order the board's were made, as the store reads them.
          found.card[field] = !entry.kind.endsWith('_added') ? others
            : field === 'members' ? [...others, id] : board.labels.filter(label => label.id === id || others.includes(label.id)).map(label => label.id);
          break;
        }
        case 'card.start_changed': case 'card.due_changed': case 'card.repeat_changed': case 'card.reminder_changed': {
          const found = cardOf(entry.card);
          if (!found) return false;
          const field = entry.kind.slice(5, -8);
          found.card[field] = entry.after?.[field] ?? null;
          // A due date changed is not done.
          if (field === 'due') found.card.complete = false;
          break;
        }
        case 'card.completed': { const found = cardOf(entry.card); if (!found) return false; found.card.complete = after.complete; break; }
        case 'card.repeated': { const found = cardOf(entry.card); if (!found) return false; Object.assign(found.card, { start: after.start, due: after.due, complete: false }); break; }
        case 'label.created':
          if (!board.labels.some(label => label.id === after.label)) board.labels.push({ id: after.label, name: after.name, colour: after.colour });
          break;
        case 'label.changed': { const label = board.labels.find(one => one.id === after.label); if (!label) return false; Object.assign(label, { name: after.name, colour: after.colour }); break; }
        case 'label.deleted': {
          const gone = entry.before.label;
          board.labels = board.labels.filter(label => label.id !== gone);
          for (const list of board.lists) for (const card of list.cards) card.labels = card.labels.filter(one => one !== gone);
          break;
        }
        // Who is on the board, its visibility, its invite link and requests to join (#1370): nothing of the canvas
        // changes; the visibility shown and an open Share dialog follow.
        case 'board.visibility': if (!savingVisibility) { visibility = after.visibility; drawVisibility(); } break;
        case 'member.added': case 'member.role': case 'member.removed': case 'member.left': case 'member.joined':
        case 'link.made': case 'link.deleted': case 'join.asked': case 'join.declined':
          if (shareOpen) readPeople();
          break;
        // The board menu (#1381): its name, description and settings follow; a board closed or reopened, or whose
        // Company editing changed, is drawn again for what it now lets the person do; one deleted is gone.
        case 'board.renamed': board.name = after.name; break;
        case 'board.described': board.description = after.description; break;
        case 'board.setting':
          if ('companyEditing' in after || 'addingMembers' in after) { location.reload(); return true; }
          board.settings = { ...board.settings, ...after };
          break;
        case 'board.closed': case 'board.reopened': location.reload(); return true;
        case 'board.deleted': gone(); return true;
        // Someone's own watch of the board is theirs; a card deleted from the archive was not on the board.
        case 'board.watched': case 'board.unwatched': case 'card.deleted': break;
        case 'card.archived': {
          const found = cardOf(entry.card);
          if (found) found.list.cards.splice(found.list.cards.indexOf(found.card), 1);
          break;
        }
        default: return false;
      }
      if (spreadOut) placed(spreadOut);
      // The pinned lists first (#1380), each group in its order.
      board.lists.sort((one, other) => Number(other.pinned) - Number(one.pinned) || byPosition(one, other));
      board.archivedLists.sort(byPosition);
      for (const list of board.lists) list.cards.sort(byPosition);
      if (menuPanel === 'activity') readActivity();
      if (menuPanel === 'archived') readArchived();
      // A composer below a Plan card that went to another list stays open at the end of its own.
      if (composer && composer.after !== 'end' && composer.after !== null && !listOf(composer.list)?.cards.some(card => card.id === composer.after)) composer.after = 'end';
      return true;
    }

    let pending = 0;
    /**
     * A list or a Plan card added on the page gets its id and its position once saved, here and on the page. Nothing
     * else: a change made to it meanwhile (a rename, an archive) is already on the page and queued after this, so the
     * answer must not undo it.
     *
     * The page keeps the order of lists and Plan cards by where they stand in its arrays; `position` is only ever what
     * the store saved. A write works out the number it sends from its neighbours' saved positions when its turn comes,
     * so a move made later on the page never shifts one queued before it.
     */
    const saved = (item, made, attribute) => {
      const was = item.id;
      item.id = made.id;
      item.position = made.position;
      for (const name of attribute === 'card' ? ['data-card'] : ['data-list', 'data-cards']) {
        for (const element of canvas.querySelectorAll(`[${name}="${was}"]`)) element.setAttribute(name, made.id);
      }
      if (composer?.after === was) composer.after = made.id;
      if (composer?.list === was) composer.list = made.id;
    };

    function draw(focus) {
      // Typing in a composer goes on in the one drawn in its place, where the caret was.
      const typing = focus === undefined && document.activeElement?.matches?.('.add-list input, .composer textarea') ? document.activeElement : null;
      focus ??= document.activeElement?.closest?.('.add-list input') ? '.add-list input' : document.activeElement?.closest?.('.composer textarea') ? '.composer textarea' : undefined;
      const kept = new Map([...canvas.querySelectorAll('[data-cards]')].map(cards => [cards.dataset.cards, cards.scrollTop]));
      const lists = el('ol', { class: 'lists', 'aria-label': t('lists') }, board.lists.map(drawList));
      if (canChange) lists.append(drawAddList());
      canvas.replaceChildren(lists);
      for (const cards of canvas.querySelectorAll('[data-cards]')) cards.scrollTop = kept.get(cards.dataset.cards) ?? 0;
      holdPinned();
      drawHead();
      redraw();
      if (focus) canvas.querySelector(focus)?.focus();
      if (typing) canvas.querySelector(focus)?.setSelectionRange(typing.selectionStart, typing.selectionEnd, typing.selectionDirection);
    }

    /** A pinned list stays in view at the board's start while the board scrolls (#1380): each after the pinned before it, as wide as they are drawn. */
    function holdPinned() {
      const lists = canvas.querySelector('.lists');
      if (!lists) return;
      const gap = parseFloat(getComputedStyle(lists).columnGap) || 0;
      let offset = 0;
      for (const pinned of lists.querySelectorAll(':scope > .list.pinned')) {
        pinned.style.insetInlineStart = `${offset}px`;
        offset += pinned.getBoundingClientRect().width + gap;
      }
    }

    function drawList(list) {
      const over = list.cardLimit != null && list.cards.length > list.cardLimit;
      const folded = list.collapsed && !openedHere.has(list.id);
      const look = { class: `list${list.pinned ? ' pinned' : ''}${folded ? ' collapsed' : ''}${over ? ' over-limit' : ''}`, 'data-list': list.id, 'data-colour': list.colour ?? undefined, 'aria-label': list.name };
      // A collapsed list is a narrow strip with its name and how many cards it holds; pressing it opens it again. A
      // Viewer, who changes nothing on the board, opens it for themselves alone.
      if (folded) {
        const strip = el('li', look,
          el('button', { type: 'button', class: 'expand', 'aria-label': t('expandList', list.name),
            onclick: () => { if (dragged) return; if (canChange) setList(list, 'collapsed', false); else { openedHere.add(list.id); draw(); } } },
          el('span', { class: 'expand-name', dir: 'auto', text: list.name }), countOf(list)));
        if (canChange) strip.firstChild.addEventListener('pointerdown', event => startDrag(event, strip, 'list'));
        return strip;
      }
      const head = el('div', { class: 'list-head' });
      if (renaming === list.id) {
        const input = el('input', { type: 'text', class: 'list-name-input', value: list.name, maxlength: '512', 'aria-label': t('listName') });
        let done = false;
        const finish = keep => {
          if (done) return;
          done = true;
          renaming = null;
          const name = input.value.trim();
          if (keep && name && name !== list.name) {
            const before = list.name;
            list.name = name;
            write('PATCH', () => `lists/${list.id}`, { name }).then(changed => { if (!changed) list.name = before; });
          }
          // Others' changes held while the name was being changed.
          queueMicrotask(idle);
        };
        input.addEventListener('keydown', event => {
          if (event.key === 'Enter') { event.preventDefault(); finish(true); draw(`[data-list="${list.id}"] .list-name`); }
          else if (event.key === 'Escape') { event.preventDefault(); finish(false); draw(`[data-list="${list.id}"] .list-name`); }
        });
        // Leaving the name for another control puts the name back in place there and nothing else: the control pressed
        // stays, so its press still does what it does.
        input.addEventListener('blur', () => {
          if (done) return;
          finish(true);
          head.replaceChildren(...headOf(list));
          item.setAttribute('aria-label', list.name);
          cards.setAttribute('aria-label', t('cardsIn', list.name));
        });
        head.append(input);
        queueMicrotask(() => { input.focus(); input.select(); });
      } else head.append(...headOf(list));
      const item = el('li', look, head);
      if (over) item.append(el('p', { class: 'limit-note', text: t('overLimit') }));
      if (menu === list.id) item.append(drawMenu(list));
      // The board's names are the people's own words, each read in its own direction, whichever way the page reads.
      const cards = el('ol', { class: 'cards', 'data-cards': list.id, 'aria-label': t('cardsIn', list.name) });
      if (composer?.list === list.id && composer.after === null) cards.append(drawComposer(list));
      for (const card of list.cards) {
        cards.append(drawFront(card));
        if (composer?.list === list.id && composer.after === card.id) cards.append(drawComposer(list));
      }
      item.append(cards);
      if (composer?.list === list.id && composer.after === 'end') item.append(drawComposer(list));
      else if (canChange) item.append(el('button', { type: 'button', class: 'add-card', text: `+ ${t('addCard')}`, onclick: () => openComposer(list.id, 'end') }));
      if (canChange) head.addEventListener('pointerdown', event => startDrag(event, item, 'list'));
      if (canChange) for (const card of cards.querySelectorAll('.card')) card.addEventListener('pointerdown', event => startDrag(event, card, 'card'));
      return item;
    }

    /**
     * A Plan card's front, as the board's settings say (#1381): its name; whether it is complete, when the board shows
     * that; and, with card aging on, how long nobody has changed it (a week, two, four or more), which fades or wears it.
     */
    /** A Plan card's front on its list: it opens the card at its own address on a press, or Enter once it has focus (#1372). */
    function drawFront(card) {
      const settings = board.settings ?? {};
      const age = settings.cardAging && settings.cardAging !== 'off' ? ageOf(card.touched) : 0;
      const front = el('li', { class: 'card', 'data-card': card.id, dir: 'auto', 'data-age': age || undefined, tabindex: '0', 'aria-label': t('openCard', card.name), text: card.name,
        onclick: () => { if (!dragged) openCard(card.id); },
        onkeydown: event => { if (event.key === 'Enter' && event.target === event.currentTarget) { event.preventDefault(); openCard(card.id); } } });
      if (card.complete && settings.showComplete !== false) {
        front.classList.add('complete');
        front.append(el('span', { class: 'badge complete-badge', role: 'img', 'aria-label': t('cardComplete'), title: t('cardComplete') }));
      }
      return front;
    }
    /** How old a Plan card is for card aging: 0 under a week since it was last changed, then 1, 2 (two weeks) and 3 (four). */
    const ageOf = touched => {
      const days = touched ? (Date.now() - Date.parse(touched)) / 86400000 : 0;
      return days >= 28 ? 3 : days >= 14 ? 2 : days >= 7 ? 1 : 0;
    };
    /** A card that takes a list past its card limit says so, besides the list's own mark (#1380). */
    const warnPast = list => { if (list.cardLimit != null && list.cards.length > list.cardLimit) say(t('passedLimit', list.name)); };
    /** How many cards a list holds against its card limit, when it has one. */
    function countOf(list) {
      // A list's head says how many cards it holds when it is collapsed, or when the board shows card counts (#1381).
      if (list.cardLimit == null) return list.collapsed || board.settings?.cardCounts ? el('span', { class: 'count', 'aria-label': t('cardsCounted', list.cards.length), text: String(list.cards.length) }) : null;
      return el('span', { class: 'count limit', 'aria-label': t('cardCountLabel', list.cards.length, list.cardLimit), text: t('cardCount', list.cards.length, list.cardLimit) });
    }

    /** A list's head: its name, which a Member presses to rename it, what is set on it, and its menu's button. */
    function headOf(list) {
      const name = el('h2', { dir: 'auto' }, canChange
        ? el('button', { type: 'button', class: 'list-name', text: list.name, 'aria-label': t('renameList', list.name), onclick: () => { if (dragged) return; renaming = list.id; menu = null; draw(); } })
        : el('span', { class: 'list-name', text: list.name }));
      const marks = [
        list.pinned && el('span', { class: 'mark pinned-mark', title: t('pinned'), 'aria-label': t('pinned'), role: 'img', text: '⊤' }),
        list.watching && el('span', { class: 'mark watching-mark', title: t('watching'), 'aria-label': t('watching'), role: 'img', text: '◉' }),
        countOf(list),
      ].filter(Boolean);
      if (!canChange) return [name, ...marks];
      return [name, ...marks, el('button', { type: 'button', class: 'list-menu-button', 'aria-label': t('listActions', list.name), 'aria-expanded': menu === list.id ? 'true' : 'false', text: '⋯',
        onclick: () => { menu = menu === list.id ? null : list.id; panel = 'menu'; draw(menu ? `[data-list="${list.id}"] .list-menu button` : `[data-list="${list.id}"] .list-menu-button`); } })];
    }

    // ---------- the list menu (#1380) ----------
    const listColours = ['green', 'amber', 'red', 'violet', 'blue', 'sky', 'teal', 'rose', 'indigo', 'slate'];
    const colourWord = colour => t(`colour${colour[0].toUpperCase()}${colour.slice(1)}`);
    /** Closes the menu and puts the focus back on its button. */
    const closeMenu = list => { menu = null; panel = 'menu'; draw(`[data-list="${list.id}"] .list-menu-button`); };
    /** Another panel of the menu, its first control focused. */
    const openPanel = (list, name) => { panel = name; draw(`[data-list="${list.id}"] .list-menu input, [data-list="${list.id}"] .list-menu select, [data-list="${list.id}"] .list-menu .panel-body button`); };

    function drawMenu(list) {
      const onkeydown = event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeMenu(list); } };
      if (panel === 'menu') {
        const item = (text, onclick, extra = {}) => el('button', { type: 'button', role: 'menuitem', text, onclick, ...extra });
        const check = (text, on, onclick) => el('button', { type: 'button', role: 'menuitemcheckbox', 'aria-checked': on ? 'true' : 'false', class: 'check', text, onclick });
        const swatch = colour => el('button', { type: 'button', role: 'menuitemradio', class: 'swatch', 'data-colour': colour ?? 'none', 'aria-checked': list.colour === colour ? 'true' : 'false',
          'aria-label': colour ? colourWord(colour) : t('noColour'), title: colour ? colourWord(colour) : t('noColour'), onclick: () => { menu = null; setList(list, 'colour', colour); } });
        return el('div', { class: 'list-menu', role: 'menu', 'aria-label': t('listActions', list.name), onkeydown },
          el('p', { class: 'menu-title', 'aria-hidden': 'true', text: t('listMenuTitle') }),
          item(t('menuAddCard'), () => { menu = null; openComposer(list.id, null); }),
          item(t('copyList'), () => openPanel(list, 'copy')),
          item(t('moveList'), () => openPanel(list, 'move')),
          item(t('moveAllCards'), () => openPanel(list, 'moveCards')),
          item(t('sortBy'), () => openPanel(list, 'sort')),
          el('hr', { role: 'separator' }),
          check(t('watchList'), list.watching, () => { menu = null; setList(list, 'watching', !list.watching); }),
          check(t('pinList'), list.pinned, () => { menu = null; setList(list, 'pinned', !list.pinned); }),
          item(t('collapseList'), () => { menu = null; setList(list, 'collapsed', true); }),
          item(t('setCardLimit'), () => openPanel(list, 'limit')),
          el('div', { role: 'group', class: 'swatches', 'aria-label': t('listColour') }, el('p', { class: 'menu-title', 'aria-hidden': 'true', text: t('listColour') }), swatch(null), listColours.map(swatch)),
          el('hr', { role: 'separator' }),
          item(t('archiveList'), () => archiveList(list, true)),
          item(t('archiveAllCards'), () => openPanel(list, 'archiveAll')),
          item(t('archiveCompleteCards'), () => openPanel(list, 'archiveComplete')));
      }
      const titles = { copy: 'copyList', move: 'moveList', moveCards: 'moveAllCards', sort: 'sortBy', limit: 'setCardLimit', archiveAll: 'archiveAllCards', archiveComplete: 'archiveCompleteCards' };
      const title = t(titles[panel]).replace(/…$/, '');
      const body = el('div', { class: 'panel-body' });
      const box = el('div', { class: 'list-menu panel', role: 'dialog', 'aria-label': title, onkeydown },
        el('div', { class: 'panel-head' }, el('button', { type: 'button', class: 'back', text: `${rtl ? '›' : '‹'} ${t('back')}`, onclick: () => openPanel(list, 'menu') }), el('p', { class: 'menu-title', text: title })), body);
      if (panel === 'copy') {
        const name = el('input', { type: 'text', id: 'copy-name', maxlength: '512', value: list.name });
        const go = () => { const named = name.value.trim(); if (!named) return name.focus(); menu = null; copyList(list, named); };
        name.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); go(); } });
        body.append(el('label', { for: 'copy-name', text: t('listName') }), name, el('button', { type: 'button', class: 'primary', text: t('copyListButton'), onclick: go }));
        queueMicrotask(() => name.select());
      } else if (panel === 'move') body.append(...drawMovePanel(list));
      else if (panel === 'moveCards') {
        const others = board.lists.filter(one => one !== list);
        body.append(others.length
          ? el('div', { role: 'group', class: 'choices', 'aria-label': t('moveAllCardsTo') }, others.map(one => el('button', { type: 'button', dir: 'auto', text: one.name, onclick: () => { menu = null; moveAllCards(list, one); } })))
          : el('p', { class: 'empty', text: t('noOtherList') }));
      } else if (panel === 'sort') {
        body.append(el('div', { role: 'group', class: 'choices', 'aria-label': title },
          [['newest', 'sortNewest'], ['oldest', 'sortOldest'], ['name', 'sortName'], ['due', 'sortDue']].map(([by, word]) => el('button', { type: 'button', text: t(word), onclick: () => { menu = null; sortCards(list, by); } }))));
      } else if (panel === 'limit') {
        const limit = el('input', { type: 'number', id: 'card-limit', min: '1', max: '5000', step: '1', inputmode: 'numeric', value: list.cardLimit ?? '', 'aria-describedby': 'card-limit-hint' });
        const go = () => {
          const value = Number(limit.value);
          if (!Number.isInteger(value) || value < 1 || value > 5000) { limit.setCustomValidity(t('cardLimitHint')); limit.reportValidity(); return; }
          menu = null; setList(list, 'cardLimit', value);
        };
        limit.addEventListener('input', () => limit.setCustomValidity(''));
        limit.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); go(); } });
        body.append(el('label', { for: 'card-limit', text: t('cardLimit') }), limit, el('p', { class: 'hint-line', id: 'card-limit-hint', text: t('cardLimitHint') }),
          el('div', { class: 'row' }, el('button', { type: 'button', class: 'primary', text: t('save'), onclick: go }),
            list.cardLimit != null && el('button', { type: 'button', text: t('removeLimit'), onclick: () => { menu = null; setList(list, 'cardLimit', null); } })));
      } else {
        const which = panel === 'archiveAll' ? 'all' : 'complete';
        body.append(el('p', { text: t(which === 'all' ? 'archiveAllSure' : 'archiveCompleteSure') }),
          el('button', { type: 'button', class: 'danger', text: t('archiveCardsButton'), onclick: () => { menu = null; archiveCards(list, which); } }));
      }
      return box;
    }

    /** One change to what is set on a list, on the page at once and then saved. */
    function setList(list, field, value) {
      const before = list[field];
      list[field] = value;
      // A list pinned or unpinned goes to its place among the pinned ones or the others, as the board reads them.
      if (field === 'pinned') arrange(list);
      draw(`[data-list="${list.id}"] .list-menu-button, [data-list="${list.id}"] .expand`);
      write('PATCH', () => `lists/${list.id}`, { [field]: value }).then(changed => { if (!changed) list[field] = before; });
    }
    /** Puts a list where its group (pinned or not) and its saved position place it. */
    function arrange(list) {
      board.lists.splice(board.lists.indexOf(list), 1);
      const index = board.lists.findIndex(one => list.pinned ? !one.pinned || (one.position != null && one.position > list.position) : !one.pinned && one.position != null && one.position > list.position);
      board.lists.splice(index === -1 ? board.lists.length : index, 0, list);
    }

    /** The list's place among the lists of its group (pinned or not): this board's, or another's it may move to. */
    function drawMovePanel(list) {
      const boardSelect = el('select', { id: 'move-board' }, el('option', { value: board.id, text: t('currentBoard', board.name) }));
      const positionSelect = el('select', { id: 'move-position' });
      let target = { id: board.id, lists: board.lists };
      const fillPositions = () => {
        const group = target.lists.filter(one => one.pinned === list.pinned);
        const here = target.id === board.id ? group.indexOf(list) : -1;
        const count = here === -1 ? group.length + 1 : group.length;
        positionSelect.replaceChildren(...Array.from({ length: count }, (_, index) => el('option', { value: String(index), selected: index === (here === -1 ? count - 1 : here),
          text: index === here ? t('currentPosition', String(index + 1)) : String(index + 1) })));
      };
      fillPositions();
      // The Company's other boards, read when the panel opens; another board's lists when it is chosen.
      api('GET', 'boards').then(boards => {
        for (const one of boards) if (one.id !== board.id) boardSelect.append(el('option', { value: one.id, dir: 'auto', text: one.name }));
      }, () => {});
      // Until the chosen board's lists are read, there is nothing to move to: Move waits for them.
      boardSelect.addEventListener('change', async () => {
        const chosen = boardSelect.value;
        target = null;
        move.disabled = true;
        positionSelect.replaceChildren();
        if (chosen === board.id) target = { id: board.id, lists: board.lists };
        else {
          try { const read = await api('GET', `boards/${chosen}`); if (boardSelect.value === chosen) target = { id: chosen, lists: read.lists }; }
          catch { if (boardSelect.value === chosen) say(t('loadFailed')); return; }
        }
        if (target?.id !== boardSelect.value) return;
        fillPositions();
        move.disabled = false;
      });
      const go = () => {
        if (target?.id !== boardSelect.value) return;
        const index = Number(positionSelect.value);
        menu = null;
        if (target.id === board.id) placeListAt(list, index);
        else moveListAway(list, target, index);
      };
      const move = el('button', { type: 'button', class: 'primary', text: t('moveListButton'), onclick: go });
      return [el('label', { for: 'move-board', text: t('boardLabel') }), boardSelect, el('label', { for: 'move-position', text: t('positionLabel') }), positionSelect, move];
    }

    /** A list moved on its board to a place among the lists of its group (pinned or not), saved between its new neighbours. */
    function placeListAt(list, index, focus = `[data-list="${list.id}"] .list-menu-button`) {
      if (board.lists.filter(one => one.pinned === list.pinned).indexOf(list) === index) return draw(focus);
      const group = board.lists.filter(one => one !== list && one.pinned === list.pinned);
      const before = group[index - 1], after = group[index];
      board.lists.splice(board.lists.indexOf(list), 1);
      board.lists.splice(after ? board.lists.indexOf(after) : before ? board.lists.indexOf(before) + 1 : list.pinned ? 0 : board.lists.filter(one => one.pinned).length, 0, list);
      draw(focus);
      moving.set(list, (moving.get(list) ?? 0) + 1);
      write('PATCH', () => `lists/${list.id}`, () => ({ position: between(before?.position, after?.position) }))
        .then(made => { if (made) list.position = made.position; })
        .finally(() => { if (moving.get(list) === 1) moving.delete(list); else moving.set(list, moving.get(list) - 1); });
    }
    /** A list moved to another board of the Company, with its cards, at a place among that board's lists. */
    function moveListAway(list, target, index) {
      const group = target.lists.filter(one => one.pinned === list.pinned);
      const position = between(group[index - 1]?.position, group[index]?.position);
      board.lists.splice(board.lists.indexOf(list), 1);
      if (composer?.list === list.id) composer = null;
      draw();
      write('PATCH', () => `lists/${list.id}`, { board: target.id, position });
    }
    /** A copy of a list, by the name given, right after it, with its cards; it is on the page once saved. */
    function copyList(list, name) {
      draw(`[data-list="${list.id}"] .list-menu-button`);
      write('POST', () => `lists/${list.id}/copy`, { name, board: boardId }).then(made => {
        if (!made) return;
        const copy = { ...made };
        delete copy.spreadOut;
        // After its list among the lists that are not pinned: right after it, or where its position puts it.
        const index = list.pinned ? board.lists.findIndex(one => !one.pinned && one.position != null && one.position > copy.position) : board.lists.indexOf(list) + 1;
        board.lists.splice(index === -1 ? board.lists.length : index, 0, copy);
        draw();
      });
    }
    /** Every card of a list to the end of another list of the board, in the order they were in. */
    function moveAllCards(list, target) {
      const cards = list.cards.splice(0);
      for (const card of cards) card.list = target.id;
      target.cards.push(...cards);
      draw(`[data-list="${target.id}"] .list-menu-button`);
      warnPast(target);
      write('POST', () => `lists/${list.id}/move-cards`, () => ({ list: target.id, board: boardId })).then(made => {
        if (!made) return;
        inSavedOrder(target, made.cards);
      });
    }
    /**
     * The cards a write answered with, given their saved positions and put in that order among the places they hold on
     * the page; a card added or moved there meanwhile keeps its own place. A card moved out of the list meanwhile is left
     * where it went: its later move, not this answer, says where it is.
     */
    function inSavedOrder(list, answered) {
      const at = new Map(answered.map(one => [one.id, one.position]));
      const slots = list.cards.flatMap((card, index) => at.has(card.id) ? [index] : []);
      for (const index of slots) list.cards[index].position = at.get(list.cards[index].id);
      const sorted = slots.map(index => list.cards[index]).sort((a, b) => a.position - b.position);
      slots.forEach((index, n) => { list.cards[index] = sorted[n]; });
      draw();
    }
    /** A list's cards sorted by the store, then put on the page in its order. */
    function sortCards(list, by) {
      draw(`[data-list="${list.id}"] .list-menu-button`);
      write('POST', () => `lists/${list.id}/sort`, { by, board: boardId }).then(made => {
        if (made?.cards.length) inSavedOrder(list, made.cards);
      });
    }
    /** A list's cards archived: all of them, or the complete ones. */
    function archiveCards(list, which) {
      const gone = card => which === 'all' || card.complete;
      list.cards.splice(0, list.cards.length, ...list.cards.filter(card => !gone(card)));
      draw(`[data-list="${list.id}"] .list-menu-button`);
      write('POST', () => `lists/${list.id}/archive-cards`, { which, board: boardId }).then(made => {
        if (!made) return;
        const archived = new Set(made.cards);
        if (list.cards.some(card => archived.has(card.id))) { list.cards.splice(0, list.cards.length, ...list.cards.filter(card => !archived.has(card.id))); draw(); }
      });
    }

    function openComposer(listId, after) {
      composer = { list: listId, after };
      draft = '';
      addingList = false;
      draw('.composer textarea');
    }
    function drawComposer(list) {
      const text = el('textarea', { rows: '2', maxlength: '16384', 'aria-label': t('cardName'), placeholder: t('enterCardName') });
      text.value = draft;
      text.addEventListener('input', () => { draft = text.value; });
      // The card is on the board at once, where the API will put it, and the composer stays open below it for the next.
      const add = () => {
        const name = text.value.replace(/\s*[\r\n]+\s*/g, ' ').trim();
        if (!name) return text.focus();
        const at = composer.after;
        const index = at === 'end' ? list.cards.length : at === null ? 0 : list.cards.findIndex(card => card.id === at) + 1;
        const previous = list.cards[index - 1], next = list.cards[index];
        // A card has the whole shape of one the board reads (#1372), so it opens and is joined before a reload.
        const card = { id: `pending-${++pending}`, list: list.id, name, start: null, due: null, complete: false, repeat: null, reminder: null, members: [], labels: [] };
        list.cards.splice(index, 0, card);
        warnPast(list);
        if (at !== 'end') composer.after = card.id;
        draft = '';
        draw('.composer textarea');
        write('POST', () => `lists/${list.id}/cards`, () => at === 'end' ? { name, at: 'end' } : at === null ? { name, at: 'top' } : { name, position: between(previous?.position, next?.position) })
          .then(made => { if (made) saved(card, made, 'card'); });
      };
      const close = () => { composer = null; draft = ''; draw(`[data-list="${list.id}"] .add-card`); };
      text.addEventListener('keydown', event => {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); add(); }
        else if (event.key === 'Escape') { event.preventDefault(); close(); }
      });
      return el(composer.after === 'end' ? 'div' : 'li', { class: 'composer' }, text,
        el('div', { class: 'row' }, el('button', { type: 'button', class: 'primary', text: t('addCardButton'), onclick: add }),
          el('button', { type: 'button', class: 'close', 'aria-label': t('cancel'), text: '×', onclick: close })));
    }

    function drawAddList() {
      if (!addingList) return el('li', { class: 'add-list' }, el('button', { type: 'button', class: 'add-list-button', text: `+ ${t(board.lists.length ? 'addAnotherList' : 'addList')}`,
        onclick: () => { addingList = true; composer = null; draw('.add-list input'); } }));
      const input = el('input', { type: 'text', maxlength: '512', 'aria-label': t('listName'), placeholder: t('enterListName'), value: listDraft });
      input.addEventListener('input', () => { listDraft = input.value; });
      const add = () => {
        const name = input.value.trim();
        if (!name) return input.focus();
        listDraft = '';
        // The store puts it after every list of the board, and says where.
        const list = { id: `pending-${++pending}`, name, archivedAt: null, colour: null, collapsed: false, pinned: false, cardLimit: null, watching: false, cards: [] };
        board.lists.push(list);
        draw('.add-list input');
        write('POST', `boards/${board.id}/lists`, { name }).then(made => { if (made) saved(list, { ...made, cards: list.cards }, 'list'); });
      };
      const close = () => { addingList = false; listDraft = ''; draw('.add-list-button'); };
      input.addEventListener('keydown', event => {
        if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); add(); }
        else if (event.key === 'Escape') { event.preventDefault(); close(); }
      });
      return el('li', { class: 'add-list composer' }, input,
        el('div', { class: 'row' }, el('button', { type: 'button', class: 'primary', text: t('addListButton'), onclick: add }),
          el('button', { type: 'button', class: 'close', 'aria-label': t('cancel'), text: '×', onclick: close })));
    }

    async function archiveList(list, archived) {
      menu = null;
      const from = archived ? board.lists : board.archivedLists, to = archived ? board.archivedLists : board.lists;
      from.splice(from.indexOf(list), 1);
      // The same object moves, so a list still being saved gets its id in Archived items too.
      list.archivedAt = archived ? new Date().toISOString() : null;
      if (!archived) list.cards ??= [];
      to.push(list);
      // A restored list goes back where its saved position puts it among the lists whose own place is saved; a list
      // whose move still waits is left out, as its saved position is not yet where the page shows it. Its turn places it
      // again, once every move before it is saved.
      const restore = () => {
        const was = board.lists.indexOf(list);
        board.lists.splice(was, 1);
        // Among its group: a pinned list before the first list that is not pinned at the latest (#1380).
        const later = one => !moving.has(one) && one.position != null && one.position > list.position;
        const index = board.lists.findIndex(one => one !== list && (list.pinned ? !one.pinned || later(one) : !one.pinned && later(one)));
        board.lists.splice(index === -1 ? board.lists.length : index, 0, list);
        return board.lists.indexOf(list) !== was;
      };
      if (!archived) restore();
      draw();
      const changed = await write('PATCH', () => {
        if (!archived && board.lists.includes(list) && restore()) draw();
        return `lists/${list.id}`;
      }, { archived });
      // A restored list comes back with its Plan cards, read again once no write waits.
      if (changed && !archived) { if (waiting === 0) await load(); else stale = true; }
    }

    // ---------- the open card (#1372) ----------
    // A Plan card opens over its board at its own address (c/<card>), so a shared link opens it, and back closes it. In
    // it a Member edits the title in place, moves the card by pressing its list's name, adds and removes members (Space
    // joins or leaves), picks, searches, makes and edits labels in thirty colours (with a colour-blind mode, which is the
    // person's own), and sets a start date, a due date and time, a repeating rule and a reminder. The arrow keys go to the
    // previous or next card of its list. Every change goes through the same queue of writes as the board's.
    const myself = boardPage.dataset.person;
    const colours = JSON.parse(document.getElementById('colours')?.textContent || '[]');
    const colourOf = name => colours.find(colour => colour.name === name) ?? colours[0];
    const hueWords = { green: t('hueGreen'), yellow: t('hueYellow'), orange: t('hueOrange'), red: t('hueRed'), purple: t('huePurple'),
      blue: t('hueBlue'), sky: t('hueSky'), lime: t('hueLime'), pink: t('huePink'), black: t('hueBlack') };
    const colourWords = name => { const colour = colourOf(name); const hue = hueWords[colour.hue];
      return colour.shade === 'subtle' ? t('shadeSubtle', hue) : colour.shade === 'bold' ? t('shadeBold', hue) : hue; };
    const repeatWords = { daily: t('repeatDaily'), weekly: t('repeatWeekly'), monthly: t('repeatMonthly'), yearly: t('repeatYearly') };
    const reminderWords = { 0: t('reminderAtDue'), 5: t('reminderMinutes', '5'), 10: t('reminderMinutes', '10'), 15: t('reminderMinutes', '15'),
      60: t('reminderHour'), 120: t('reminderHours', '2'), 1440: t('reminderDay'), 2880: t('reminderDays', '2') };
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const language = document.documentElement.lang === 'ar' ? 'ar-EG' : 'en';
    const when = iso => new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
    const day = iso => new Intl.DateTimeFormat(language, { dateStyle: 'medium' }).format(new Date(iso));
    const pad = number => String(number).padStart(2, '0');
    const localDate = at => `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
    const localTime = at => `${pad(at.getHours())}:${pad(at.getMinutes())}`;
    const personOf = id => board.people.find(person => person.id === id) ?? { id, name: '?' };
    const initials = name => [...name.trim().split(/\s+/).slice(0, 2).map(word => [...word][0] ?? '')].join('').toUpperCase() || '?';
    const labelText = label => label.name || colourWords(label.colour);

    /** The open card: its id, the popover open in it, and what the popovers hold while they are open. */
    let opened = null, popover = null, editing = null, search = '', windowKept = null;
    let colourBlind = boardPage.classList.contains('colour-blind');
    const cardOf = id => { for (const list of board?.lists ?? []) { const card = list.cards.find(one => one.id === id); if (card) return { card, list }; } return null; };
    const address = (path, replace = false) => {
      history[replace ? 'replaceState' : 'pushState']({ planBoard: true }, '', new URL(path, document.baseURI));
      dispatchEvent(new Event('planboard:address'));
    };

    /** Opens a card at its address: a new entry in the history, or in place of the one open (the arrows), so Back closes it. */
    function openCard(id, { push = true, replace = false } = {}) {
      if (!cardOf(id) || id.startsWith('pending-')) return;
      if (!opened) windowKept = document.activeElement;
      opened = id; popover = null; editing = null; search = '';
      if (push) address(`c/${id}`, replace);
      drawCard();
      cardWindow.querySelector('.card-window').focus();
    }
    function closeCard(push = true) {
      if (!opened) return;
      const was = opened;
      opened = null; popover = null; editing = null;
      if (push) address(`b/${boardId}`);
      drawCard();
      const front = canvas.querySelector(`[data-card="${was}"]`);
      (front ?? (windowKept?.isConnected ? windowKept : null))?.focus();
    }
    // Back and forward walk the cards opened from the board and the board between them; the arrows walk in place.
    addEventListener('popstate', () => {
      const at = /\/c\/([0-9a-f-]{36})$/i.exec(location.pathname);
      if (at) openCard(at[1].toLowerCase(), { push: false }); else closeCard(false);
      dispatchEvent(new Event('planboard:address'));
    });

    /**
     * A change to the open card: drawn at once, then saved. The card's fields are put back as the store has them only from
     * the answer to its last change still waiting: an earlier answer does not know of the changes made after it, and
     * would undo them on the page. A form open in a popover (the dates, the move, a label being made or edited) is not
     * drawn again under the person's hands; the card behind it is, once the form closes.
     */
    const changing = new Map();
    // The Dates form is drawn again only when the card's stored dates are no longer those it shows (a repeating card
    // moved on by a mark of done saved meanwhile): it never shows dates the card does not have.
    let datesShown = null;
    const datesOf = card => card ? [card.start, card.due, card.repeat, card.reminder].join('|') : null;
    const redraw = () => {
      if (popover === 'dates' ? datesShown !== datesOf(cardOf(opened)?.card) : popover !== 'move' && !editing) drawCard();
    };
    /** @param path the path after the card's, or a function giving it when the write's turn comes */
    function saveCard(card, path, method, body, { draw: now = true } = {}) {
      if (now) drawCard();
      changing.set(card, (changing.get(card) ?? 0) + 1);
      return write(method, () => `cards/${card.id}${typeof path === 'function' ? path() : path}`, body).then(made => {
        const left = changing.get(card) - 1;
        if (left) changing.set(card, left); else changing.delete(card);
        if (!made || left) return;
        for (const field of ['name', 'start', 'due', 'complete', 'repeat', 'reminder', 'members', 'labels']) card[field] = made[field];
        redraw();
      });
    }
    function toggleMember(card, person) {
      const on = card.members.includes(person);
      card.members = on ? card.members.filter(one => one !== person) : [...card.members, person];
      return saveCard(card, on ? `/members/${person}` : '/members', on ? 'DELETE' : 'POST', on ? undefined : { person });
    }
    function toggleLabel(card, label) {
      const on = card.labels.includes(label.id);
      card.labels = on ? card.labels.filter(one => one !== label.id) : board.labels.filter(one => one.id === label.id || card.labels.includes(one.id)).map(one => one.id);
      return saveCard(card, on ? `/labels/${label.id}` : '/labels', on ? 'DELETE' : 'POST', on ? undefined : { label: label.id });
    }
    /** Space joins the card or leaves it: the open card, else the card front with focus or under the pointer. */
    let hovered = null;
    canvas.addEventListener('pointerover', event => { hovered = event.target.closest?.('[data-card]')?.dataset.card ?? null; });
    canvas.addEventListener('pointerleave', () => { hovered = null; });

    const cardWindow = el('div', { class: 'card-backdrop', hidden: true, onpointerdown: event => { if (event.target === cardWindow) closeCard(); } });
    boardPage.append(cardWindow);

    /** While a card is open the board behind it is inert: no pointer, focus or reader reaches it. */
    const boardInert = on => { for (const child of boardPage.children) if (child !== cardWindow) child.inert = on; };
    function drawCard() {
      if (!opened || !board) { cardWindow.hidden = true; cardWindow.replaceChildren(); boardInert(false); return; }
      const found = cardOf(opened);
      if (!found) { cardWindow.hidden = true; boardInert(false); return; }
      const { card, list } = found;
      // Focus inside the card stays on the control drawn in its place, or else on the card itself.
      const hadFocus = cardWindow.contains(document.activeElement);
      const focused = hadFocus ? (document.activeElement.dataset.focus ?? null) : null;
      const kept = cardWindow.querySelector('.popover input[type="search"]');
      const keptAt = kept ? [kept.selectionStart, kept.selectionEnd] : null;

      const head = el('header', { class: 'card-head' },
        canChange
          ? el('button', { type: 'button', class: 'card-list', 'data-focus': 'list', 'aria-haspopup': 'dialog', 'aria-expanded': String(popover === 'move'),
            'aria-label': t('moveFromList', list.name), onclick: () => { popover = popover === 'move' ? null : 'move'; drawCard(); } },
            t('inList'), el('bdi', { text: list.name }))
          : el('p', { class: 'card-list' }, t('inList'), el('bdi', { text: list.name })),
        el('button', { type: 'button', class: 'card-close', 'data-focus': 'close', 'aria-label': t('closeCard'), text: '×', onclick: () => closeCard() }));
      const title = canChange ? drawTitle(card) : el('h2', { id: 'card-title', class: 'card-title', dir: 'auto', text: card.name });

      const members = el('section', { class: 'card-field', 'aria-labelledby': 'card-members' }, el('h3', { id: 'card-members', text: t('members') }),
        el('ul', { class: 'faces' }, card.members.map(id => { const person = personOf(id);
          return el('li', {}, canChange
            ? el('button', { type: 'button', class: 'face', title: person.name, 'aria-label': t('removeCardMember', person.name), onclick: () => toggleMember(card, id) }, initials(person.name))
            : el('span', { class: 'face', title: person.name, 'aria-label': person.name, role: 'img' }, initials(person.name))); }),
          canChange && el('li', {}, el('button', { type: 'button', class: 'face add', 'data-focus': 'members', 'aria-label': t('addMembers'), text: '+', onclick: () => openPopover('members') }))));
      const labels = el('section', { class: 'card-field', 'aria-labelledby': 'card-labels' }, el('h3', { id: 'card-labels', text: t('labels') }),
        el('ul', { class: 'chips' }, board.labels.filter(label => card.labels.includes(label.id)).map(label => el('li', {}, chip(label))),
          canChange && el('li', {}, el('button', { type: 'button', class: 'chip add', 'data-focus': 'labels', 'aria-label': t('addLabels'), text: '+', onclick: () => openPopover('labels') }))),
        !canChange && colourBlindSwitch());
      const dates = el('section', { class: 'card-field', 'aria-labelledby': 'card-dates' }, el('h3', { id: 'card-dates', text: t('dates') }), drawDates(card));

      const actions = canChange && el('div', { class: 'card-actions', role: 'group', 'aria-label': t('addToCard') },
        el('button', { type: 'button', 'data-focus': 'join', text: card.members.includes(myself) ? t('leave') : t('join'), onclick: () => toggleMember(card, myself) }),
        el('button', { type: 'button', 'data-focus': 'members-action', 'aria-haspopup': 'dialog', text: t('members'), onclick: () => openPopover('members') }),
        el('button', { type: 'button', 'data-focus': 'labels-action', 'aria-haspopup': 'dialog', text: t('labels'), onclick: () => openPopover('labels') }),
        el('button', { type: 'button', 'data-focus': 'dates-action', 'aria-haspopup': 'dialog', text: t('dates'), onclick: () => openPopover('dates') }));

      const box = el('section', { class: 'card-window', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'card-title', tabindex: '-1', 'data-open-card': card.id,
        onkeydown: event => cardKeys(event, card, list) },
        head, title, el('div', { class: 'card-fields' }, members, labels, dates), actions, popover && drawPopover(card, list));
      cardWindow.replaceChildren(box);
      cardWindow.hidden = false;
      boardInert(true);
      if (hadFocus) (focused && box.querySelector(`[data-focus="${focused}"]`) || box).focus();
      const searchInput = box.querySelector('.popover input[type="search"]');
      if (searchInput && keptAt) { searchInput.focus(); searchInput.setSelectionRange(...keptAt); }
    }
    function openPopover(name) { popover = popover === name ? null : name; editing = null; search = ''; drawCard(); cardWindow.querySelector('.popover input, .popover button')?.focus(); }

    /** A label as a chip: its colour, its name, and in colour-blind mode its hue's pattern. */
    function chip(label, extra = {}) {
      const colour = colourOf(label.colour);
      return el('span', { class: `chip label pattern-${colour.hue}`, dir: 'auto', style: `--label: ${colour.value}; --ink: ${colour.ink}`, title: labelText(label), ...extra }, label.name || el('span', { class: 'visually-hidden', text: colourWords(label.colour) }));
    }
    // The person's settings are saved one after another, in the order they were changed, so the last change is the one kept.
    let settingsSaved = Promise.resolve();
    function colourBlindSwitch() {
      return el('label', { class: 'switch' }, el('input', { type: 'checkbox', checked: colourBlind, 'data-focus': 'colour-blind', onchange: event => {
        colourBlind = event.target.checked;
        boardPage.classList.toggle('colour-blind', colourBlind);
        const value = colourBlind;
        settingsSaved = settingsSaved.then(() => api('PUT', 'me/settings', { colourBlind: value })).catch(() => say(t('saveFailed')));
      } }), t('colourBlind'));
    }

    function drawTitle(card) {
      const text = el('textarea', { id: 'card-title', class: 'card-title', rows: '1', dir: 'auto', maxlength: '16384', 'aria-label': t('cardTitle'), 'data-focus': 'title' });
      text.value = card.name;
      const fit = () => { text.style.height = 'auto'; text.style.height = `${text.scrollHeight}px`; };
      queueMicrotask(fit);
      text.addEventListener('input', fit);
      const finish = keep => {
        const name = text.value.replace(/\s*[\r\n]+\s*/g, ' ').trim();
        if (keep && name && name !== card.name) {
          card.name = name;
          const front = canvas.querySelector(`[data-card="${card.id}"]`);
          if (front) { if (front.firstChild?.nodeType === Node.TEXT_NODE) front.firstChild.nodeValue = name; else front.prepend(name); front.setAttribute('aria-label', t('openCard', name)); }
          // Saved without drawing the card again now: the control the person pressed to leave the title still gets the press.
          saveCard(card, '', 'PATCH', { name }, { draw: false });
        } else text.value = card.name;
      };
      text.addEventListener('keydown', event => {
        // Enter or Escape leaves the title, and the keys go on to the card: the arrows, Space and Escape work at once.
        if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); text.blur(); cardWindow.querySelector('.card-window')?.focus(); }
        else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); text.value = card.name; text.blur(); cardWindow.querySelector('.card-window')?.focus(); }
      });
      text.addEventListener('blur', () => finish(true));
      return text;
    }

    function drawDates(card) {
      if (!card.start && !card.due) return el('p', { class: 'empty', text: t('noDates') });
      const parts = [];
      if (card.start) parts.push(el('p', {}, el('span', { class: 'muted', text: `${t('startDate')} ` }), day(card.start)));
      if (card.due) {
        parts.push(el('p', { class: 'due' },
          canChange ? el('input', { type: 'checkbox', checked: card.complete, 'data-focus': 'due-complete', 'aria-label': t('markDueComplete'),
            onchange: event => { const due = card.due; card.complete = event.target.checked; saveCard(card, '', 'PATCH', { complete: card.complete, due }); } }) : null,
          el('span', { class: 'muted', text: `${t('dueDate')} ` }), when(card.due),
          card.complete ? el('span', { class: 'badge done', text: t('complete') }) : new Date(card.due) < new Date() ? el('span', { class: 'badge overdue', text: t('overdue') }) : null));
        if (card.repeat) parts.push(el('p', {}, el('span', { class: 'muted', text: `${t('repeat')} ` }), repeatWords[card.repeat]));
        if (card.reminder !== null) parts.push(el('p', {}, el('span', { class: 'muted', text: `${t('reminder')} ` }), reminderWords[card.reminder]));
      }
      return el('div', { class: 'dates' }, parts);
    }

    function drawPopover(card, list) {
      const close = () => { const was = popover; popover = null; editing = null; drawCard(); cardWindow.querySelector(`[data-focus="${was}"], [data-focus="${was}-action"]`)?.focus(); };
      const shell = (title, ...body) => el('div', { class: 'popover', role: 'dialog', 'aria-label': title,
        onkeydown: event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); } } },
      el('div', { class: 'popover-head' }, el('h3', { text: title }), el('button', { type: 'button', class: 'close', 'aria-label': t('close'), text: '×', onclick: close })), ...body);
      const searchBox = placeholder => {
        const input = el('input', { type: 'search', value: search, placeholder, 'aria-label': placeholder, dir: 'auto' });
        input.addEventListener('input', () => { search = input.value; drawCard(); });
        return input;
      };
      const matches = text => text.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase());

      if (popover === 'members') {
        const people = board.people.filter(person => matches(person.name));
        return shell(t('members'), searchBox(t('searchMembers')),
          el('h4', { text: t('boardMembers') }),
          people.length ? el('ul', { class: 'picks' }, people.map(person => el('li', {}, el('button', { type: 'button', 'data-focus': `person-${person.id}`, 'aria-pressed': String(card.members.includes(person.id)),
            onclick: () => toggleMember(card, person.id) }, el('span', { class: 'face', 'aria-hidden': 'true' }, initials(person.name)), el('bdi', { text: person.name }),
            card.members.includes(person.id) ? el('span', { class: 'tick', 'aria-hidden': 'true', text: '✓' }) : null)))) : el('p', { class: 'empty', text: t('noMatches') }));
      }
      if (popover === 'labels' && !editing) {
        const shown = board.labels.filter(label => matches(labelText(label)));
        return shell(t('labels'), searchBox(t('searchLabels')),
          shown.length ? el('ul', { class: 'picks labels' }, shown.map(label => el('li', {},
            el('label', {}, el('input', { type: 'checkbox', 'data-focus': `label-${label.id}`, checked: card.labels.includes(label.id), onchange: () => toggleLabel(card, label) }), chip(label, { 'aria-hidden': 'true' }),
              el('span', { class: 'visually-hidden', text: labelText(label) })),
            el('button', { type: 'button', class: 'edit', 'aria-label': t('editLabel', labelText(label)), text: '✎', onclick: () => { editing = { id: label.id, name: label.name, colour: label.colour }; drawCard(); cardWindow.querySelector('.popover input')?.focus(); } })))) : el('p', { class: 'empty', text: t('noMatches') }),
          el('button', { type: 'button', class: 'wide', text: t('createLabel'), onclick: () => { editing = { id: null, name: search.trim(), colour: 'green' }; drawCard(); cardWindow.querySelector('.popover input')?.focus(); } }),
          colourBlindSwitch());
      }
      if (popover === 'labels' && editing) {
        const back = () => { editing = null; drawCard(); cardWindow.querySelector('.popover input')?.focus(); };
        const name = el('input', { type: 'text', value: editing.name, maxlength: '100', dir: 'auto', 'aria-label': t('labelTitle') });
        name.addEventListener('input', () => { editing.name = name.value; preview.replaceWith(preview = chip({ name: editing.name.trim(), colour: editing.colour }, { 'aria-hidden': 'true' })); });
        let preview = chip({ name: editing.name.trim(), colour: editing.colour }, { 'aria-hidden': 'true' });
        const grid = el('div', { class: 'colours', role: 'radiogroup', 'aria-label': t('selectColour') }, colours.map(colour => el('button', { type: 'button', role: 'radio',
          class: `swatch pattern-${colour.hue}`, style: `--label: ${colour.value}; --ink: ${colour.ink}`, 'aria-checked': String(editing.colour === colour.name), 'aria-label': colourWords(colour.name), title: colourWords(colour.name),
          onclick: () => { editing.colour = colour.name; drawCard(); cardWindow.querySelector('.colours [aria-checked="true"]')?.focus(); } })));
        const save = () => {
          const fields = { name: editing.name.trim(), colour: editing.colour };
          if (editing.id) {
            const label = board.labels.find(one => one.id === editing.id);
            Object.assign(label, fields);
            write('PATCH', () => `labels/${label.id}`, fields);
          } else {
            const label = { id: `pending-${++pending}`, ...fields };
            board.labels.push(label);
            card.labels.push(label.id);
            write('POST', `boards/${board.id}/labels`, fields).then(made => {
              if (!made) return;
              for (const one of board.lists.flatMap(each => each.cards)) one.labels = one.labels.map(id => id === label.id ? made.id : id);
              label.id = made.id;
              redraw();
            });
            // Put on the card as one of its changes, so an answer to an earlier change does not take it off the page.
            saveCard(card, '/labels', 'POST', () => ({ label: label.id }), { draw: false });
          }
          back();
        };
        const remove = () => {
          const label = board.labels.find(one => one.id === editing.id);
          board.labels.splice(board.labels.indexOf(label), 1);
          for (const one of board.lists.flatMap(each => each.cards)) one.labels = one.labels.filter(id => id !== label.id);
          write('DELETE', () => `labels/${label.id}`);
          back();
        };
        return shell(editing.id ? t('editLabelTitle') : t('createLabelTitle'),
          el('div', { class: 'preview' }, preview),
          el('label', { class: 'field' }, t('labelTitle'), name),
          el('p', { class: 'field-name', text: t('selectColour') }), grid,
          el('div', { class: 'row' }, el('button', { type: 'button', class: 'primary', text: editing.id ? t('save') : t('create'), onclick: save }),
            el('button', { type: 'button', text: t('back'), onclick: back }),
            editing.id ? el('button', { type: 'button', class: 'danger', text: t('deleteLabel'), onclick: remove }) : null));
      }
      if (popover === 'dates') return drawDatesPopover(card, close);
      if (popover === 'move') {
        const choice = el('select', { 'aria-label': t('list') }, board.lists.map(one => el('option', { value: one.id, selected: one.id === list.id, text: one.name })));
        const place = el('select', { 'aria-label': t('position') });
        // The card and its list are looked up when used: a board read again while the form is open (after a refused
        // write) has new ones in their place, and the form is kept as it was typed.
        const now = () => cardOf(card.id);
        const places = () => {
          const target = listOf(choice.value), here = now() ?? { card, list };
          const count = target.cards.filter(one => one !== here.card).length + 1;
          const at = target === here.list ? here.list.cards.indexOf(here.card) : count - 1;
          place.replaceChildren(...Array.from({ length: count }, (_, index) => el('option', { value: String(index), selected: index === at, text: String(index + 1) })));
        };
        choice.addEventListener('change', places);
        places();
        const move = () => {
          const found = now(), target = listOf(choice.value), index = Number(place.value);
          if (!found || !target) return close();
          const { card, list } = found;
          const others = target.cards.filter(one => one !== card);
          const before = others[index - 1], after = others[index];
          if (target === list && list.cards.indexOf(card) === index) return close();
          list.cards.splice(list.cards.indexOf(card), 1);
          card.list = target.id;
          target.cards.splice(index, 0, card);
          popover = null;
          draw();
          write('PATCH', () => `cards/${card.id}`, () => ({ list: target.id, position: between(before?.position, after?.position) }))
            .then(made => { if (made) card.position = made.position; });
          cardWindow.querySelector('.card-list')?.focus();
        };
        return shell(t('moveCard'), el('label', { class: 'field' }, t('list'), choice), el('label', { class: 'field' }, t('position'), place),
          el('div', { class: 'row' }, el('button', { type: 'button', class: 'primary', text: t('move'), onclick: move })));
      }
      return null;
    }

    function drawDatesPopover(card, close) {
      const shownCard = card;
      datesShown = datesOf(card);
      const now = new Date();
      const due = card.due ? new Date(card.due) : new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 12, 0);
      const start = card.start ? new Date(card.start) : new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const startOn = el('input', { type: 'checkbox', checked: Boolean(card.start), 'aria-label': t('startDate') });
      const startDay = el('input', { type: 'date', value: localDate(start), 'aria-label': t('startDateDay'), disabled: !card.start });
      const dueOn = el('input', { type: 'checkbox', checked: Boolean(card.due), 'aria-label': t('dueDate') });
      const dueDay = el('input', { type: 'date', value: localDate(due), 'aria-label': t('dueDateDay'), disabled: !card.due });
      const dueTime = el('input', { type: 'time', value: localTime(due), 'aria-label': t('dueDateTime'), disabled: !card.due });
      const repeat = el('select', { 'aria-label': t('repeat'), disabled: !card.due }, el('option', { value: '', text: t('repeatNever') }),
        Object.entries(repeatWords).map(([value, text]) => el('option', { value, text, selected: card.repeat === value })));
      const reminder = el('select', { 'aria-label': t('setReminder'), disabled: !card.due }, el('option', { value: '', text: t('reminderNone') }),
        Object.entries(reminderWords).map(([value, text]) => el('option', { value, text, selected: card.reminder === Number(value) })));
      startOn.addEventListener('change', () => { startDay.disabled = !startOn.checked; });
      dueOn.addEventListener('change', () => { for (const field of [dueDay, dueTime, repeat, reminder]) field.disabled = !dueOn.checked; });
      const error = el('p', { class: 'error', role: 'alert' });
      const save = (dates) => {
        if (dates.start && dates.due && dates.start > dates.due) { error.textContent = t('startAfterDue'); return; }
        // The card as the page has it now: a board read again while the form was open has a new one in its place.
        const card = cardOf(shownCard.id)?.card;
        if (!card) return close();
        Object.assign(card, { start: dates.start, due: dates.due, repeat: dates.repeat, reminder: dates.reminder });
        if (!dates.due) card.complete = false;
        popover = null;
        saveCard(card, '', 'PATCH', { dates: { ...dates, zone } });
        cardWindow.querySelector('[data-focus="dates-action"]')?.focus();
      };
      // A date whose controls were left as they were keeps the instant it has, so saving from another time zone (or in
      // the hour a clock reads twice) moves nothing; one set or changed is read on this browser's clock.
      const shown = { startDay: startDay.value, dueDay: dueDay.value, dueTime: dueTime.value };
      const asked = () => {
        const dueAt = !dueOn.checked || !dueDay.value ? null
          : card.due && dueDay.value === shown.dueDay && dueTime.value === shown.dueTime ? card.due
            : new Date(`${dueDay.value}T${dueTime.value || '12:00'}`).toISOString();
        return {
          start: !startOn.checked || !startDay.value ? null
            : card.start && startDay.value === shown.startDay ? card.start : new Date(`${startDay.value}T00:00`).toISOString(),
          due: dueAt,
          repeat: dueAt && repeat.value ? repeat.value : null,
          reminder: dueAt && reminder.value !== '' ? Number(reminder.value) : null,
        };
      };
      return el('div', { class: 'popover', role: 'dialog', 'aria-label': t('dates'),
        onkeydown: event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); } } },
      el('div', { class: 'popover-head' }, el('h3', { text: t('dates') }), el('button', { type: 'button', class: 'close', 'aria-label': t('close'), text: '×', onclick: close })),
      el('fieldset', {}, el('legend', { text: t('startDate') }), el('div', { class: 'row' }, startOn, startDay)),
      el('fieldset', {}, el('legend', { text: t('dueDate') }), el('div', { class: 'row' }, dueOn, dueDay, dueTime)),
      el('label', { class: 'field' }, t('repeat'), repeat),
      el('label', { class: 'field' }, t('setReminder'), reminder),
      el('p', { class: 'hint', text: t('reminderHint') }),
      error,
      el('div', { class: 'row' }, el('button', { type: 'button', class: 'primary', text: t('save'), onclick: () => save(asked()) }),
        el('button', { type: 'button', text: t('remove'), onclick: () => save({ start: null, due: null, repeat: null, reminder: null }) })));
    }

    /** Tab and Shift+Tab go round the open card's controls, its open popover's among them: focus does not leave it while it is open. */
    function keepFocusIn(event) {
      const box = cardWindow.querySelector('.card-window');
      const stops = [...box.querySelectorAll('button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])')]
        .filter(one => !one.disabled && one.getClientRects().length);
      if (!stops.length) { event.preventDefault(); return; }
      const first = stops[0], last = stops[stops.length - 1];
      if (event.shiftKey ? event.target === first || event.target === box : event.target === last) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    }
    /** The open card's keys: Escape closes it, Space joins or leaves it, and the arrows go to the previous or next card of its list. */
    function cardKeys(event, card, list) {
      if (event.key === 'Tab') return keepFocusIn(event);
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === 'Escape') { event.preventDefault(); if (popover) { popover = null; editing = null; drawCard(); cardWindow.querySelector('.card-window').focus(); } else closeCard(); return; }
      if (event.target.closest('input, textarea, select, .popover')) return;
      if (event.key === ' ' && canChange && event.target === event.currentTarget) { event.preventDefault(); toggleMember(card, myself); return; }
      const step = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: rtl ? 1 : -1, ArrowRight: rtl ? -1 : 1 }[event.key];
      if (!step) return;
      const next = list.cards[list.cards.indexOf(card) + step];
      event.preventDefault();
      if (next && !next.id.startsWith('pending-')) openCard(next.id, { replace: true });
    }

    // On the board: Space on a card front (with focus or under the pointer) joins or leaves it; the arrows go from a card
    // front with focus to the next or previous card of its list, and to the card at the same place in the list beside it.
    document.addEventListener('keydown', event => {
      if (opened || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.target instanceof HTMLElement && event.target.closest('input, textarea, select, [contenteditable], button')) return;
      const front = event.target.closest?.('[data-card]');
      if (event.key === ' ' && canChange) {
        const found = cardOf(front?.dataset.card ?? hovered);
        if (!found || found.card.id.startsWith('pending-')) return;
        event.preventDefault();
        toggleMember(found.card, myself).then(() => {});
        return;
      }
      if (!front) return;
      const found = cardOf(front.dataset.card);
      if (!found) return;
      const lists = board.lists, at = lists.indexOf(found.list), index = found.list.cards.indexOf(found.card);
      let target = null;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') target = found.list.cards[index + (event.key === 'ArrowDown' ? 1 : -1)];
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        const beside = lists[at + ((event.key === 'ArrowRight') !== rtl ? 1 : -1)];
        target = beside?.cards[Math.min(index, beside.cards.length - 1)];
      } else return;
      event.preventDefault();
      if (target) canvas.querySelector(`[data-card="${target.id}"]`)?.focus();
    });

    // ---------- dragging a list or a Plan card ----------
    function startDrag(event, source, kind) {
      if (event.button !== 0 || event.pointerType === 'touch') return;
      if (kind === 'list' && event.target.closest('input, .list-menu-button')) return;
      const startX = event.clientX, startY = event.clientY;
      let ghost = null, offsetX = 0, offsetY = 0;
      const begin = () => {
        const box = source.getBoundingClientRect();
        offsetX = startX - box.left; offsetY = startY - box.top;
        ghost = source.cloneNode(true);
        ghost.classList.add('ghost');
        ghost.removeAttribute('data-list'); ghost.removeAttribute('data-card');
        ghost.style.width = `${box.width}px`;
        if (kind === 'list') ghost.style.height = `${box.height}px`;
        document.body.append(ghost);
        source.classList.add('is-drag-src');
        document.body.classList.add('dragging');
        dragging = true;
      };
      const move = moved => {
        if (!ghost) {
          if (Math.hypot(moved.clientX - startX, moved.clientY - startY) < 5) return;
          // The board was drawn again since the press (someone else's change): the press drags nothing.
          if (!source.isConnected) return end(moved);
          begin();
        }
        ghost.style.transform = `translate(${moved.clientX - offsetX}px, ${moved.clientY - offsetY}px) rotate(2deg)`;
        if (kind === 'card') placeCard(moved.clientX, moved.clientY); else placeList(moved.clientX);
      };
      const placeCard = (x, y) => {
        const target = [...canvas.querySelectorAll('.list')].find(list => { const box = list.getBoundingClientRect(); return x >= box.left && x <= box.right; });
        const cards = target?.querySelector('[data-cards]');
        if (!cards) return;
        const next = [...cards.querySelectorAll('.card')].find(card => card !== source && card.getBoundingClientRect().top + card.offsetHeight / 2 > y);
        if (next) cards.insertBefore(source, next); else cards.append(source);
      };
      // A list is dragged among the lists of its own group: the pinned ones, or the others after them.
      const placeList = x => {
        const lists = source.parentElement;
        const pinned = source.classList.contains('pinned');
        const group = [...lists.querySelectorAll(':scope > .list')].filter(list => list.classList.contains('pinned') === pinned);
        const next = group.find(list => {
          if (list === source) return false;
          const box = list.getBoundingClientRect(), middle = box.left + box.width / 2;
          return rtl ? x > middle : x < middle;
        });
        const end = pinned ? lists.querySelector(':scope > .list:not(.pinned), :scope > .add-list') : lists.querySelector(':scope > .add-list');
        lists.insertBefore(source, next ?? end);
      };
      // Let go, the list or the card is saved where it was dropped; a drag the browser cancels saves nothing and puts it back.
      const end = ended => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', end);
        window.removeEventListener('pointercancel', end);
        if (!ghost) return;
        ghost.remove();
        document.body.classList.remove('dragging');
        dragging = false;
        // Others' changes held while it was dragged, once the drop is on its way.
        queueMicrotask(idle);
        // The click that ends a drag on a list's name does not also start renaming it.
        dragged = true;
        setTimeout(() => { dragged = false; }, 0);
        if (ended.type === 'pointercancel') return draw();
        if (kind === 'card') dropCard(source); else dropList(source);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', end);
      window.addEventListener('pointercancel', end);
    }
    function dropCard(source) {
      const id = source.dataset.card, to = source.closest('[data-cards]').dataset.cards;
      const from = board.lists.find(list => list.cards.some(card => card.id === id));
      const card = from.cards.find(one => one.id === id);
      const order = [...source.parentElement.querySelectorAll('.card')].map(one => one.dataset.card);
      const index = order.indexOf(id);
      const target = listOf(to);
      const others = target.cards.filter(one => one.id !== id);
      const before = others.find(one => one.id === order[index - 1]), after = others.find(one => one.id === order[index + 1]);
      const unmoved = from.id === to && from.cards.indexOf(card) === index;
      if (unmoved) return draw();
      from.cards.splice(from.cards.indexOf(card), 1);
      card.list = to;
      target.cards.splice(index, 0, card);
      if (target !== from) warnPast(target);
      draw();
      // The position is worked out when the write's turn comes, from the neighbours' saved positions.
      write('PATCH', () => `cards/${card.id}`, () => ({ list: target.id, position: between(before?.position, after?.position) }))
        .then(made => { if (made) card.position = made.position; });
    }
    function dropList(source) {
      const list = listOf(source.dataset.list);
      // Its place among the lists of its group (pinned or not), where it was dropped.
      const order = [...source.parentElement.querySelectorAll(':scope > .list')].filter(one => one.classList.contains('pinned') === list.pinned).map(one => one.dataset.list);
      placeListAt(list, order.indexOf(list.id), null);
    }

    // ---------- moving through a wide board ----------
    // Shift and the wheel move it sideways, the wheel's forward toward the board's end, whichever way the page reads.
    canvas.addEventListener('wheel', event => {
      if (!event.shiftKey) return;
      const amount = event.deltaY || event.deltaX;
      if (!amount) return;
      event.preventDefault();
      canvas.scrollBy({ left: rtl ? -amount : amount });
    }, { passive: false });
    // Dragging the board's background (not a list or a card) moves it the way the pointer goes.
    canvas.addEventListener('pointerdown', event => {
      if (event.button !== 0 || event.pointerType === 'touch') return;
      if (event.target !== canvas && !event.target.matches('.lists')) return;
      event.preventDefault();
      const startX = event.clientX, startLeft = canvas.scrollLeft;
      canvas.classList.add('panning');
      const move = moved => { canvas.scrollLeft = startLeft - (moved.clientX - startX); };
      const end = () => { canvas.classList.remove('panning'); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end); };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', end);
      window.addEventListener('pointercancel', end);
    });
    // A press outside an open list menu closes it, and only it: the control pressed stays, so its press still works.
    document.addEventListener('pointerdown', event => {
      if (!menu || event.target.closest('.list-menu, .list-menu-button')) return;
      menu = null;
      canvas.querySelector('.list-menu')?.remove();
      for (const button of canvas.querySelectorAll('.list-menu-button')) button.setAttribute('aria-expanded', 'false');
    });

    // ---------- who is on the board, and who sees it (#1370) ----------
    // The board's visibility, beside its name: an Admin changes it from its menu, anyone else reads it. The Share dialog
    // lists the board's members with their role; an Admin invites a person of the Company by name or email with a role,
    // keeps the board's invite link, changes a member's role, removes one and answers requests to join; a member leaves
    // the board; someone who reads the board but is not on it asks to join.
    const role = boardPage.dataset.role || null;
    const isAdmin = role === 'admin';
    const visiting = boardPage.dataset.visitor === 'true';
    const me = { member: boardPage.dataset.member === 'true' };
    const tools = document.getElementById('board-tools');
    const roleWord = one => t({ admin: 'roleAdmin', member: 'roleMember', observer: 'roleObserver' }[one]);
    const visibilityWord = one => t({ private: 'visibilityPrivate', company: 'visibilityCompany', public: 'visibilityPublic' }[one]);
    const refusal = error => t(['lastAdmin', 'alreadyMember', 'noSuchPerson', 'viewerObserverOnly', 'adminOnly', 'boardClosed', 'notClosed'].includes(error?.reason) ? error.reason : 'saveFailed');
    // What the board's visibility is as the server last said it; one change is sent at a time, the menu offering no other
    // choice until it is answered, and a refused one goes back to what the server said.
    // A members read that set out before a change was answered does not draw the visibility it read: a change starts a
    // new turn when it is sent and another when it is answered (visibilityTurn).
    let visibility = boardPage.dataset.visibility, savingVisibility = false, visibilityTurn = 0;
    /** The Share dialog's read: members, the asker's standing, and for an Admin the link and the requests. */
    let people = null, shareOpen = false, visibilityOpen = false, found = [], foundFor = '', typed = '', inviteRole = 'member', tab = 'members', shareSaid = '';
    let asking = 0;

    const visibilityButton = el('button', { type: 'button', class: 'visibility-button', id: 'visibility-button', 'aria-haspopup': 'true', 'aria-expanded': 'false', 'aria-controls': 'visibility-menu',
      onclick: () => { visibilityOpen = !visibilityOpen; drawVisibility(); if (visibilityOpen) document.querySelector('#visibility-menu button')?.focus(); } });
    const visibilityMenu = el('div', { class: 'visibility-menu', id: 'visibility-menu', role: 'menu', 'aria-label': t('visibility'), hidden: true });
    const visibilityText = el('span', { class: 'visibility-text', id: 'visibility-text' });
    function drawVisibility() {
      visibilityButton.textContent = t('visibilityIs', visibilityWord(visibility));
      visibilityText.textContent = t('visibilityIs', visibilityWord(visibility));
      visibilityButton.setAttribute('aria-expanded', String(visibilityOpen));
      visibilityButton.setAttribute('aria-busy', String(savingVisibility));
      visibilityMenu.hidden = !visibilityOpen;
      if (!visibilityOpen) return;
      visibilityMenu.replaceChildren(...['private', 'company', 'public'].map(one => el('button', { type: 'button', role: 'menuitemradio', 'aria-checked': String(one === visibility), 'data-visibility': one,
        disabled: savingVisibility, onclick: () => changeVisibility(one) }, el('strong', { text: visibilityWord(one) }), el('span', { text: t(`visibility${one[0].toUpperCase()}${one.slice(1)}Said`) }))));
    }
    async function changeVisibility(one) {
      if (savingVisibility) return;
      visibilityOpen = false;
      const was = visibility;
      visibility = one;
      savingVisibility = one !== was;
      if (savingVisibility) visibilityTurn++;
      drawVisibility();
      visibilityButton.focus();
      if (one === was) return;
      try { visibility = (await api('PATCH', `boards/${boardId}`, { visibility: one })).visibility ?? one; }
      catch (error) { visibility = was; say(refusal(error)); }
      finally { savingVisibility = false; visibilityTurn++; drawVisibility(); }
    }

    const shareButton = el('button', { type: 'button', class: 'share-button primary', id: 'share-button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-controls': 'share', text: t('share'),
      onclick: () => { if (shareOpen) closeShare(); else openShare(); } });
    const share = el('div', { class: 'share', id: 'share', role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': 'share-title', hidden: true });
    const askButton = el('button', { type: 'button', class: 'ask-button', id: 'ask-button', text: t('askToJoin'), onclick: () => askToJoin() });
    if (!visiting) {
      tools.append(isAdmin ? visibilityButton : visibilityText, visibilityMenu, shareButton);
      if (!me.member) tools.append(askButton);
      boardPage.append(share);
    }
    drawVisibility();

    const readPeople = (turn = visibilityTurn) => api('GET', `boards/${boardId}/members`).then(read => { people = read; if (!savingVisibility && turn === visibilityTurn) visibility = read.visibility; drawVisibility(); drawShare(); drawAsk(); if (menuPanel === 'about') drawBoardMenu(); }, () => say(t('loadFailed')));
    function drawAsk() {
      if (me.member || !people) return;
      askButton.disabled = people.you.asked;
      askButton.textContent = t(people.you.asked ? 'askedToJoin' : 'askToJoin');
    }
    async function askToJoin() {
      askButton.disabled = true;
      try { await api('POST', `boards/${boardId}/requests`); if (people) people.you.asked = true; askButton.textContent = t('askedToJoin'); }
      catch (error) { askButton.disabled = false; say(refusal(error)); }
    }
    function openShare() { shareOpen = true; shareButton.setAttribute('aria-expanded', 'true'); share.hidden = false; drawShare(); readPeople().then(() => share.querySelector('#invite-who, #share-title')?.focus()); }
    function closeShare() { shareOpen = false; shareButton.setAttribute('aria-expanded', 'false'); share.hidden = true; shareSaid = ''; shareButton.focus(); }
    /** A role picker: Admin, Member and Observer, only Observer for a Viewer of the Company. */
    const rolePicker = (attributes, chosen, companyRole, roles = ['admin', 'member', 'observer']) => {
      const offered = companyRole === 'viewer' ? ['observer'] : roles;
      return el('select', attributes, offered.map(one => el('option', { value: one, selected: one === chosen, text: roleWord(one) })));
    };
    /** A change from the dialog: the API asked, the people read again, and a refusal said in the dialog. */
    async function shareWrite(method, path, body) {
      shareSaid = '';
      try { const made = await api(method, path, body); await readPeople(); return made; }
      catch (error) { shareSaid = refusal(error); drawShare(); return null; }
    }
    function drawShare() {
      if (!shareOpen) return;
      const focused = document.activeElement?.id;
      const parts = [el('div', { class: 'share-head' }, el('h2', { id: 'share-title', tabindex: '-1', text: t('shareTitle') }),
        el('button', { type: 'button', class: 'close', 'aria-label': t('close'), text: '×', onclick: closeShare }))];
      // An Admin, or a Member when the board lets its Members add members (#1381), who adds no Admin.
      const adds = isAdmin || Boolean(people?.you.mayAdd);
      if (adds) {
        // Inviting a person of the Company, by their name or email, with a role.
        const who = el('input', { type: 'text', id: 'invite-who', dir: 'auto', autocomplete: 'off', value: typed, placeholder: t('nameOrEmail'), 'aria-label': t('nameOrEmail'), 'aria-controls': 'invite-found' });
        let chosen = found.length === 1 && found[0].picked ? found[0] : null;
        // The role chosen for the invitation stays chosen as the dialog is drawn again; a Viewer of the Company is offered Observer alone.
        const picker = rolePicker({ id: 'invite-role', 'aria-label': t('role') }, isAdmin || inviteRole !== 'admin' ? inviteRole : 'member', chosen?.companyRole, isAdmin ? undefined : ['member', 'observer']);
        picker.addEventListener('change', () => { inviteRole = picker.value; });
        // The people found for what is typed, drawn in the dialog as it stands when they come (it may have been drawn
        // again meanwhile); "no one" only once the search for exactly this text has answered.
        who.addEventListener('input', async () => {
          typed = who.value;
          // A person picked from the list is no longer the one meant once the text changes.
          if (chosen) { chosen = null; found = []; drawFound(); }
          const mine = ++asking, said = typed;
          const read = said.trim() ? await api('GET', `boards/${boardId}/people?q=${encodeURIComponent(said)}`).catch(() => []) : [];
          if (mine !== asking) return;
          found = read;
          foundFor = said;
          drawFound();
        });
        const list = el('ul', { class: 'found', id: 'invite-found', role: 'listbox', 'aria-label': t('nameOrEmail') });
        const drawFound = (shown = share.querySelector('#invite-found') ?? list) => {
          shown.replaceChildren(...found.filter(one => !one.picked).map(one => el('li', {}, el('button', { type: 'button', role: 'option', 'data-person': one.id,
            onclick: () => { found = [{ ...one, picked: true }]; typed = one.name; drawShare(); document.getElementById('invite-role')?.focus(); } },
          el('bdi', { text: one.name }), one.companyRole === 'viewer' ? el('span', { class: 'note', text: t('viewerObserverOnly') }) : null))));
          if (typed.trim() && foundFor === typed && !found.length) shown.replaceChildren(el('li', { class: 'empty', text: t('noOneFound') }));
        };
        drawFound(list);
        const invite = el('form', { class: 'invite', onsubmit: async event => {
          event.preventDefault();
          const target = chosen ? { person: chosen.id } : typed.includes('@') ? { email: typed.trim() } : foundFor === typed && found.length === 1 ? { person: found[0].id } : null;
          if (!target) { shareSaid = t('noSuchPerson'); drawShare(); return; }
          const made = await shareWrite('POST', `boards/${boardId}/members`, { ...target, role: picker.value });
          if (made) { typed = ''; found = []; inviteRole = 'member'; drawShare(); document.getElementById('invite-who')?.focus(); }
        } }, el('div', { class: 'row' }, who, picker, el('button', { type: 'submit', class: 'primary', id: 'invite-button', text: t('invite') })), list);
        parts.push(invite);
      }
      if (isAdmin) {
        // The invite link: made with the role it gives, copied, deleted.
        const link = people?.link;
        const linkRole = rolePicker({ id: 'link-role', 'aria-label': t('inviteLinkSaid') }, link?.role ?? 'member', undefined, ['member', 'observer']);
        linkRole.addEventListener('change', () => { if (link) shareWrite('PUT', `boards/${boardId}/link`, { role: linkRole.value }); });
        const address = link ? new URL(`${location.pathname.replace(/\/b\/[^/]+$/, '')}/join/${link.token}`, location.origin).href.replace('/plan/addon/', '/plan/') : '';
        parts.push(el('section', { class: 'link', 'aria-labelledby': 'link-title' }, el('h3', { id: 'link-title', text: t('inviteLink') }),
          el('div', { class: 'row' }, el('label', { for: 'link-role', text: t('inviteLinkSaid') }), linkRole),
          link ? el('div', { class: 'row' }, el('input', { type: 'text', id: 'link-address', readonly: true, dir: 'ltr', value: address, 'aria-label': t('inviteLink') }),
            el('button', { type: 'button', id: 'copy-link', text: t('copyLink'), onclick: async () => { try { await navigator.clipboard.writeText(address); shareSaid = t('linkCopied'); } catch { document.getElementById('link-address')?.select(); } drawShare(); } }),
            el('button', { type: 'button', id: 'delete-link', text: t('deleteLink'), onclick: () => shareWrite('DELETE', `boards/${boardId}/link`) }))
            : el('button', { type: 'button', id: 'make-link', text: t('makeLink'), onclick: () => shareWrite('PUT', `boards/${boardId}/link`, { role: linkRole.value }) })));
      }
      if (shareSaid) parts.push(el('p', { class: 'share-said', role: 'status', text: shareSaid }));
      // Members, and for an Admin the requests to join, in two tabs.
      const requests = people?.requests ?? [];
      if (isAdmin) {
        parts.push(el('div', { class: 'tabs', role: 'tablist' }, ['members', 'requests'].map(one => el('button', { type: 'button', role: 'tab', id: `tab-${one}`, 'aria-selected': String(tab === one), 'aria-controls': 'share-panel',
          text: one === 'members' ? `${t('boardMembers')} (${people?.members.length ?? 0})` : `${t('joinRequests')} (${requests.length})`, onclick: () => { tab = one; drawShare(); document.getElementById(`tab-${one}`)?.focus(); } }))));
      } else parts.push(el('h3', { text: t('boardMembers') }));
      const panel = el('div', { id: 'share-panel', role: isAdmin ? 'tabpanel' : null, 'aria-labelledby': isAdmin ? `tab-${tab}` : null });
      if (!people) panel.append(el('p', { class: 'empty', text: '…' }));
      else if (isAdmin && tab === 'requests') {
        panel.append(requests.length ? el('ul', { class: 'people' }, requests.map(one => {
          const picker = rolePicker({ 'aria-label': t('approveAs', one.name), 'data-approve-role': one.id }, 'member', one.companyRole);
          return el('li', { 'data-request': one.id }, el('bdi', { class: 'who', text: one.name }), picker,
            el('button', { type: 'button', class: 'primary', text: t('approve'), onclick: () => shareWrite('PUT', `boards/${boardId}/requests/${one.id}`, { role: picker.value }) }),
            el('button', { type: 'button', text: t('decline'), onclick: () => shareWrite('DELETE', `boards/${boardId}/requests/${one.id}`) }));
        })) : el('p', { class: 'empty', text: t('noJoinRequests') }));
      } else {
        panel.append(el('ul', { class: 'people' }, people.members.map(one => {
          const mine = one.id === people.you.id;
          const name = el('bdi', { class: 'who', text: one.name });
          const row = el('li', { 'data-member': one.id }, el('span', {}, mine ? el('bdi', { class: 'who', text: t('you', one.name) }) : name, one.companyRole === 'owner' ? el('span', { class: 'note', text: ` · ${t('companyAdmin')}` }) : null));
          if (isAdmin) {
            const picker = rolePicker({ 'aria-label': t('roleOf', one.name) }, one.role, one.companyRole);
            // One's own role changed, the board is drawn again for what it now lets them do.
            picker.addEventListener('change', () => shareWrite('PATCH', `boards/${boardId}/members/${one.id}`, { role: picker.value }).then(made => { if (made && mine) location.reload(); }));
            if (!mine) row.append(picker, el('button', { type: 'button', 'aria-label': t('removeMember', one.name), text: t('removeFromBoard'), onclick: () => shareWrite('DELETE', `boards/${boardId}/members/${one.id}`) }));
            else row.append(picker);
          } else {
            row.append(el('span', { class: 'member-role', text: roleWord(one.role) }));
            if (adds && !mine && one.role !== 'admin') row.append(el('button', { type: 'button', 'aria-label': t('removeMember', one.name), text: t('removeFromBoard'), onclick: () => shareWrite('DELETE', `boards/${boardId}/members/${one.id}`) }));
          }
          return row;
        })), el('p', { class: 'note', text: t('companyAdminsNote') }));
      }
      parts.push(panel);
      if (people?.you.member) parts.push(el('button', { type: 'button', id: 'leave-board', class: 'leave', text: t('leaveBoard'), onclick: async () => {
        shareSaid = '';
        try { await api('DELETE', `boards/${boardId}/members/${people.you.id}`); location.reload(); }
        catch (error) { shareSaid = refusal(error); drawShare(); }
      } }));
      share.replaceChildren(...parts);
      if (focused) document.getElementById(focused)?.focus();
    }
    // A press outside the visibility menu closes it; Escape closes the menu or the Share dialog.
    document.addEventListener('pointerdown', event => {
      if (visibilityOpen && !event.target.closest('.visibility-menu, .visibility-button')) { visibilityOpen = false; drawVisibility(); }
    });
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      if (visibilityOpen) { event.preventDefault(); visibilityOpen = false; drawVisibility(); visibilityButton.focus(); }
      else if (shareOpen && share.contains(document.activeElement) && document.activeElement?.tagName !== 'SELECT') { event.preventDefault(); closeShare(); }
    });
    if (!visiting && !me.member) readPeople();

    // ---------- the board menu (#1381, spec #1365 stories 17, 18, 20, 21 and 22) ----------
    // A drawer at the board's end side: About this board, its visibility, its settings, its activity (All and
    // Comments), its archived items (cards and lists, searched, restored, deleted, one or many at once), watching and
    // starring it, copying it with or without its cards, and closing it. Its name is renamed in place; a star beside it
    // puts it first in the person's boards; the Boards switcher lists them, the starred ones first. A closed board says
    // so above its lists, read only, and its Admins reopen it or delete it for good.
    const closed = boardPage.dataset.closed === 'true';
    const makesBoards = !visiting && companyRoleOf() !== 'viewer';
    function companyRoleOf() { return document.body.dataset.role; }
    let menuOpen = false, menuPanel = 'menu', menuSaid = '';
    let activityTab = 'all', activity = null, activityMore = false, activityTurn = 0;
    let archive = null, archiveTab = 'cards', archiveQuery = '', archiveTurn = 0, archiveSearch = 0, confirmDelete = null;
    const chosen = { cards: new Set(), lists: new Set() };
    const settingWords = {
      commenting: ['settingCommenting', { disabled: 'commentingDisabled', members: 'commentingMembers', observers: 'commentingObservers', company: 'commentingCompany', public: 'commentingPublic' }],
      addingMembers: ['settingAddingMembers', { admins: 'addingAdmins', members: 'addingMembers' }],
      companyEditing: ['settingCompanyEditing'],
      showComplete: ['settingShowComplete'],
      covers: ['settingCovers'],
      cardCounts: ['settingCardCounts'],
      cardAging: ['settingCardAging', { off: 'agingOff', fade: 'agingFade', wear: 'agingWear' }],
    };
    const settingValue = (name, value) => typeof value === 'boolean' ? t(value ? 'settingOn' : 'settingOff') : t(settingWords[name]?.[1]?.[value] ?? 'settingOn');

    // The board's name, renamed in place by its Members and Admins.
    const title = document.getElementById('board-name');
    let renamingBoard = false;
    function drawBoardTitle() {
      if (renamingBoard) return;
      const name = board?.name ?? title.textContent;
      if (!canChange) { title.replaceChildren(el('bdi', { text: name })); return; }
      title.replaceChildren(el('button', { type: 'button', class: 'board-name-button', 'aria-label': t('renameBoard', name), onclick: () => {
        renamingBoard = true;
        const input = el('input', { type: 'text', class: 'board-name-input', dir: 'auto', maxlength: '200', value: name, 'aria-label': t('boardName') });
        let done = false;
        const finish = keep => {
          if (done) return;
          done = true;
          renamingBoard = false;
          const named = input.value.replace(/\s+/g, ' ').trim();
          if (keep && named && named !== board.name) {
            const before = board.name;
            board.name = named;
            document.title = named;
            write('PATCH', `boards/${boardId}`, { name: named }).then(made => { if (!made) { board.name = before; document.title = before; drawBoardTitle(); } });
          }
          drawBoardTitle();
          title.querySelector('button')?.focus();
        };
        input.addEventListener('keydown', event => {
          if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); finish(true); }
          else if (event.key === 'Escape') { event.preventDefault(); finish(false); }
        });
        input.addEventListener('blur', () => finish(true));
        title.replaceChildren(input);
        input.focus();
        input.select();
      } }, el('bdi', { text: name })));
    }

    // The star beside its name, and the Boards switcher: the person's boards, their starred ones first.
    const starButton = el('button', { type: 'button', class: 'star-button', id: 'star-button', 'aria-pressed': 'false', onclick: () => toggleStar() });
    const switcherButton = el('button', { type: 'button', class: 'switcher-button', id: 'switcher-button', 'aria-haspopup': 'true', 'aria-expanded': 'false', 'aria-controls': 'switcher', text: t('boardsSwitcher'),
      onclick: () => toggleSwitcher() });
    const switcher = el('div', { class: 'switcher', id: 'switcher', role: 'menu', 'aria-label': t('boardsSwitcher'), hidden: true });
    async function toggleStar() {
      if (!board) return;
      const starred = !board.you.starred;
      board.you.starred = starred;
      drawHead();
      try { await api('PUT', `boards/${boardId}/star`, { starred }); }
      catch (error) { board.you.starred = !starred; drawHead(); say(failedWith(error)); }
    }
    async function toggleSwitcher() {
      const open = switcher.hidden;
      switcher.hidden = !open;
      switcherButton.setAttribute('aria-expanded', String(open));
      if (!open) return;
      switcher.replaceChildren(el('p', { class: 'empty', text: '…' }));
      try {
        const boards = await api('GET', 'boards');
        switcher.replaceChildren(...boards.map(one => el('a', { role: 'menuitem', href: `b/${one.id}`, class: one.starred ? 'starred' : undefined, 'aria-current': one.id === boardId ? 'page' : undefined,
          'aria-label': t(one.starred ? 'openStarredBoard' : 'openBoard', one.name) }, el('bdi', { text: one.name }), one.starred ? el('span', { class: 'star-mark', 'aria-hidden': 'true', text: '★' }) : null)));
        switcher.querySelector('a')?.focus();
      } catch { switcher.replaceChildren(el('p', { class: 'empty', text: t('loadFailed') })); }
    }

    // A board whose Company editing is on is joined unasked by a Member of the Company who reads it.
    const joinButton = el('button', { type: 'button', class: 'join-button primary', id: 'join-button', text: t('joinBoard'), onclick: async () => {
      joinButton.disabled = true;
      try { await api('POST', `boards/${boardId}/join`); location.reload(); }
      catch (error) { joinButton.disabled = false; say(refusal(error)); }
    } });

    const menuButton = el('button', { type: 'button', class: 'board-menu-button', id: 'board-menu-button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-controls': 'board-menu', text: t('boardMenu'),
      onclick: () => { if (menuOpen) closeBoardMenu(); else openBoardMenu('menu'); } });
    const drawer = el('aside', { class: 'board-menu', id: 'board-menu', role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': 'board-menu-title', hidden: true });
    const closedBanner = el('div', { class: 'closed-banner', id: 'closed-banner', role: 'status', hidden: true });
    if (!visiting) {
      boardPage.querySelector('.back')?.after(switcherButton, switcher);
      title.after(starButton);
      tools.append(menuButton);
      boardPage.append(drawer);
    }
    boardPage.querySelector('.board-head').after(closedBanner);

    /** What is drawn from the board's read beside its lists: its name, star, join button, closed banner and open drawer. */
    function drawHead() {
      if (!board) return;
      drawBoardTitle();
      starButton.setAttribute('aria-pressed', String(Boolean(board.you?.starred)));
      starButton.setAttribute('aria-label', t(board.you?.starred ? 'unstarBoard' : 'starBoard'));
      starButton.title = t(board.you?.starred ? 'unstarBoard' : 'starBoard');
      starButton.textContent = board.you?.starred ? '★' : '☆';
      // A Member of the Company acting as a Member by Company editing joins with one press; they need not ask.
      if (!visiting && !me.member && role === 'member' && !closed) { askButton.remove(); if (!joinButton.isConnected) tools.insertBefore(joinButton, menuButton); }
      canvas.dataset.covers = board.settings?.covers === false ? 'off' : 'on';
      canvas.dataset.aging = board.settings?.cardAging ?? 'off';
      closedBanner.hidden = !closed;
      if (closed) closedBanner.replaceChildren(el('p', { text: t('boardClosedSaid') }), isAdmin ? el('div', { class: 'row' },
        el('button', { type: 'button', class: 'primary', id: 'reopen-board', text: t('reopenBoard'), onclick: () => reopen() }),
        el('button', { type: 'button', class: 'danger', id: 'delete-board', text: t('deleteBoard'), onclick: () => openBoardMenu('delete') })) : null);
      if (menuOpen && ['menu', 'about', 'settings', 'archived'].includes(menuPanel)) drawBoardMenu();
    }

    function openBoardMenu(panelName) {
      menuOpen = true; menuPanel = panelName; menuSaid = ''; confirmDelete = null;
      menuButton.setAttribute('aria-expanded', 'true');
      drawer.hidden = false;
      if (panelName === 'activity') readActivity();
      if (panelName === 'archived') readArchived();
      if (panelName === 'about' && !people) readPeople();
      drawBoardMenu();
      drawer.querySelector('.panel-body input, .panel-body textarea, .board-menu-items button, .panel-body button')?.focus();
    }
    function closeBoardMenu() { menuOpen = false; drawer.hidden = true; menuButton.setAttribute('aria-expanded', 'false'); menuButton.focus(); }
    const showPanel = name => { openBoardMenu(name); };

    function drawBoardMenu() {
      if (!menuOpen || !board) return;
      const active = document.activeElement && drawer.contains(document.activeElement) ? document.activeElement : null;
      const focused = active?.id || null;
      // A field being typed in keeps where its caret was when the panel is drawn again by a change from elsewhere.
      const caret = active && typeof active.selectionStart === 'number' ? [active.selectionStart, active.selectionEnd] : null;
      const titles = { menu: 'boardMenu', about: 'aboutBoard', visibility: 'visibility', settings: 'boardSettings', activity: 'activityTitle', archived: 'archivedItems', copy: 'copyBoard', close: 'closeBoard', delete: 'deleteBoard' };
      const head = el('div', { class: 'panel-head' },
        menuPanel !== 'menu' ? el('button', { type: 'button', class: 'back', id: 'board-menu-back', text: `${rtl ? '›' : '‹'} ${t('back')}`, onclick: () => showPanel('menu') }) : null,
        el('h2', { id: 'board-menu-title', tabindex: '-1', text: t(titles[menuPanel]).replace(/…$/, '') }),
        el('button', { type: 'button', class: 'close', 'aria-label': t('close'), text: '×', onclick: closeBoardMenu }));
      const body = el('div', { class: 'panel-body' });
      ({ menu: drawMenuItems, about: drawAbout, visibility: drawVisibilityPanel, settings: drawSettings, activity: drawActivity, archived: drawArchive, copy: drawCopy, close: drawClose, delete: drawDelete })[menuPanel](body);
      if (menuSaid) body.append(el('p', { class: 'share-said', role: 'status', text: menuSaid }));
      drawer.replaceChildren(head, body);
      if (focused) { const again = document.getElementById(focused); again?.focus(); if (caret && again && typeof again.setSelectionRange === 'function') again.setSelectionRange(...caret); }
    }

    function drawMenuItems(body) {
      const item = (id, text, onclick, extra = {}) => el('button', { type: 'button', id, text, onclick, ...extra });
      const check = (id, text, on, onclick) => el('button', { type: 'button', id, class: 'check', role: 'switch', 'aria-checked': String(on), text, onclick });
      body.append(el('div', { class: 'board-menu-items' },
        item('menu-about', t('aboutBoard'), () => showPanel('about')),
        item('menu-visibility', t('visibilityIs', visibilityWord(visibility)), () => showPanel('visibility')),
        item('menu-settings', t('boardSettings'), () => showPanel('settings')),
        item('menu-activity', t('activityTitle'), () => showPanel('activity')),
        item('menu-archived', t('archivedItems'), () => showPanel('archived')),
        el('hr', { role: 'separator' }),
        check('menu-watch', t('watchBoard'), Boolean(board.you?.watching), () => toggleWatch()),
        check('menu-star', t('starBoard'), Boolean(board.you?.starred), () => toggleStar()),
        makesBoards ? item('menu-copy', t('copyBoard'), () => showPanel('copy')) : null,
        isAdmin && !closed ? item('menu-close', t('closeBoard'), () => showPanel('close')) : null,
        isAdmin && closed ? item('menu-reopen', t('reopenBoard'), () => reopen()) : null));
    }
    async function toggleWatch() {
      const watching = !board.you.watching;
      board.you.watching = watching;
      drawBoardMenu();
      try { await api('PUT', `boards/${boardId}/watch`, { watching }); }
      catch (error) { board.you.watching = !watching; menuSaid = failedWith(error); drawBoardMenu(); }
    }

    // About this board: who made it and when, its Admins, and its description, which its Members and Admins change.
    function drawAbout(body) {
      const admins = people ? people.members.filter(one => one.role === 'admin') : null;
      const when = new Intl.DateTimeFormat(document.documentElement.lang, { dateStyle: 'medium' }).format(new Date(board.madeAt));
      body.append(el('p', { class: 'about-made', text: t('madeBy', board.madeBy?.name ?? '…', when) }),
        el('h3', { text: t('boardAdmins') }),
        admins ? el('ul', { class: 'people about-admins' }, admins.map(one => el('li', {}, el('bdi', { text: one.name })))) : el('p', { class: 'empty', text: '…' }),
        el('h3', { text: t('description') }));
      if (!canChange) { body.append(el('p', { class: 'description', dir: 'auto', text: board.description || t('noDescription') })); return; }
      const text = el('textarea', { id: 'board-description', rows: '6', maxlength: '16384', dir: 'auto', 'aria-label': t('description'), placeholder: t('descriptionPlaceholder') });
      // What is typed and not yet saved stays while the panel is drawn again; a description changed elsewhere shows
      // only in a box not being edited.
      const typed = document.getElementById('board-description');
      const edited = typed && typed.value !== typed.dataset.from;
      text.dataset.from = edited ? typed.dataset.from : board.description ?? '';
      text.value = edited ? typed.value : board.description ?? '';
      body.append(text, el('button', { type: 'button', class: 'primary', id: 'save-description', text: t('save'), onclick: async () => {
        const sent = text.value, description = sent.trim();
        const before = board.description;
        board.description = description;
        const made = await write('PATCH', `boards/${boardId}`, { description });
        menuSaid = made ? t('descriptionSaved') : t('saveFailed');
        // The box there now, which a redraw while this was saved may have put in this one's place, counts what was sent as
        // saved: anything typed after it still shows as not saved.
        const field = document.getElementById('board-description');
        if (!made) board.description = before; else if (field) field.dataset.from = sent;
        drawBoardMenu();
      } }));
    }
    function drawVisibilityPanel(body) {
      if (!isAdmin || closed) { body.append(el('p', { text: visibilityWord(visibility) }), el('p', { class: 'note', text: t(`visibility${visibility[0].toUpperCase()}${visibility.slice(1)}Said`) })); return; }
      body.append(el('div', { role: 'radiogroup', class: 'choices', 'aria-label': t('visibility') }, ['private', 'company', 'public'].map(one => el('button', { type: 'button', role: 'radio', id: `menu-visibility-${one}`,
        'aria-checked': String(one === visibility), disabled: savingVisibility, onclick: async () => { await changeVisibility(one); drawBoardMenu(); } },
      el('strong', { text: visibilityWord(one) }), el('span', { text: t(`visibility${one[0].toUpperCase()}${one.slice(1)}Said`) })))));
    }

    // Settings: everyone who reads the board sees them; its Admins change them, each saved as it is chosen.
    function drawSettings(body) {
      const settings = board.settings;
      const changes = isAdmin && !closed;
      const save = async (name, value) => {
        const before = settings[name];
        settings[name] = value;
        draw();
        const made = await write('PATCH', `boards/${boardId}`, { [name]: value });
        if (!made) { settings[name] = before; draw(); }
        else if (name === 'companyEditing' || name === 'addingMembers') menuSaid = t('settingSaved');
        drawBoardMenu();
      };
      const choices = name => el('fieldset', { class: 'setting', id: `setting-${name}` }, el('legend', { text: t(settingWords[name][0]) }),
        Object.keys(settingWords[name][1]).map(value => el('label', {}, el('input', { type: 'radio', name: `setting-${name}`, value, checked: settings[name] === value, disabled: !changes,
          onchange: () => save(name, value) }), el('span', { text: t(settingWords[name][1][value]) }))));
      const toggle = (name, said) => el('label', { class: 'setting toggle' }, el('input', { type: 'checkbox', id: `setting-${name}`, checked: settings[name], disabled: !changes,
        onchange: event => save(name, event.target.checked) }), el('span', {}, el('strong', { text: t(settingWords[name][0]) }), el('span', { class: 'note', text: t(said) })));
      if (!changes) body.append(el('p', { class: 'note', text: t(closed ? 'boardClosedSaid' : 'settingsAdminsOnly') }));
      body.append(el('h3', { text: t('permissions') }), choices('commenting'), choices('addingMembers'), toggle('companyEditing', 'companyEditingSaid'),
        el('h3', { text: t('cardFronts') }), toggle('showComplete', 'showCompleteSaid'), toggle('covers', 'coversSaid'), toggle('cardCounts', 'cardCountsSaid'), choices('cardAging'));
    }

    // Activity: All, or its Comments alone; newest first, fifty at a time.
    async function readActivity(more = false) {
      const turn = ++activityTurn;
      const before = more && activity?.length ? activity[activity.length - 1].id : null;
      try {
        const read = await api('GET', `boards/${boardId}/activity?${activityTab === 'comments' ? 'only=comments&' : ''}${before ? `before=${before}` : ''}`);
        if (turn !== activityTurn) return;
        activity = more ? [...(activity ?? []), ...read] : read;
        activityMore = read.length === 50;
      } catch { if (turn === activityTurn) menuSaid = t('loadFailed'); }
      if (menuPanel === 'activity') drawBoardMenu();
    }
    const sentenceKeys = {
      'board.created': 'didBoardCreated', 'list.created': 'didListCreated', 'list.renamed': 'didListRenamed', 'list.moved': 'didListMoved', 'list.archived': 'didListArchived',
      'list.restored': 'didListRestored', 'card.created': 'didCardCreated', 'card.moved': 'didCardMoved', 'card.renamed': 'didCardRenamed', 'list.copied': 'didListCopied',
      'list.sorted': 'didListSorted', 'list.colourChanged': 'didListColour', 'list.collapsed': 'didListCollapsed', 'list.expanded': 'didListExpanded', 'list.pinned': 'didListPinned',
      'list.unpinned': 'didListUnpinned', 'list.watched': 'didListWatched', 'list.unwatched': 'didListUnwatched', 'list.limitChanged': 'didListLimit', 'card.archived': 'didCardArchived',
      'board.visibility': 'didBoardVisibility', 'member.added': 'didMemberAdded', 'member.role': 'didMemberRole', 'member.removed': 'didMemberRemoved', 'member.left': 'didMemberLeft',
      'member.joined': 'didMemberJoined', 'link.made': 'didLinkMade', 'link.deleted': 'didLinkDeleted', 'join.asked': 'didJoinAsked', 'join.declined': 'didJoinDeclined',
      'board.renamed': 'didBoardRenamed', 'board.described': 'didBoardDescribed', 'board.setting': 'didBoardSetting', 'board.closed': 'didBoardClosed', 'board.reopened': 'didBoardReopened',
      'board.deleted': 'didBoardDeleted', 'board.watched': 'didBoardWatched', 'board.unwatched': 'didBoardUnwatched', 'card.restored': 'didCardRestored', 'card.deleted': 'didCardDeleted',
      'card.member_added': 'didCardMemberAdded', 'card.member_removed': 'didCardMemberRemoved', 'card.label_added': 'didCardLabelAdded', 'card.label_removed': 'didCardLabelRemoved',
      'label.created': 'didLabelCreated', 'label.changed': 'didLabelChanged', 'label.deleted': 'didLabelDeleted', 'card.start_changed': 'didCardStart',
      'card.due_changed': 'didCardDue', 'card.completed': 'didCardCompleted', 'card.repeat_changed': 'didCardRepeat', 'card.reminder_changed': 'didCardReminder',
      'card.repeated': 'didCardRepeated',
    };
    /** The kinds whose entry's name is a label's, not the Plan card's (#1372). */
    const labelKinds = ['card.label_added', 'card.label_removed', 'label.created', 'label.changed', 'label.deleted'];
    /** One activity entry as a sentence: {0} who, {1} the Plan card, {2} the list, {3} and {4} what changed. */
    function sentenceOf(entry) {
      const before = entry.before ?? {}, after = entry.after ?? {};
      // A list or card moved to another board is named by what its entry recorded.
      const named = labelKinds.includes(entry.kind) ? '…' : after.name ?? before.name ?? '…';
      const card = entry.cardName ?? named, list = entry.listName ?? (entry.card ? '…' : named), subject = entry.subjectName ?? '…';
      let key = sentenceKeys[entry.kind] ?? 'didSomething', detail = '', extra = '';
      if (entry.kind === 'board.created' && after.copiedFrom) key = 'didBoardCopied';
      if (['list.renamed', 'card.renamed', 'board.renamed'].includes(entry.kind)) detail = before.name ?? '';
      else if (entry.kind === 'list.copied') detail = before.name ?? '';
      else if (entry.kind === 'board.visibility') detail = visibilityWord(after.visibility);
      else if (['member.added', 'member.removed', 'join.declined', 'card.member_added', 'card.member_removed'].includes(entry.kind)) detail = subject;
      else if (labelKinds.includes(entry.kind)) { const was = entry.kind === 'card.label_added' || entry.kind === 'label.created' ? after : before; detail = was.colour ? labelText(was) : ''; if (entry.kind === 'label.changed') extra = after.colour ? labelText(after) : ''; }
      else if (entry.kind === 'card.completed' && after.complete === false) key = 'didCardReopened';
      else if (entry.kind === 'member.role') { detail = subject; extra = roleWord(after.role); }
      else if (entry.kind === 'board.setting') { const [name, value] = Object.entries(after)[0] ?? []; detail = name ? t(settingWords[name]?.[0] ?? 'boardSettings') : ''; extra = name ? settingValue(name, value) : ''; }
      const person = entry.person?.name ?? '…';
      return t(key, person, card, list, detail, extra);
    }
    function drawActivity(body) {
      body.append(el('div', { class: 'tabs', role: 'tablist', 'aria-label': t('activityTitle') }, ['all', 'comments'].map(one => el('button', { type: 'button', role: 'tab', id: `activity-${one}`,
        'aria-selected': String(activityTab === one), 'aria-controls': 'activity-list', text: t(one === 'all' ? 'activityAll' : 'activityComments'),
        onclick: () => { if (activityTab === one) return; activityTab = one; activity = null; readActivity(); drawBoardMenu(); document.getElementById(`activity-${one}`)?.focus(); } }))));
      const time = new Intl.DateTimeFormat(document.documentElement.lang, { dateStyle: 'medium', timeStyle: 'short' });
      const list = el('ol', { class: 'activity', id: 'activity-list', role: 'tabpanel', 'aria-labelledby': `activity-${activityTab}` });
      if (!activity) list.append(el('li', { class: 'empty', text: '…' }));
      else if (!activity.length) list.append(el('li', { class: 'empty', text: t(activityTab === 'comments' ? 'noComments' : 'noActivity') }));
      else for (const entry of activity) list.append(el('li', { 'data-kind': entry.kind }, el('p', { dir: 'auto', text: sentenceOf(entry) }), el('time', { datetime: entry.at, text: time.format(new Date(entry.at)) })));
      body.append(list);
      if (activityMore) body.append(el('button', { type: 'button', id: 'activity-more', text: t('loadMore'), onclick: () => readActivity(true) }));
    }

    // Archived items: archived Plan cards or lists, searched by name; each restored, a card deleted for good, or many at once.
    async function readArchived() {
      const turn = ++archiveTurn;
      try {
        const read = await api('GET', `boards/${boardId}/archived${archiveQuery.trim() ? `?q=${encodeURIComponent(archiveQuery)}` : ''}`);
        if (turn !== archiveTurn) return;
        archive = read;
        // What was chosen and is no longer there is no longer chosen.
        for (const id of chosen.cards) if (!read.cards.some(one => one.id === id)) chosen.cards.delete(id);
        for (const id of chosen.lists) if (!board?.archivedLists.some(one => one.id === id)) chosen.lists.delete(id);
      } catch { if (turn === archiveTurn) menuSaid = t('loadFailed'); }
      if (menuPanel === 'archived') drawBoardMenu();
    }
    async function archiveAct(act, cards, lists) {
      menuSaid = ''; confirmDelete = null;
      const made = await write('POST', `boards/${boardId}/archived`, { act, ...(cards.length ? { cards } : {}), ...(lists.length ? { lists } : {}) });
      if (made) {
        for (const id of [...made.cards, ...made.lists]) { chosen.cards.delete(id); chosen.lists.delete(id); }
        menuSaid = made.waiting.length ? t('restoreListFirst') : t(act === 'delete' ? 'deletedCount' : 'restoredCount', made.cards.length + made.lists.length);
        // What came back to the board is read with it.
        if (act === 'restore') refresh();
      } else menuSaid = t('saveFailed');
      await readArchived();
    }
    function drawArchive(body) {
      const search = el('input', { type: 'search', id: 'archive-search', dir: 'auto', value: archiveQuery, placeholder: t('searchArchive'), 'aria-label': t('searchArchive') });
      search.addEventListener('input', () => { archiveQuery = search.value; clearTimeout(archiveSearch); archiveSearch = setTimeout(readArchived, 200); });
      body.append(search, el('div', { class: 'tabs', role: 'tablist', 'aria-label': t('archivedItems') }, ['cards', 'lists'].map(one => el('button', { type: 'button', role: 'tab', id: `archive-${one}`,
        'aria-selected': String(archiveTab === one), 'aria-controls': 'archive-list', text: t(one === 'cards' ? 'archivedCards' : 'archivedLists'),
        onclick: () => { archiveTab = one; confirmDelete = null; drawBoardMenu(); document.getElementById(`archive-${one}`)?.focus(); } }))));
      // The lists are the page's own archived lists, an archive still on its way included, so one is restored at once;
      // the cards, which the page does not hold, are the archive's read.
      const said = archiveQuery.replace(/\s+/g, ' ').trim().toLowerCase();
      const items = archiveTab === 'lists' ? board.archivedLists.filter(list => !said || list.name.toLowerCase().includes(said)) : archive?.cards ?? null;
      const picked = chosen[archiveTab];
      const panel = el('div', { id: 'archive-list', role: 'tabpanel', 'aria-labelledby': `archive-${archiveTab}` });
      if (!items) panel.append(el('p', { class: 'empty', text: '…' }));
      else if (!items.length) panel.append(el('p', { class: 'empty', text: t(archiveQuery.trim() ? 'noArchivedMatch' : archiveTab === 'cards' ? 'noArchivedCards' : 'noArchivedLists') }));
      else {
        if (canChange) {
          const all = el('input', { type: 'checkbox', id: 'archive-all', checked: items.every(one => picked.has(one.id)),
            onchange: event => { for (const one of items) { if (event.target.checked) picked.add(one.id); else picked.delete(one.id); } drawBoardMenu(); } });
          const ids = [...picked];
          const bulk = el('div', { class: 'row bulk' }, el('label', {}, all, el('span', { text: t('selectAll') })),
            ids.length ? el('span', { class: 'note', text: t('chosenCount', ids.length) }) : null,
            ids.length ? el('button', { type: 'button', id: 'restore-chosen', text: t('restoreChosen'), onclick: () => archiveAct('restore', archiveTab === 'cards' ? ids : [], archiveTab === 'lists' ? ids : []) }) : null,
            ids.length && archiveTab === 'cards' ? el('button', { type: 'button', class: 'danger', id: 'delete-chosen', text: t('deleteChosen'), onclick: () => { confirmDelete = ids; drawBoardMenu(); } }) : null);
          panel.append(bulk);
        }
        if (confirmDelete) panel.append(el('div', { class: 'confirm', role: 'alertdialog', 'aria-labelledby': 'confirm-delete-said' },
          el('p', { id: 'confirm-delete-said', text: t('deleteCardsSure', confirmDelete.length) }),
          el('div', { class: 'row' }, el('button', { type: 'button', class: 'danger', id: 'confirm-delete', text: t('deleteForGood'), onclick: () => archiveAct('delete', confirmDelete, []) }),
            el('button', { type: 'button', id: 'cancel-delete', text: t('cancel'), onclick: () => { confirmDelete = null; drawBoardMenu(); } }))));
        panel.append(el('ul', { class: 'archive-items' }, items.map(one => {
          const name = el('span', { class: 'item-name' }, el('bdi', { text: one.name }), archiveTab === 'cards' ? el('span', { class: 'note', text: t(one.listArchived ? 'inArchivedList' : 'inList', one.listName) }) : null);
          const row = el('li', { 'data-archived': one.id }, canChange ? el('input', { type: 'checkbox', 'aria-label': t('chooseItem', one.name), checked: picked.has(one.id),
            onchange: event => { if (event.target.checked) picked.add(one.id); else picked.delete(one.id); drawBoardMenu(); } }) : null, name);
          if (canChange) {
            row.append(el('button', { type: 'button', 'aria-label': t(archiveTab === 'cards' ? 'restoreCard' : 'restoreList', one.name), text: t('restore'),
              onclick: () => { if (archiveTab === 'lists') { chosen.lists.delete(one.id); archiveList(one, false).then(readArchived); drawBoardMenu(); } else archiveAct('restore', [one.id], []); } }));
            if (archiveTab === 'cards') row.append(el('button', { type: 'button', class: 'danger', 'aria-label': t('deleteCard', one.name), text: t('delete'), onclick: () => { confirmDelete = [one.id]; drawBoardMenu(); } }));
          }
          return row;
        })));
      }
      body.append(panel);
    }

    // Copy board: a new board of the Company, by the name and visibility chosen, with its cards or without them.
    function drawCopy(body) {
      const name = el('input', { type: 'text', id: 'copy-board-name', dir: 'auto', maxlength: '200', value: board.name });
      const seen = el('select', { id: 'copy-board-visibility' }, ['company', 'private', 'public'].map(one => el('option', { value: one, text: visibilityWord(one) })));
      const keep = el('input', { type: 'checkbox', id: 'copy-board-cards', checked: true });
      const go = async () => {
        const named = name.value.replace(/\s+/g, ' ').trim();
        if (!named) return name.focus();
        menuSaid = '';
        try { const made = await api('POST', `boards/${boardId}/copy`, { name: named, visibility: seen.value, cards: keep.checked }); location.href = new URL(`b/${made.id}`, document.baseURI).href; }
        catch (error) { menuSaid = failedWith(error); drawBoardMenu(); }
      };
      name.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); go(); } });
      body.append(el('label', { for: 'copy-board-name', text: t('boardName') }), name, el('label', { for: 'copy-board-visibility', text: t('visibility') }), seen,
        el('label', { class: 'toggle' }, keep, el('span', { text: t('keepCards') })), el('p', { class: 'note', text: t('copyBoardSaid') }),
        el('button', { type: 'button', class: 'primary', id: 'copy-board-button', text: t('copyBoardButton'), onclick: go }));
    }
    // Close board, with a word of what it does; a closed board is reopened or deleted for good from its banner or here.
    function drawClose(body) {
      body.append(el('p', { text: t('closeBoardSaid') }), el('button', { type: 'button', class: 'danger', id: 'close-board-button', text: t('closeBoardButton'), onclick: async () => {
        const made = await write('PATCH', `boards/${boardId}`, { closed: true });
        if (made) location.reload(); else { menuSaid = t('saveFailed'); drawBoardMenu(); }
      } }));
    }
    function drawDelete(body) {
      body.append(el('p', { text: t('deleteBoardSaid') }), el('button', { type: 'button', class: 'danger', id: 'delete-board-button', text: t('deleteBoardButton'), onclick: async () => {
        try { await api('DELETE', `boards/${boardId}`); location.href = new URL('./', document.baseURI).href; }
        catch (error) { menuSaid = refusal(error); drawBoardMenu(); }
      } }));
    }
    async function reopen() {
      try { await api('PATCH', `boards/${boardId}`, { closed: false }); location.reload(); }
      catch (error) { say(refusal(error)); }
    }
    /** The board was deleted: it is gone from the page, which says so. */
    function gone() { board = null; canvas.replaceChildren(el('p', { class: 'empty', text: t('boardMissing') })); closeBoardMenu(); }

    // A press outside the drawer or the switcher closes it; Escape too, the drawer's panel first going back to its menu.
    document.addEventListener('pointerdown', event => {
      if (!switcher.hidden && !event.target.closest('.switcher, .switcher-button')) { switcher.hidden = true; switcherButton.setAttribute('aria-expanded', 'false'); }
    });
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (!switcher.hidden) { event.preventDefault(); switcher.hidden = true; switcherButton.setAttribute('aria-expanded', 'false'); switcherButton.focus(); }
      else if (menuOpen && drawer.contains(document.activeElement) && document.activeElement?.tagName !== 'SELECT') {
        event.preventDefault();
        if (confirmDelete) { confirmDelete = null; drawBoardMenu(); }
        else if (menuPanel !== 'menu') { showPanel('menu'); }
        else closeBoardMenu();
      }
    });
    if (closed) say(t('boardClosedSaid'));

    if (!canChange && !closed) say(t('readOnly'));

    // ---------- the board's live socket ----------
    // Opened for this board; once it says hello the board is read, and every change after that comes on it. A socket
    // that went silent past its beats is taken as dropped.
    const live = document.getElementById('live');
    // The person's Role in the Company, as the page was drawn for it (`role` is their role on this board).
    const companyRole = document.body.dataset.role;
    const show = state => { live.dataset.live = state; live.textContent = live.dataset[state] ?? ''; };
    let tries = 0, over = false, silenceAfter = 40000;
    // The board is still shown as it was last read, or read once, so the page is never left empty.
    const stayClosed = () => { over = true; show('closed'); if (!board && !loading) load(); };
    function connect() {
      const url = new URL(`live?board=${encodeURIComponent(boardId)}&page=${pageId}`, document.baseURI);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      const socket = new WebSocket(url.href);
      let silence = 0;
      const heard = () => { clearTimeout(silence); silence = setTimeout(() => socket.close(), silenceAfter); };
      // A socket that never says hello is taken as dropped too, and the board read without it.
      heard();
      socket.addEventListener('message', event => {
        heard();
        let message;
        try { message = JSON.parse(event.data); } catch { return; }
        if (message.kind === 'hello') {
          // Told another Role than the page was drawn for: what the page offers is no longer what the person may do.
          if (message.role !== companyRole) { over = true; socket.close(); return; }
          // Told another role on this board than the page was drawn for (#1370): the same.
          if ('boardRole' in message && (message.boardRole ?? null) !== role) { over = true; socket.close(); return; }
          tries = 0;
          // Two beats missed, and a little more, is a connection gone.
          if (message.beat > 0) silenceAfter = message.beat * 2 + 10000;
          heard();
          show('open');
          refresh();
        } else if (message.kind === 'change') received(message);
      });
      socket.addEventListener('close', () => { clearTimeout(silence); void dropped(); });
    }
    /**
     * The socket closed. The gate closes it when the person's Role, membership or session ends, and then says so when
     * asked who they are (the missing page, or another Role): the page stays as it is, its socket closed. Otherwise it
     * was dropped, and another is opened, at once and then less often while none opens.
     */
    async function dropped() {
      if (over) return stayClosed();
      show('reconnecting');
      if (!board && !loading) load();
      let me = null;
      try { me = await api('GET', 'me'); } catch (error) { if (error.status === 404 || error.status === 403) return stayClosed(); }
      if (me && me.role !== companyRole) return stayClosed();
      // A board deleted meanwhile has no socket to open again.
      if (me) {
        try { await api('GET', `boards/${boardId}/activity?before=1`); } catch (error) {
          if (error.status === 404) { say(t('boardMissing')); return stayClosed(); }
        }
      }
      setTimeout(connect, later(tries++));
    }
    // A visitor to a public board has no socket (lib/plan-board-gate.mjs): the board is read once, as it is.
    if (visiting) { show('off'); load(); } else connect();
  }

  // ---------- keyboard shortcuts ----------
  const shortcuts = document.getElementById('shortcuts');
  const toggle = open => { shortcuts.hidden = !open; if (open) document.getElementById('shortcuts-close').focus(); };
  document.getElementById('shortcuts-close').addEventListener('click', () => toggle(false));
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.target instanceof HTMLElement && event.target.closest('input, textarea, select, [contenteditable]')) return;
    if (event.key === '?') { event.preventDefault(); toggle(shortcuts.hidden); }
    else if (event.key === 'Escape' && !shortcuts.hidden) { event.preventDefault(); toggle(false); }
  });
})();
