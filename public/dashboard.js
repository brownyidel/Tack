const find = selector => document.querySelector(selector);
const grid = find('#grid');
const create = find('#create');
const dialog = find('dialog');
const input = find('dialog input');
const save = find('#save');
const description = find('#description');
const due = find('#due');
find('#clear-date').onclick = () => { due.value = ''; };
const notice = find('#notice');
const selected = new URLSearchParams(location.search).get('board');
const insideBoard = selected !== null;
const collection = insideBoard ? 'boards/' + selected + '/lists' : 'boards';
const kind = insideBoard ? 'list' : 'board';
let readOnly = false;
let membersById = new Map();
let boardLists = [];

function showPeople(ids) {
  const people = find('#people');
  people.replaceChildren();
  for (const member of membersById.values()) {
    if (readOnly && !ids.includes(member.id)) continue;
    const label = document.createElement('label');
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.value = member.id;
    check.checked = ids.includes(member.id);
    const role = document.createElement('small');
    role.textContent = member.role;
    label.append(check, member.email, role);
    people.append(label);
  }
  if (!people.children.length) people.textContent = 'Unassigned';
}
let operation;
let target;
let cardList;

async function api(path, method = 'GET', title) {
  const response = await fetch('/api/' + path, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Tack-Connection': connectionId },
    body: title === undefined ? undefined : JSON.stringify(typeof title === 'string' ? { title } : title),
  });
  if (response.status === 401) {
    location.replace('/login');
    throw new Error('Please sign in again.');
  }
  if (response.ok && method !== 'GET' && path.startsWith('boards/')) refreshAlerts();
  if (response.status === 204) return;
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

function edit(action, item, listId) {
  cardList = listId;
  const type = listId ? 'card' : kind;
  operation = action;
  target = item;
  find('#open-comments').hidden = !listId || action !== 'Edit';
  const deleting = action === 'Delete';
  find('#action').textContent = action + ' ' + type;
  find('#field-name').textContent = listId ? 'Card title' : insideBoard ? 'List name' : 'Board name';
  input.value = item?.title || '';
  find('#assignments').hidden = !listId || deleting;
  if (listId && !deleting) showPeople(item?.assignees || []);
  find('#date-field').hidden = !listId || deleting;
  due.value = item?.due_date || '';
  taskTools.editCard(action, item, listId, deleting);
  find('#labels').hidden = !listId || deleting;
  labelRows.replaceChildren();
  items.replaceChildren();
  find('#checklist').hidden = !listId || deleting;
  if (!deleting) item?.checklist?.forEach(addItemRow);
  updateCount();
  addLabel.disabled = false;
  if (!deleting) item?.labels?.forEach(addLabelRow);
  description.parentElement.hidden = !listId || deleting;
  description.value = item?.description || '';
  input.disabled = deleting;
  input.parentElement.hidden = deleting;
  const contents = listId ? '' : insideBoard ? ' and all its cards' : ' and all its lists and cards';
  find('#warning').textContent = deleting
    ? 'Permanently delete “' + item.title + '”' + contents + '?' : '';
  find('[role=alert]').textContent = '';
  save.textContent = action === 'Edit' ? 'Save' : action;
  dialog.classList.toggle('confirm-delete', deleting);
  for (const control of dialog.querySelectorAll('.editor-body input, textarea, select, .editor-body button')) {
    if (readOnly) control.disabled = true;
  }
  if (readOnly) {
    find('#action').textContent = 'View card';
    find('#cancel').textContent = 'Close';
    save.hidden = true;
  }
  dialog.showModal();
  showAttachmentSection(listId && action === 'Edit' ? item : null);
  find('.editor-body').scrollTop = 0;
  if (!deleting && !readOnly) input.select();
}

