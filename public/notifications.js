const bell = find('#bell');
const badge = find('#unread');
const alerts = find('#alerts');
const alertList = find('#alert-list');
const alertMessage = find('#alert-message');
const readAll = find('#read-all');
let alertVersion = 0;
let linkedCard = new URLSearchParams(location.search).get('card');

function openLinkedCard(cards) {
  if (!linkedCard) return;
  const card = cards.find(item => String(item.id) === linkedCard);
  linkedCard = null;
  const url = new URL(location.href);
  url.searchParams.delete('card');
  history.replaceState(null, '', url);
  if (!card) {
    notice.textContent = 'That card is no longer available.';
    return;
  }
  edit('Edit', card, card.list_id);
  if (url.hash === '#comments') find('#open-comments').click();
}

function alertText(item) {
  const actor = item.actor || 'Former member';
  if (item.kind === 'invite') return actor + ' invited you to “' + item.board + '”';
  if (item.kind === 'chat-mention') return actor + ' mentioned you in the “' + item.board + '” chat';
  const verb = item.kind === 'assignment' ? ' assigned you to ' : item.kind === 'mention' ? ' mentioned you on ' : ' commented on ';
  return actor + verb + '“' + item.card + '” in ' + item.board;
}

async function markRead(id) {
  await api('notifications/' + id + '/read', 'PATCH');
  await refreshAlerts();
}

function alertRow(item) {
  const row = document.createElement('li');
  if (item.unread) row.className = 'new-alert';
  const link = document.createElement('a');
  link.href = item.kind === 'invite' ? '/dashboard#inbox'
    : item.kind === 'chat-mention' ? '/dashboard?board=' + item.board_id + '&chat=' + item.id.slice('chat-'.length)
    : '/dashboard?board=' + item.board_id + '&card=' + item.card_id + (['comment', 'mention'].includes(item.kind) ? '#comments' : '');
  link.textContent = alertText(item);
  link.onclick = async event => {
    if (!item.unread || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    try {
      await markRead(item.id);
      location.assign(link.href);
      alerts.hidePopover();
    } catch (error) {
      alertMessage.textContent = error.message;
    }
  };
  const time = document.createElement('time');
  time.dateTime = item.created_at;
  time.textContent = new Date(item.created_at).toLocaleString();
  row.append(link, time);
  if (item.unread) row.append(actionButton('Mark as read', () => markRead(item.id), alertMessage));
  return row;
}

async function refreshAlerts() {
  const version = ++alertVersion;
  try {
    const { unread, items } = await api('notifications');
    if (version !== alertVersion) return;
    badge.hidden = !unread;
    badge.textContent = unread > 99 ? '99+' : String(unread);
    bell.setAttribute('aria-label', 'Notifications, ' + unread + ' unread');
    readAll.disabled = !unread;
    alertMessage.textContent = items.length ? '' : 'No notifications yet.';
    if (alerts.matches(':popover-open')) alertList.replaceChildren(...items.map(alertRow));
  } catch {
    if (version === alertVersion) alertMessage.textContent = 'Could not load notifications. Reopen to retry.';
  }
}

readAll.onclick = async () => {
  try {
    await markRead('all');
  } catch (error) {
    alertMessage.textContent = error.message;
  }
};
alerts.ontoggle = event => {
  if (event.newState === 'open') refreshAlerts();
  else alertList.replaceChildren();
};
window.addEventListener('pageshow', refreshAlerts);
window.addEventListener('pagehide', () => {
  alertVersion++;
  alerts.hidePopover();
  alertList.replaceChildren();
  badge.hidden = true;
});
