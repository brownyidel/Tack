let connectionId = '';
let liveSocket;
let retryTimer;
let initialLoad;
let retryDelay = 1000;
let refreshTimer;
let pendingRefresh = false;
const liveState = find('#live-state');

function clearBoard() {
  discussion.close();
  dialog.close();
  sharing.close();
  boardChat.reset();
  find('#activity-history').close();
  find('#open-activity').hidden = true;
  membersById.clear();
  grid.replaceChildren();
  taskTools.clearBoard();
  find('h1').textContent = 'Board unavailable';
  document.title = 'Tack';
  find('#role').textContent = '';
  find('#share').hidden = create.hidden = true;
  voiceControl.show(false);
  notice.textContent = 'Board unavailable.';
}

function refreshBoard() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => {
    if (dragging || grid.inert) return refreshBoard();
    if (dialog.open) {
      pendingRefresh = true;
      try {
        if (insideBoard) await api('boards/' + selected);
        find('[role=alert]').textContent = 'The board changed. Close this editor to see updates.';
      } catch (error) {
        if (error.message === 'Board unavailable.') clearBoard();
      }
      return;
    }
    await load();
    if (sharing.open) loadMembers().catch(error => { shareStatus.textContent = error.message; });
  }, 80);
}

dialog.addEventListener('close', () => {
  if (pendingRefresh) refreshBoard();
  pendingRefresh = false;
});

function connectLive() {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(protocol + '//' + location.host + '/live');
  liveSocket = socket;
  socket.onmessage = event => {
    if (socket !== liveSocket) return;
    const change = JSON.parse(event.data);
    if (['chat', 'chat-read', 'typing'].includes(change.type)) return boardChat.receive(change);
    refreshAlerts();
    if (change.type === 'notifications') return;
    if (change.type === 'ready') {
      connectionId = change.id;
      retryDelay = 1000;
      liveState.textContent = 'Live';
      liveState.classList.add('connected');
      if (discussion.open) refreshComments();
      boardChat.reconnected();
      if (initialLoad) {
        clearTimeout(initialLoad);
        initialLoad = null;
        load();
      } else {
        refreshBoard();
      }
      return;
    }
    if (!insideBoard) {
      if (['inbox', 'membership', 'board', 'removed', 'content'].includes(change.type)) refreshBoard();
      return;
    }
    if (String(change.board) !== selected) return;
    if (change.type === 'removed') return clearBoard();
    if (find('#activity-history').open) refreshActivity();
    if (change.type === 'attachments') {
      if (dialog.open && target?.id === change.card) refreshAttachments();
      return;
    }
    if (change.type === 'comments') {
      if (discussion.open && target?.id === change.card) refreshComments();
      return;
    }
    refreshBoard();
  };
  socket.onclose = async event => {
    if (socket !== liveSocket) return;
    connectionId = '';
    liveState.classList.remove('connected');
    liveState.textContent = 'Reconnecting';
    if (event.code === 4001) return location.replace('/login');
    try {
      const response = await fetch('/api/me');
      if (response.status === 401) return location.replace('/login');
    } catch {
      // The server may still be offline.
    }
    if (socket !== liveSocket) return;
    retryTimer = setTimeout(connectLive, retryDelay);
    retryDelay = Math.min(15000, retryDelay * 2);
  };
}

window.addEventListener('pageshow', () => {
  // Subscribe before rendering so the first interaction isn't interrupted by a second render.
  initialLoad = setTimeout(() => {
    initialLoad = null;
    load();
  }, 1200);
  connectLive();
});
window.addEventListener('pagehide', () => {
  clearTimeout(initialLoad);
  clearTimeout(retryTimer);
  clearTimeout(refreshTimer);
  const socket = liveSocket;
  liveSocket = null;
  connectionId = '';
  socket?.close();
});