create.onclick = () => edit('Create');
find('#cancel').onclick = () => dialog.close();
dialog.oncancel = event => { if (save.disabled) event.preventDefault(); };
find('dialog form').onsubmit = async event => {
  event.preventDefault();
  save.disabled = find('#cancel').disabled = true;
  try {
    const path = cardList ? collection + '/' + cardList + '/cards' : collection;
    const fields = { title: input.value };
    if (cardList) {
      fields.assignees = [...find('#people').querySelectorAll(':checked')].map(box => Number(box.value));
      fields.description = description.value;
      fields.priority = taskTools.priority();
      fields.repeat = taskTools.repeat();
      fields.due_date = due.value || null;
      fields.checklist = [...items.children].map(row => ({
        title: row.querySelector('input[type=text]').value.trim(),
        completed: row.querySelector('input[type=checkbox]').checked,
      }));
      fields.labels = [...labelRows.children].map(row => ({
        name: row.querySelector('input').value.trim(),
        color: row.querySelector('select').value,
      }));
    }
    if (operation === 'Create') await api(path, 'POST', fields);
    if (operation === 'Rename' || operation === 'Edit') await api(path + '/' + target.id, 'PATCH', fields);
    if (operation === 'Delete') await api(path + '/' + target.id, 'DELETE');
    dialog.close();
    await load();
  } catch (error) {
    find('[role=alert]').textContent = error.message;
  } finally {
    save.disabled = find('#cancel').disabled = false;
  }
};

function showCards(column, listId, cards) {
  const stack = document.createElement('div');
  stack.className = 'stack';
  if (!readOnly && !taskTools.isFiltered()) enableDrop(column, stack, listId);
  for (const card of cards) {
    const row = document.createElement('div');
    const title = document.createElement('button');
    title.textContent = card.title;
    const priority = taskTools.priorityBadge(card.priority);
    if (priority) title.append(priority);
    const repeat = taskTools.repeatBadge(card.repeat);
    if (repeat) title.append(repeat);
    if (card.description.trim()) {
      const preview = document.createElement('span');
      preview.className = 'description-preview';
      preview.textContent = card.description;
      title.append(preview);
    }
    if (card.due_date) {
      const badge = document.createElement('time');
      badge.dateTime = card.due_date;
      updateBadge(badge);
      title.append(badge);
    }
    if (card.labels.length) {
      const tags = document.createElement('span');
      tags.className = 'tags';
      for (const label of card.labels) {
        const tag = document.createElement('span');
        tag.textContent = label.name;
        tag.dataset.color = label.color;
        tags.append(tag);
      }
      title.append(tags);
    }
    if (card.checklist.length) {
      const done = card.checklist.filter(item => item.completed).length;
      const total = card.checklist.length;
      const summary = document.createElement('span');
      summary.className = 'completion';
      summary.textContent = done + ' of ' + total + ' done';
      const bar = document.createElement('progress');
      bar.max = total;
      bar.value = done;
      bar.setAttribute('aria-label', 'Checklist progress');
      summary.append(bar);
      title.append(summary);
    }
    if (card.assignees.length) {
      const names = document.createElement('span');
      names.className = 'assigned';
      names.textContent = 'Assigned to ' + card.assignees.map(id => membersById.get(id)?.email || 'Member').join(', ');
      title.append(names);
    }
    title.onclick = () => edit('Edit', card, listId);
    const remove = document.createElement('button');
    remove.textContent = '×';
    remove.setAttribute('aria-label', 'Delete card ' + card.title);
    remove.title = 'Delete card';
    remove.onclick = () => edit('Delete', card, listId);
    row.append(title, remove);
    if (readOnly) {
      remove.remove();
      title.title = 'View card';
    } else if (!taskTools.isFiltered()) {
      enableMove(row, card);
    }
    stack.append(row);
  }
  const add = document.createElement('button');
  add.textContent = '+ Add card';
  add.className = 'add-card';
  add.onclick = () => edit('Create', null, listId);
  column.append(stack);
  if (!readOnly) column.append(add);
}

const search = find('#search');
function filterBoards() {
  const query = search.value.trim().toLowerCase();
  let count = 0;
  for (const board of grid.children) {
    board.hidden = !board.querySelector('h2').textContent.toLowerCase().includes(query);
    if (!board.hidden) count++;
  }
  find('#board-count').textContent = count + (count === 1 ? ' board' : ' boards');
  notice.textContent = count ? '' : query ? 'No matching boards.' : 'Create your first board to get started.';
}
search.oninput = filterBoards;

