// The AI assistant panel. Replies are always inserted as text, never as HTML.
(() => {
  const panel = find('#ai');
  const opener = find('#open-ai');
  const list = find('#ai-list');
  const scroll = find('#ai-scroll');
  const status = find('#ai-status');
  const field = find('#ai-message');
  const send = find('#ai-send');
  const restart = find('#ai-new');
  const storageKey = 'tack.ai';
  const maxTurns = 10;
  let turns = [];
  let user;
  let ready = false;
  let busy = false;

  // The conversation follows this tab from page to page and is dropped if the account changes.
  function store() {
    try { sessionStorage.setItem(storageKey, JSON.stringify({ user, turns })); } catch { /* Storage may be off. */ }
  }
  function restore() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey));
      if (saved?.user === user && Array.isArray(saved.turns)) turns = saved.turns;
    } catch { /* Start with an empty conversation. */ }
  }
  find('header form').addEventListener('submit', () => {
    try { sessionStorage.removeItem(storageKey); } catch { /* Storage may be off. */ }
  });

  function update() {
    field.disabled = !ready;
    send.disabled = !ready || busy || !field.value.trim();
    restart.hidden = busy || !turns.length;
    find('#ai-intro').hidden = turns.length > 0 || busy;
  }

  function show({ role, text, board, incomplete }) {
    const item = document.createElement('li');
    item.className = 'ai-turn ' + role;
    item.classList.toggle('incomplete', !!incomplete);
    const author = document.createElement('strong');
    author.textContent = role === 'user' ? 'You' : 'Assistant';
    const body = document.createElement('p');
    body.textContent = text;
    item.append(author, body);
    if (board && String(board.id) !== selected) {
      const link = document.createElement('a');
      link.href = '/dashboard?board=' + board.id;
      link.textContent = 'Open board: ' + board.title;
      item.append(link);
    }
    list.append(item);
    scroll.scrollTop = scroll.scrollHeight;
    return item;
  }

  async function open() {
    // Board chat uses the same side of the screen, so only one is open at a time.
    if (!find('#chat').hidden) find('#close-chat').click();
    panel.hidden = false;
    opener.setAttribute('aria-expanded', 'true');
    if (!ready) {
      try {
        const [{ enabled }, me] = await Promise.all([api('ai'), api('me')]);
        if (enabled) {
          user = me.id;
          ready = true;
          restore();
          turns.forEach(show);
          status.textContent = '';
        } else {
          status.textContent = 'AI is not set up on this server. Add ANTHROPIC_API_KEY to the .env file and restart Tack.';
        }
      } catch (error) {
        status.textContent = error.message;
      }
      update();
    }
    field.focus();
  }

  function close() {
    panel.hidden = true;
    opener.setAttribute('aria-expanded', 'false');
    opener.focus();
  }

  function localDate() {
    const now = new Date();
    return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(part => String(part).padStart(2, '0')).join('-');
  }

  async function submit() {
    const message = field.value.trim();
    if (!ready || busy || !message) return;
    busy = true;
    field.value = '';
    const question = { role: 'user', text: message };
    const item = show(question);
    status.textContent = 'Working on it. This can take a minute…';
    update();
    try {
      const { reply, board, incomplete } = await api('ai', 'POST', {
        message,
        history: turns.map(({ role, text }) => ({ role, text: text.slice(0, 2000) })),
        board: /^[1-9]\d*$/.test(selected) ? Number(selected) : undefined,
        today: localDate(),
      });
      const answer = { role: 'assistant', text: reply, board, incomplete };
      turns = [...turns, question, answer].slice(-maxTurns);
      store();
      show(answer);
      status.textContent = '';
    } catch (error) {
      item.remove();
      if (!field.value) field.value = message;
      status.textContent = error.message;
    }
    busy = false;
    update();
  }

  opener.onclick = () => panel.hidden ? open() : close();
  find('#open-chat').addEventListener('click', () => {
    panel.hidden = true;
    opener.setAttribute('aria-expanded', 'false');
  });
  find('#close-ai').onclick = close;
  restart.onclick = () => {
    turns = [];
    store();
    list.replaceChildren();
    status.textContent = '';
    update();
    field.focus();
  };
  field.oninput = update;
  field.onkeydown = event => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    submit();
  };
  find('#ai-form').onsubmit = event => {
    event.preventDefault();
    submit();
  };
  panel.onkeydown = event => { if (event.key === 'Escape') close(); };
  update();
})();
