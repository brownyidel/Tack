// Board chat drawer. Live events only signal a change; messages are always
// fetched through the API, which checks access again.
const boardChat = (() => {
  const panel = find('#chat');
  const opener = find('#open-chat');
  const badge = find('#chat-badge');
  const scroller = find('#chat-scroll');
  const list = find('#chat-list');
  const older = find('#chat-older');
  const empty = find('#chat-empty');
  const jump = find('#chat-jump');
  const typingLine = find('#chat-typing');
  const status = find('#chat-status');
  const form = find('#chat-form');
  const draft = find('#chat-message');
  const send = find('#chat-send');
  const picker = find('#chat-picker');
  const path = 'chat/' + selected;
  const mentionPattern = /(^|[\s(,;:])@(?:\[([^\]\r\n]{1,254})\]|([^\s()[\]<>;,!?]{1,254}))/g;

  let version = 0; // Changes on close, so late responses are ignored.
  let messages = new Map();
  let rows = new Map();
  let dayRows = new Map();
  let outbox = [];
  let removed = new Set();
  let synced = 0; // Everything up to this id has been fetched.
  let lastRead = 0;
  let newFrom = null; // Messages after this id sit below the "New messages" line.
  let loaded = false;
  let hasOlder = false;
  let loadingOlder = false;
  let syncing = null;
  let syncAgain = false;
  let canPost = false;
  let unread = 0;
  let unreadRequest = 0;
  let unreadTimer;
  let linked = new URLSearchParams(location.search).get('chat');
  const typists = new Map();
  let typingSentAt = 0;
  let idleTimer;
  let choices = [];
  let choice = 0;

  const divider = document.createElement('li');
  divider.className = 'chat-divider';
  divider.textContent = 'New messages';

  const atBottom = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 48;
  const toBottom = () => { scroller.scrollTop = scroller.scrollHeight; };
  const countText = count => count > 99 ? '99+' : String(count);
  const sorted = () => [...messages.values()].sort((a, b) => a.id - b.id);

  // Rendering

  function writeBody(element, text) {
    let end = 0;
    for (const match of text.matchAll(mentionPattern)) {
      const email = match[2] || match[3].replace(/[.:]+$/, '');
      if (!/^[^\s@]+@[^\s@]+$/.test(email)) continue;
      const start = match.index + match[1].length;
      const mention = document.createElement('span');
      mention.className = 'chat-mention';
      mention.textContent = '@' + email;
      element.append(text.slice(end, start), mention);
      end = start + 1 + (match[2] ? email.length + 2 : email.length);
    }
    element.append(text.slice(end));
  }

  function messageRow(item) {
    const row = document.createElement('li');
    row.className = 'chat-message';
    row.classList.toggle('mine', item.mine);
    row.classList.toggle('mentions-me', !!item.mentions_me);
    const heading = document.createElement('div');
    heading.className = 'chat-author';
    const author = document.createElement('strong');
    author.textContent = item.mine ? 'You' : item.author || 'Deleted account';
    const time = document.createElement('time');
    const date = new Date(item.created_at);
    time.dateTime = item.created_at;
    time.title = date.toLocaleString();
    time.textContent = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    heading.append(author, time);
    const body = document.createElement('p');
    writeBody(body, item.body);
    row.append(heading, body);
    return row;
  }

  function savedRow(item) {
    const row = messageRow(item);
    row.dataset.message = item.id;
    if (item.mine && canPost) {
      const remove = actionButton('Delete', async () => {
        if (!confirm('Delete your message?')) {
          remove.disabled = false;
          return;
        }
        const view = version;
        await api(path + '/messages/' + item.id, 'DELETE');
        if (view === version) forget(item.id);
      }, status);
      remove.className = 'chat-delete';
      remove.setAttribute('aria-label', 'Delete message: ' + item.body.slice(0, 60));
      row.append(remove);
    }
    return row;
  }

  function updateOutboxRow(item) {
    item.row.classList.toggle('failed', !!item.error);
    item.row.querySelector('.chat-delivery')?.remove();
    const delivery = document.createElement('div');
    delivery.className = 'chat-delivery';
    if (!item.error) {
      delivery.textContent = 'Sending…';
    } else {
      const reason = document.createElement('span');
      reason.textContent = 'Not sent. ' + item.error;
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.textContent = 'Retry';
      retry.onclick = () => deliver(item);
      const discard = document.createElement('button');
      discard.type = 'button';
      discard.textContent = 'Discard';
      discard.onclick = () => {
        outbox = outbox.filter(other => other !== item);
        render();
        draft.focus();
      };
      delivery.append(reason, retry, discard);
    }
    item.row.append(delivery);
  }

  function dayRow(date) {
    const key = date.toDateString();
    if (!dayRows.has(key)) {
      const row = document.createElement('li');
      row.className = 'chat-day';
      row.textContent = date.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
      dayRows.set(key, row);
    }
    return dayRows.get(key);
  }

  // Keep existing nodes in place so focus, selection and screen readers are undisturbed.
  function render() {
    const wanted = [];
    let previous;
    let divided = false;
    for (const item of [...sorted(), ...outbox]) {
      const date = new Date(item.created_at);
      const newDay = !previous || new Date(previous.created_at).toDateString() !== date.toDateString();
      if (newDay) wanted.push(dayRow(date));
      const startsNew = !divided && newFrom !== null && item.id > newFrom && !item.mine;
      if (startsNew) {
        wanted.push(divider);
        divided = true;
      }
      if (item.id && !rows.has(item.id)) rows.set(item.id, savedRow(item));
      const row = item.id ? rows.get(item.id) : item.row;
      row.classList.toggle('grouped', !newDay && !startsNew && previous.author === item.author &&
        previous.mine === item.mine && date - new Date(previous.created_at) < 5 * 60 * 1000);
      wanted.push(row);
      previous = item;
    }
    const keep = new Set(wanted);
    for (const node of [...list.children]) if (!keep.has(node)) node.remove();
    let next = list.firstChild;
    for (const node of wanted) {
      if (node === next) next = next.nextSibling;
      else list.insertBefore(node, next);
    }
    older.hidden = !hasOlder;
    empty.hidden = !loaded || wanted.length > 0;
    showJump();
  }

  function showJump() {
    jump.hidden = !loaded || atBottom();
    jump.textContent = unread ? 'Jump to latest · ' + countText(unread) + ' new' : 'Jump to latest';
  }

  function add(item) {
    if (removed.has(item.id)) return;
    messages.set(item.id, item);
    if (item.client_id) outbox = outbox.filter(waiting => waiting.client_id !== item.client_id);
    if (item.author) stopTyping(item.author);
  }

  function forget(id) {
    removed.add(id);
    messages.delete(id);
    rows.delete(id);
    render();
  }

  // Loading

  // Load the latest page, or reconcile it with what is already on screen.
  async function loadLatest() {
    const view = version;
    const page = await api(path + '/messages');
    if (view !== version) return;
    const stick = !loaded || atBottom();
    const first = page.messages[0]?.id ?? 0;
    if (!page.more || first > synced) {
      // Either this is the whole chat, or there is a gap before the page.
      messages.clear();
      rows.clear();
      hasOlder = page.more;
    } else {
      const present = new Set(page.messages.map(item => item.id));
      for (const id of messages.keys()) {
        if (id >= first && !present.has(id)) {
          messages.delete(id);
          rows.delete(id);
        }
      }
    }
    if (canPost !== page.can_post) rows.clear();
    canPost = page.can_post;
    form.hidden = !canPost;
    find('#chat-viewer').hidden = canPost;
    lastRead = Math.max(lastRead, page.last_read);
    if (newFrom === null && page.messages.some(item => !item.mine && item.id > lastRead)) newFrom = lastRead;
    page.messages.forEach(add);
    synced = Math.max(synced, page.messages.at(-1)?.id ?? 0);
    const opening = !loaded;
    loaded = true;
    status.textContent = '';
    render();
    if (opening && divider.isConnected) scroller.scrollTop = divider.offsetTop - 12;
    else if (stick) toBottom();
    showJump();
    markRead();
  }

  async function catchUp() {
    if (!loaded) return loadLatest();
    const view = version;
    let more = true;
    while (more) {
      const page = await api(path + '/messages?after=' + synced);
      if (view !== version) return;
      const stick = atBottom();
      if (newFrom === null && !(stick && reading()) && page.messages.some(item => !item.mine)) newFrom = lastRead;
      page.messages.forEach(add);
      synced = Math.max(synced, page.messages.at(-1)?.id ?? 0);
      more = page.more;
      render();
      if (stick) toBottom();
      showJump();
    }
    markRead();
  }

  // Run one sync at a time. A signal that arrives meanwhile causes one more pass.
  function sync(full = false) {
    if (panel.hidden) return Promise.resolve();
    if (syncing) {
      syncAgain = syncAgain === 'full' || full ? 'full' : 'new';
      return syncing;
    }
    const view = version;
    syncing = (full ? loadLatest() : catchUp()).catch(error => {
      if (view === version) status.textContent = error.message;
    }).finally(() => {
      syncing = null;
      const again = syncAgain;
      syncAgain = false;
      if (again) return sync(again === 'full');
    });
    return syncing;
  }

  async function loadOlder() {
    if (!hasOlder || loadingOlder || !loaded) return;
    const view = version;
    loadingOlder = older.disabled = true;
    try {
      const page = await api(path + '/messages?before=' + Math.min(...messages.keys()));
      if (view !== version) return;
      page.messages.forEach(add);
      hasOlder = page.more;
      const fromBottom = scroller.scrollHeight - scroller.scrollTop;
      render();
      scroller.scrollTop = scroller.scrollHeight - fromBottom;
    } catch (error) {
      if (view === version) status.textContent = error.message;
    } finally {
      if (view === version) loadingOlder = older.disabled = false;
    }
  }

  // Unread counts

  const reading = () => !panel.hidden && document.visibilityState === 'visible';

  async function markRead() {
    if (!loaded || !reading() || !atBottom() || synced <= lastRead) return;
    const view = version;
    const previous = lastRead;
    lastRead = synced;
    try {
      await api(path + '/read', 'POST', { last: synced });
      refreshUnread();
      refreshAlerts();
    } catch {
      // Try again on the next scroll or message.
      if (view === version) lastRead = previous;
    }
  }

  function refreshUnread() {
    clearTimeout(unreadTimer);
    unreadTimer = setTimeout(async () => {
      const request = ++unreadRequest;
      let boards;
      try {
        boards = await api('chat/unread');
      } catch {
        return; // The next event or reconnect refreshes the count.
      }
      if (request !== unreadRequest) return;
      const counts = new Map(boards.map(item => [String(item.board), item.unread]));
      if (insideBoard) {
        unread = counts.get(selected) || 0;
        badge.hidden = !unread;
        badge.textContent = countText(unread);
        badge.setAttribute('aria-label', unread + ' unread');
        if (loaded) showJump();
        return;
      }
      for (const tile of grid.querySelectorAll('[data-board]')) {
        const count = counts.get(tile.dataset.board) || 0;
        tile.querySelector('.chat-count')?.remove();
        if (!count) continue;
        const label = document.createElement('span');
        label.className = 'chat-count';
        label.textContent = countText(count) + ' unread';
        label.title = 'Unread chat messages';
        tile.querySelector('.cover').append(label);
      }
    }, 100);
  }

  // Typing

  function signalTyping(active) {
    clearTimeout(idleTimer);
    if (active) {
      idleTimer = setTimeout(() => signalTyping(false), 4000);
      if (Date.now() - typingSentAt < 2500) return;
    } else if (!typingSentAt) {
      return;
    }
    typingSentAt = active ? Date.now() : 0;
    if (liveSocket?.readyState === WebSocket.OPEN) {
      liveSocket.send(JSON.stringify({ type: 'typing', board: Number(selected), active }));
    }
  }

  function showTyping() {
    const people = [...typists.keys()];
    typingLine.textContent = !people.length ? '' : people.length === 1 ? people[0] + ' is typing…'
      : people.length === 2 ? people.join(' and ') + ' are typing…' : 'Several people are typing…';
  }

  function stopTyping(person) {
    clearTimeout(typists.get(person));
    if (typists.delete(person)) showTyping();
  }

  function startTyping(person) {
    clearTimeout(typists.get(person));
    typists.set(person, setTimeout(() => stopTyping(person), 5000));
    showTyping();
  }

  function clearTyping() {
    typists.forEach(clearTimeout);
    typists.clear();
    showTyping();
  }

  // Sending

  async function deliver(item) {
    const view = version;
    item.error = '';
    updateOutboxRow(item);
    try {
      const saved = await api(path + '/messages', 'POST', { body: item.body, client_id: item.client_id });
      if (view !== version) return;
      add(saved);
      render();
      toBottom();
      sync(); // Fetch anything others sent just before this message.
    } catch (error) {
      if (view !== version || !outbox.includes(item)) return;
      item.error = error instanceof TypeError ? 'Check your connection.' : error.message;
      updateOutboxRow(item);
      toBottom();
    }
  }

  form.onsubmit = event => {
    event.preventDefault();
    const body = draft.value.trim();
    if (!body || !loaded || !canPost) return;
    const item = {
      body, client_id: crypto.randomUUID(), mine: true, created_at: new Date().toISOString(),
      author: [...messages.values()].find(message => message.mine)?.author,
    };
    item.row = messageRow(item);
    outbox.push(item);
    draft.value = '';
    draftChanged();
    signalTyping(false);
    render();
    toBottom();
    deliver(item);
    draft.focus();
  };

  // Mentions

  function closePicker() {
    choices = [];
    picker.hidden = true;
    picker.replaceChildren();
    draft.removeAttribute('aria-activedescendant');
  }

  function mentionQuery() {
    if (draft.selectionStart !== draft.selectionEnd) return null;
    const match = /(?:^|[\s(,;:])@\[?([^\s[\]]*)$/.exec(draft.value.slice(0, draft.selectionStart));
    return match && match[1].toLowerCase();
  }

  function highlightChoice(index) {
    choice = (index + choices.length) % choices.length;
    [...picker.children].forEach((option, i) => option.setAttribute('aria-selected', String(i === choice)));
    draft.setAttribute('aria-activedescendant', picker.children[choice].id);
    picker.children[choice].scrollIntoView({ block: 'nearest' });
  }

  function updatePicker() {
    const query = mentionQuery();
    const members = [...membersById.values()];
    if (query === null || members.some(member => member.email.toLowerCase() === query)) return closePicker();
    choices = members.filter(member => member.id !== me && member.email.toLowerCase().includes(query))
      .sort((a, b) => b.email.toLowerCase().startsWith(query) - a.email.toLowerCase().startsWith(query))
      .slice(0, 8);
    if (!choices.length) return closePicker();
    picker.replaceChildren(...choices.map((member, index) => {
      const option = document.createElement('li');
      option.id = 'chat-choice-' + index;
      option.setAttribute('role', 'option');
      option.textContent = member.email;
      option.onmousedown = event => {
        event.preventDefault(); // Keep the caret in the message.
        insertMention(member);
      };
      return option;
    }));
    picker.hidden = false;
    highlightChoice(0);
  }

  function insertMention(member) {
    const end = draft.selectionStart;
    const start = draft.value.lastIndexOf('@', end - mentionQuery().length - 1);
    const token = '@[' + member.email + '] ';
    closePicker();
    if (draft.value.length - (end - start) + token.length > draft.maxLength) {
      status.textContent = 'This message is too long to add another mention.';
      return;
    }
    draft.setRangeText(token, start, end, 'end');
    draftChanged();
  }

  let me;
  async function identify() {
    if (me === undefined) me = (await api('me')).id;
  }

  function draftChanged() {
    send.disabled = !draft.value.trim();
    draft.style.height = 'auto';
    draft.style.height = Math.min(draft.scrollHeight + 2, 150) + 'px';
  }

  draft.oninput = () => {
    draftChanged();
    signalTyping(!!draft.value.trim());
    updatePicker();
  };
  draft.onclick = updatePicker;
  draft.onblur = closePicker;
  draft.onkeydown = event => {
    if (event.isComposing) return;
    if (!picker.hidden) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        return highlightChoice(choice + (event.key === 'ArrowDown' ? 1 : -1));
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        return insertMention(choices[choice]);
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        return closePicker();
      }
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      form.requestSubmit();
    }
  };
  draft.onkeyup = event => {
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) updatePicker();
  };

  // Opening and closing

  function place() {
    panel.style.setProperty('--chat-top', find('header').offsetHeight + 'px');
  }

  async function open(target) {
    if (panel.hidden) {
      place();
      panel.hidden = false;
      document.body.classList.add('chat-open');
      opener.setAttribute('aria-expanded', 'true');
      status.textContent = 'Loading messages…';
      identify().catch(() => {});
      const view = version;
      await sync(true);
      if (view !== version) return;
      draftChanged();
      (canPost ? draft : scroller).focus({ preventScroll: true });
    }
    if (target) await showMessage(target);
  }

  async function showMessage(id) {
    const view = version;
    for (let pages = 0; pages < 10 && !messages.has(id) && hasOlder; pages++) {
      await loadOlder();
      if (view !== version) return;
    }
    const row = rows.get(id);
    if (!row) {
      if (loaded) status.textContent = 'That message is no longer available.';
      return;
    }
    row.scrollIntoView({ block: 'center' });
    row.classList.add('linked');
  }

  function close() {
    if (panel.hidden) return;
    signalTyping(false);
    const focused = panel.contains(document.activeElement);
    version++;
    panel.hidden = true;
    document.body.classList.remove('chat-open');
    opener.setAttribute('aria-expanded', 'false');
    closePicker();
    clearTyping();
    messages = new Map();
    rows = new Map();
    dayRows = new Map();
    removed = new Set();
    // Failed messages stay available for the next time the chat opens.
    for (const item of outbox) if (!item.error) {
      item.error = 'Sending was interrupted.';
      updateOutboxRow(item);
    }
    synced = lastRead = 0;
    newFrom = null;
    loaded = hasOlder = loadingOlder = older.disabled = false;
    list.replaceChildren();
    jump.hidden = empty.hidden = true;
    status.textContent = '';
    if (focused) opener.focus();
  }

  // Used when access ends or the page is left: nothing private stays behind.
  function reset() {
    close();
    outbox = [];
    draft.value = '';
    unread = 0;
    unreadRequest++;
    clearTimeout(unreadTimer);
    badge.hidden = opener.hidden = true;
  }

  function receive(change) {
    if (change.type === 'typing') {
      if (panel.hidden || String(change.board) !== selected) return;
      return change.active ? startTyping(change.person) : stopTyping(change.person);
    }
    refreshUnread();
    if (change.type === 'chat-read') refreshAlerts();
    if (panel.hidden || String(change.board) !== selected) return;
    if (change.type === 'chat-read') lastRead = Math.max(lastRead, change.last);
    else if (change.deleted) forget(change.deleted);
    else sync();
  }

  opener.onclick = () => panel.hidden ? open() : close();
  find('#close-chat').onclick = close;
  panel.addEventListener('keydown', event => {
    if (event.key === 'Escape') close();
  });
  older.onclick = loadOlder;
  jump.onclick = () => {
    toBottom();
    markRead();
  };
  scroller.onscroll = () => {
    if (!loaded) return;
    if (scroller.scrollTop < 60) loadOlder();
    showJump();
    markRead();
  };
  document.addEventListener('visibilitychange', () => {
    if (reading()) markRead();
  });
  window.addEventListener('resize', () => {
    if (!panel.hidden) place();
  });

  return {
    receive,
    reset,
    reconnected() {
      clearTyping();
      refreshUnread();
      sync(true);
    },
    afterRender() {
      refreshUnread();
      if (!insideBoard) return;
      opener.hidden = false;
      if (linked === null) return;
      const target = /^\d{1,15}$/.test(linked) ? Number(linked) : null;
      linked = null;
      const url = new URL(location.href);
      url.searchParams.delete('chat');
      history.replaceState(null, '', url);
      open(target);
    },
  };
})();