function tile(item, cards) {
  const card = find('#tile').content.cloneNode(true);
  const link = card.querySelector('a');
  if (insideBoard) {
    const count = card.querySelector('small');
    count.textContent = cards.length;
    count.title = cards.length === 1 ? '1 card' : cards.length + ' cards';
    link.replaceWith(item.title);
    showCards(card.querySelector("article"), item.id, cards);
  } else {
    card.querySelector('small').textContent = item.role === 'owner' ? 'Owner' : item.role;
    const tile = card.querySelector('article');
    tile.dataset.cover = item.id % 5;
    tile.dataset.board = item.id;
    const cover = document.createElement('div');
    cover.className = 'cover';
    cover.append(card.querySelector('small'));
    tile.prepend(cover);
    const totals = document.createElement('span');
    totals.className = 'totals';
    totals.textContent = item.list_count + (item.list_count === 1 ? ' list' : ' lists') +
      '  ·  ' + item.card_count + (item.card_count === 1 ? ' card' : ' cards');
    tile.querySelector('h2').after(totals);
    link.href = '/dashboard?board=' + item.id;
    link.textContent = item.title;
  }
  card.querySelector('.rename').onclick = () => edit('Rename', item);
  card.querySelector('.delete').onclick = () => edit('Delete', item);
  if (readOnly || (!insideBoard && item.role !== 'owner')) {
    card.querySelector('.rename').remove();
    card.querySelector('.delete').remove();
  }
  grid.append(card);
}

let renderQueue = Promise.resolve();
function load() {
  renderQueue = renderQueue.then(renderBoard, renderBoard);
  return renderQueue;
}

async function renderBoard() {
  const scroll = grid.scrollLeft;
  create.textContent = insideBoard ? '+ Add list' : '+ New board';
  grid.classList.toggle('columns', insideBoard);
  find('#back').hidden = !insideBoard;
  if (!grid.children.length) notice.textContent = 'Loading…';
  try {
    await renderAccountIdentity((await api('me')).email);
    if (insideBoard) {
      if (!/^[1-9]\d*$/.test(selected)) throw new Error('Board unavailable.');
      const board = await api('boards/' + selected);
      find('h1').textContent = board.title;
      document.title = board.title + ' · Tack';
      const members = await api('boards/' + selected + '/roster');
      membersById = new Map(members.map(member => [member.id, member]));
      readOnly = board.role === 'viewer';
      find('#role').textContent = board.role;
      find('#share').hidden = board.role !== 'owner';
      find('#open-activity').hidden = false;
      create.hidden = readOnly;
      voiceControl.show(!readOnly);
    } else {
      await loadInvitations();
    }
    const items = await api(collection);
    boardLists = insideBoard ? items : [];
    const cards = insideBoard ? await api('boards/' + selected + '/cards') : [];
    const groups = Map.groupBy(taskTools.filterBoard(cards), card => card.list_id);
    grid.replaceChildren();
    items.forEach(item => tile(item, groups.get(item.id) || []));
    notice.textContent = items.length ? '' : readOnly ? 'No lists yet.' : 'Create your first ' + kind + ' to get started.';
    if (!insideBoard) {
      if (operation === 'Create' || operation === 'Rename') search.value = '';
      find('#finder').hidden = !items.length;
      filterBoards();
    }
    create.disabled = false;
    if (insideBoard) grid.scrollLeft = operation === 'Create' && !cardList ? grid.scrollWidth : scroll;
    if (!dialog.open) operation = null;
    if (insideBoard) openLinkedCard(cards);
    taskTools.afterRender();
    boardChat.afterRender();
  } catch (error) {
    if (error.message === 'Board unavailable.') clearBoard();
    notice.textContent = error.message;
  }
}

window.addEventListener('pagehide', () => {
  boardChat.reset();
  dialog.close();
  membersById.clear();
  find('#people').replaceChildren();
  find('#discussion').close();
  find('#sharing').close();
  find('#activity-history').close();
  find('#open-activity').hidden = true;
  find('#requests').replaceChildren();
  find('#members').replaceChildren();
  find('#inbox').hidden = true;
  find('#share').hidden = true;
  input.value = '';
  description.value = '';
  due.value = '';
  labelRows.replaceChildren();
  items.replaceChildren();
  find('#warning').textContent = '';
  grid.replaceChildren();
  find('#identity').textContent = '';
  find('h1').textContent = 'My boards';
  create.disabled = true;
});

let dragging;
const marker = document.createElement('div');
marker.className = 'drop-marker';

function finishDrag() {
  marker.remove();
  dragging?.classList.remove('dragging');
  dragging = null;
}

async function moveCard(row, stack, before) {
  const id = row.dataset.card;
  const source = row.parentElement.dataset.list;
  const destination = Number(stack.dataset.list);
  const path = collection + '/' + source + '/cards/' + id + '/move';
  grid.inert = true;
  try {
    await api(path, 'POST', { destination, before: before ? Number(before.dataset.card) : null });
    await load();
  } catch (error) {
    notice.textContent = error.message;
  } finally {
    grid.inert = false;
    grid.querySelector('[data-card="' + id + '"] button')?.focus();
  }
}

function enableDrop(column, stack, listId) {
  stack.dataset.list = listId;
  column.ondragover = event => {
    if (!dragging) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const before = [...stack.querySelectorAll('[data-card]')].find(row => {
      const box = row.getBoundingClientRect();
      return row !== dragging && event.clientY < box.top + box.height / 2;
    });
    stack.insertBefore(marker, before || null);
  };
  column.ondrop = event => {
    if (!dragging || marker.parentElement !== stack) return;
    event.preventDefault();
    const row = dragging;
    const before = marker.nextElementSibling;
    finishDrag();
    moveCard(row, stack, before);
  };
}

function enableMove(row, card) {
  row.dataset.card = card.id;
  row.draggable = true;
  row.ondragstart = event => {
    dragging = row;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', String(card.id));
    row.classList.add('dragging');
  };
  row.ondragend = finishDrag;
  const title = row.firstElementChild;
  title.title = 'Click to edit. Drag or use Alt + arrow keys to move.';
  title.setAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight');
  title.onkeydown = event => {
    if (!event.altKey || !event.key.startsWith('Arrow')) return;
    event.preventDefault();
    const stack = row.parentElement;
    if (event.key === 'ArrowUp' && row.previousElementSibling) {
      moveCard(row, stack, row.previousElementSibling);
    }
    if (event.key === 'ArrowDown' && row.nextElementSibling) {
      moveCard(row, stack, row.nextElementSibling.nextElementSibling);
    }
    const column = stack.parentElement;
    const adjacent = event.key === 'ArrowLeft' ? column.previousElementSibling
      : event.key === 'ArrowRight' ? column.nextElementSibling : null;
    if (adjacent) moveCard(row, adjacent.querySelector('.stack'), null);
  };
}

// Compare calendar days without daylight saving or UTC shifting the selected date.
function updateBadge(badge) {
  const now = new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const date = new Date(badge.dateTime + 'T00:00:00Z');
  const days = (date.getTime() - today) / 86400000;
  const label = date.toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  });
  const state = days < 0 ? 'Overdue' : days === 0 ? 'Due today' : days <= 3 ? 'Due soon' : 'Due';
  badge.dataset.state = state;
  badge.textContent = state + ' · ' + label;
}

function refreshDates() {
  grid.querySelectorAll('time').forEach(updateBadge);
}
setInterval(refreshDates, 60000);
document.addEventListener('visibilitychange', refreshDates);

const labelRows = find('#label-rows');
const addLabel = find('#add-label');
const colors = ['green', 'blue', 'red', 'yellow', 'purple', 'orange'];

function addLabelRow(label) {
  const row = document.createElement('div');
  const name = document.createElement('input');
  name.setAttribute('aria-label', 'Label name');
  name.placeholder = 'Label name';
  name.maxLength = 32;
  name.required = true;
  name.value = label?.name || '';

  const color = document.createElement('select');
  color.setAttribute('aria-label', 'Label color');
  for (const value of colors) color.add(new Option(value, value));
  color.value = label?.color || colors[labelRows.children.length % colors.length];
  color.onchange = () => { color.dataset.color = color.value; };
  color.onchange();

  const remove = document.createElement('button');
  remove.type = 'button';
  remove.textContent = '×';
  remove.setAttribute('aria-label', 'Remove label');
  remove.onclick = () => {
    row.remove();
    addLabel.disabled = false;
    addLabel.focus();
  };
  row.append(name, color, remove);
  labelRows.append(row);
  addLabel.disabled = labelRows.children.length >= 8;
  if (!label) name.focus();
}
addLabel.onclick = () => addLabelRow();

const items = find('#items');
const addItem = find('#add-item');

function updateCount() {
  const total = items.children.length;
  const done = items.querySelectorAll(':checked').length;
  find('#count').textContent = total ? done + ' of ' + total + ' done' : '';
  addItem.disabled = total >= 30;
}

function addItemRow(item) {
  const row = document.createElement('div');
  const check = document.createElement('input');
  check.type = 'checkbox';
  check.checked = item?.completed || false;
  check.onchange = updateCount;
  const text = document.createElement('input');
  text.type = 'text';
  text.value = item?.title || '';
  text.placeholder = 'Checklist item';
  text.setAttribute('aria-label', 'Checklist item');
  text.maxLength = 120;
  text.required = true;
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.textContent = '×';
  remove.onclick = () => {
    row.remove();
    updateCount();
    addItem.focus();
  };
  text.oninput = () => {
    const name = text.value.trim() || 'item';
    check.setAttribute('aria-label', 'Complete ' + name);
    remove.setAttribute('aria-label', 'Remove ' + name);
  };
  text.oninput();
  row.append(check, text, remove);
  items.append(row);
  updateCount();
  if (!item) text.focus();
}
addItem.onclick = () => addItemRow();

function memberLine(text) {
  const row = document.createElement('div');
  row.className = 'member-line';
  const label = document.createElement('span');
  label.textContent = text;
  row.append(label);
  return row;
}

function actionButton(label, action, status) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.onclick = async () => {
    button.disabled = true;
    try {
      await action();
    } catch (error) {
      status.textContent = error.message;
      button.disabled = false;
    }
  };
  return button;
}

async function loadInvitations() {
  const invitations = await api('boards/invitations');
  const requests = find('#requests');
  requests.replaceChildren();
  find('#inbox').hidden = !invitations.length;
  for (const invite of invitations) {
    const row = memberLine(invite.inviter + ' invited you to “' + invite.title + '” as ' + invite.role);
    for (const label of ['Accept', 'Decline']) {
      row.append(actionButton(label, async () => {
        await api('boards/invitations/' + invite.id, 'POST', { decision: label.toLowerCase() });
        await load();
      }, notice));
    }
    requests.append(row);
  }
}

const sharing = find('#sharing');
const memberPath = 'boards/' + selected + '/members';
const shareStatus = find('#share-status');

async function loadMembers() {
  const members = await api(memberPath);
  find('#members').replaceChildren();
  for (const member of members) {
    const row = memberLine(member.email + ' · ' + member.role + (member.accepted ? '' : ' · Pending'));
    const label = member.accepted ? 'Remove' : 'Revoke';
    row.append(actionButton(label, async () => {
      if (!confirm(label + ' access for ' + member.email + '?')) return;
      await api(memberPath + '/' + member.id, 'DELETE');
      shareStatus.textContent = member.accepted ? 'Member removed.' : 'Invitation revoked.';
      await loadMembers();
    }, shareStatus));
    find('#members').append(row);
  }
}

find('#share').onclick = async () => {
  find('#sharing form').reset();
  find('#members').replaceChildren();
  shareStatus.textContent = '';
  sharing.showModal();
  try {
    await loadMembers();
  } catch (error) {
    shareStatus.textContent = error.message;
  }
};
find('#close-share').onclick = () => sharing.close();
sharing.onclose = () => { if (!document.hidden) load(); };
find('#sharing form').onsubmit = async event => {
  event.preventDefault();
  find('#invite').disabled = true;
  try {
    const email = find('#invite-email').value.trim();
    await api(memberPath, 'POST', { email, role: find('#access').value });
    shareStatus.textContent = 'Invitation sent to their Tack dashboard.';
    event.target.reset();
    await loadMembers();
  } catch (error) {
    shareStatus.textContent = error.message;
  } finally {
    find('#invite').disabled = false;
  }
};
