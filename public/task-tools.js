// Task tools share the dashboard's permission-checked APIs and rendering lifecycle.
const taskTools = (() => {
  const priorities = ['none','low','medium','high','urgent'];
  const titleCase = value => value.charAt(0).toUpperCase() + value.slice(1);
  const section = document.createElement('section');
  section.id = 'task-tools';
  section.className = 'task-tools';
  section.setAttribute('aria-label','Task navigation and filters');
  section.innerHTML = `
    <div class="task-toolbar">
    <nav class="task-nav" aria-label="Workspace views">
      <button type="button" data-task-view="boards">${insideBoard ? 'Board' : 'Boards'}</button>
      <button type="button" data-task-view="mine">My tasks</button>
      <button type="button" data-task-view="all">All cards</button>
      <button type="button" data-task-view="calendar">Calendar</button>
      <button type="button" data-task-view="archive">Archive</button>
    </nav>
    <div class="task-filter-bar" hidden>
      <div class="task-search-wrap">
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 4.4 4.4" stroke-linecap="round"/></svg>
        <input type="search" id="task-search" aria-label="Search cards" placeholder="Search cards…">
      </div>
      <button type="button" id="task-filter-toggle" aria-expanded="false" aria-controls="task-filter-panel">
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/><circle cx="9" cy="7" r="2" fill="var(--surface)"/><circle cx="15" cy="12" r="2" fill="var(--surface)"/><circle cx="9" cy="17" r="2" fill="var(--surface)"/></svg>
        Filters <span id="task-filter-count" hidden></span>
      </button>
      <button type="button" id="task-clear" hidden>Clear filters</button>
    </div>
    </div>
    <div id="task-filter-panel" class="task-filter-panel" hidden>
      <label>Priority<select id="task-priority" aria-label="Filter by priority"><option value="">Any priority</option></select></label>
      <label>Assignee<select id="task-assignee" aria-label="Filter by assignee"><option value="">Anyone</option></select></label>
      <label>Label<select id="task-label" aria-label="Filter by label"><option value="">Any label</option></select></label>
      <label>Due date<select id="task-due" aria-label="Filter by due date">
        <option value="">Any due date</option><option value="overdue">Overdue</option><option value="today">Due today</option>
        <option value="upcoming">Upcoming</option><option value="no-date">No due date</option>
      </select></label>
    </div>
    <p class="task-filter-note" hidden></p>`;
  find('#finder').after(section);
  const pane = document.createElement('section');
  pane.id = 'task-workspace';
  pane.hidden = true;
  pane.setAttribute('aria-label','Task workspace');
  find('#grid').before(pane);
  const priorityField = document.createElement('label');
  priorityField.id = 'priority-field';
  priorityField.hidden = true;
  priorityField.innerHTML = 'Priority <select id="card-priority" aria-label="Priority"></select>';
  find('#date-field').before(priorityField);
  for (const p of priorities) {
    find('#card-priority').add(new Option(p === 'none' ? 'No priority' : titleCase(p),p));
    find('#task-priority').add(new Option(p === 'none' ? 'No priority' : titleCase(p),p));
  }
  const weekdays = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
  const repeatField = document.createElement('fieldset');
  repeatField.id = 'repeat-field';
  repeatField.hidden = true;
  repeatField.innerHTML = `<legend>Repeat</legend>
    <div class="repeat-controls">
      <select id="card-repeat" aria-label="Repeat">
        <option value="">Never</option><option value="daily">Every day</option>
        <option value="weekly">Every week</option><option value="monthly">Every month</option>
      </select>
      <label id="repeat-weekday-field">on <select id="repeat-weekday" aria-label="Repeat weekday"></select></label>
      <label id="repeat-date-field">on day <select id="repeat-date" aria-label="Repeat day of month"></select></label>
    </div>
    <label id="repeat-list-field">Return to list <select id="repeat-list" aria-label="Return to list"></select></label>
    <small id="repeat-hint"></small>`;
  find('#date-field').after(repeatField);
  for (const day of [1,2,3,4,5,6,0]) find('#repeat-weekday').add(new Option(weekdays[day],day));
  for (let day = 1; day <= 31; day++) find('#repeat-date').add(new Option(day,day));
  const repeatSelect = find('#card-repeat');
  const returnText = date => 'Returns ' + new Date(date+'T00:00:00Z').toLocaleDateString('en-US',
    { weekday:'short', month:'short', day:'numeric', timeZone:'UTC' });
  function syncRepeat() {
    const frequency = repeatSelect.value;
    find('#repeat-weekday-field').hidden = frequency !== 'weekly';
    find('#repeat-date-field').hidden = frequency !== 'monthly';
    find('#repeat-list-field').hidden = find('#repeat-hint').hidden = !frequency;
    find('#repeat-hint').textContent = 'The card comes back with its checklist unticked.' +
      (frequency === 'monthly' && Number(find('#repeat-date').value) > 28 ? ' Short months use their last day.' : '');
  }
  repeatSelect.onchange = find('#repeat-date').onchange = syncRepeat;
  function showRepeat(repeat, listId) {
    // Suggest the due date's weekday and day of the month, or today's.
    const start = due.value ? new Date(due.value+'T00:00:00') : new Date();
    repeatSelect.value = repeat?.frequency || '';
    find('#repeat-weekday').value = repeat?.frequency === 'weekly' ? repeat.day : start.getDay();
    find('#repeat-date').value = repeat?.frequency === 'monthly' ? repeat.day : start.getDate();
    find('#repeat-list').replaceChildren(...boardLists.map(list => new Option(list.title,list.id)));
    find('#repeat-list').value = repeat?.list_id ?? listId;
    syncRepeat();
  }
  function repeatValue() {
    const frequency = repeatSelect.value;
    if (!frequency) return null;
    return {
      frequency,
      day: frequency === 'weekly' ? Number(find('#repeat-weekday').value)
        : frequency === 'monthly' ? Number(find('#repeat-date').value) : null,
      list_id: Number(find('#repeat-list').value) || null,
      time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
  }
  function ordinal(day) {
    const suffix = day > 10 && day < 14 ? 'th' : ['th','st','nd','rd'][day % 10] || 'th';
    return day + suffix;
  }
  function repeatBadge(repeat, archived = false) {
    if (!repeat) return null;
    const badge = document.createElement('span'); badge.className = 'task-repeat-badge';
    badge.textContent = archived ? returnText(repeat.next_date) : repeat.frequency === 'daily' ? 'Repeats daily'
      : repeat.frequency === 'weekly' ? 'Repeats ' + weekdays[repeat.day] + 's'
      : 'Repeats monthly on the ' + ordinal(repeat.day);
    badge.title = returnText(repeat.next_date);
    return badge;
  }
  const archiveButton = document.createElement('button');
  archiveButton.type = 'button'; archiveButton.id = 'archive-card'; archiveButton.textContent = 'Archive card'; archiveButton.hidden = true;
  const duplicateButton = document.createElement('button');
  duplicateButton.type = 'button'; duplicateButton.id = 'duplicate-card'; duplicateButton.textContent = 'Duplicate card'; duplicateButton.hidden = true;
  find('#open-comments').before(archiveButton,duplicateButton);
  const duplicateBoard = document.createElement('button');
  duplicateBoard.type = 'button'; duplicateBoard.id = 'duplicate-board'; duplicateBoard.textContent = 'Duplicate board'; duplicateBoard.hidden = true;
  find('#share').before(duplicateBoard);
  const tabs = Array.from(section.querySelectorAll('[data-task-view]'));
  const filters = ['task-search','task-priority','task-assignee','task-label','task-due'].map(id => find('#'+id));
  const filterBar = section.querySelector('.task-filter-bar');
  const filterNote = section.querySelector('.task-filter-note');
  const filterPanel = find('#task-filter-panel');
  const filterToggle = find('#task-filter-toggle');
  const filterCount = find('#task-filter-count');
  const clearButton = find('#task-clear');
  function setFilterPanel(open) {
    filterPanel.hidden = !open;
    filterToggle.setAttribute('aria-expanded', String(open));
  }
  function syncFilterControls() {
    const count = filters.slice(1).filter(control => !!control.value).length;
    filterCount.textContent = count;
    filterCount.hidden = !count;
    filterToggle.classList.toggle('has-filters', count > 0);
    clearButton.hidden = !isFiltered();
  }
  filterToggle.onclick = () => setFilterPanel(filterPanel.hidden);
  section.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !filterPanel.hidden &&
        (filterPanel.contains(event.target) || filterToggle === event.target || filterToggle.contains(event.target))) {
      event.preventDefault(); setFilterPanel(false); filterToggle.focus();
    }
  });
  let view = 'boards';
  let taskData = [];
  let month = new Date(); month = new Date(month.getFullYear(),month.getMonth(),1);
  let loadVersion = 0;
  let timer;
  let linkedRequested = new URLSearchParams(location.search).get('card');

  const dateKey = date => [date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');
  const today = () => dateKey(new Date());
  const isFiltered = () => filters.some(control => !!control.value);
  const clearFilters = () => { filters.forEach(control => { control.value = ''; }); syncFilterControls(); };
  function setOptions(control, options, first) {
    const prev = control.value;
    control.replaceChildren(new Option(first,''),...options.map(([value,text]) => new Option(text,value)));
    if (options.some(([value]) => String(value) === prev)) control.value = prev;
  }
  function updateOptions(cards, roster) {
    const people = new Map();
    if (roster) for (const member of roster.values()) people.set(String(member.id),member.email);
    else for (const card of cards) for (const person of card.assignees || []) people.set(String(person.id),person.email);
    const labels = new Map();
    for (const card of cards) for (const label of card.labels || []) labels.set(label.name.toLowerCase(),label.name);
    setOptions(find('#task-assignee'),[...people].sort((a,b)=>a[1].localeCompare(b[1])), 'Anyone');
    setOptions(find('#task-label'),[...labels].sort((a,b)=>a[1].localeCompare(b[1])),'Any label');
    syncFilterControls();
  }
  function matches(card) {
    const [search,priority,assignee,label,due] = filters.map(control=>control.value);
    const query = search.trim().toLowerCase();
    const terms = [card.title,card.description,card.board,card.list,...(card.labels||[]).map(l=>l.name)].filter(Boolean).join(' ').toLowerCase();
    if (query && !terms.includes(query)) return false;
    if (priority && (card.priority || 'none') !== priority) return false;
    if (assignee && !card.assignees?.some(person=>String(person.id ?? person)===assignee)) return false;
    if (label && !card.labels?.some(l=>l.name.toLowerCase()===label)) return false;
    if (due==='no-date' && card.due_date) return false;
    if (due==='overdue' && (!card.due_date || card.due_date >= today())) return false;
    if (due==='today' && card.due_date !== today()) return false;
    if (due==='upcoming' && (!card.due_date || card.due_date <= today())) return false;
    return true;
  }
  function priorityBadge(priority) {
    if (!priority || priority==='none') return null;
    const badge = document.createElement('span'); badge.className = 'task-priority-badge';
    badge.dataset.priority = priority; badge.textContent = titleCase(priority) + ' priority'; return badge;
  }
  function filterBoard(cards) {
    if (!insideBoard || view !== 'boards') return cards;
    updateOptions(cards,membersById);
    filterNote.hidden = !isFiltered();
    filterNote.textContent = isFiltered() ? 'Clear filters to rearrange cards.' : '';
    return cards.filter(matches);
  }
  function editCard(action,item,listId,deleting) {
    const mode = !!listId && action === 'Edit' && !readOnly;
    priorityField.hidden = !listId || deleting;
    const priority = find('#card-priority');
    priority.value = item?.priority || 'none'; priority.disabled = readOnly;
    repeatField.hidden = !listId || deleting;
    if (listId && !deleting) showRepeat(item?.repeat, listId);
    archiveButton.hidden = duplicateButton.hidden = !mode;
  }
  const savedPath = () => 'boards/' + selected + '/lists/' + cardList + '/cards/' + target.id;
  async function cardAction(suffix, method, body, prompt) {
    if (!confirm(prompt)) return;
    archiveButton.disabled = duplicateButton.disabled = true;
    try { await api(savedPath() + suffix,method,body); dialog.close(); await load(); }
    catch (error) { find('[role=alert]').textContent = error.message; }
    finally { archiveButton.disabled = duplicateButton.disabled = false; }
  }
  archiveButton.onclick = () => cardAction('/archive','PATCH',{ archived:true },'Archive this saved card? ' +
    (target.repeat ? returnText(target.repeat.next_date) + ' because it repeats. To stop that, cancel, set Repeat to Never and save.' : 'You can restore it later.') +
    ' Unsaved edits will be discarded.');
  duplicateButton.onclick = () => cardAction('/duplicate','POST',{},'Duplicate this saved card? The copy includes details, labels and checklist, but not comments, assignments, attachments or the repeat. Unsaved edits will be discarded.');
  duplicateBoard.onclick = async () => {
    if (!confirm('Make a private copy of this board and its active lists and cards? Members, comments, assignments and attachments are not copied.')) return;
    duplicateBoard.disabled = true;
    try { const board=await api('boards/'+selected+'/duplicate','POST',{}); location.assign('/dashboard?board='+board.id); }
    catch(error) { notice.textContent=error.message; duplicateBoard.disabled=false; }
  };
  function linkCard(card) {
    const link=document.createElement('a'); link.href='/dashboard?board='+card.board_id+'&card='+card.id;
    link.textContent=card.title; return link;
  }
  function showList(cards) {
    const heading = document.createElement('div'); heading.className='task-results-heading';
    const label = document.createElement('h2'); label.textContent = ({ mine:'Assigned to me', all:'All cards', archive:'Archived cards' })[view];
    const count = document.createElement('span'); count.textContent=cards.length + (cards.length===1?' card':' cards');
    heading.append(label,count); pane.append(heading);
    if (!cards.length) {
      const empty=document.createElement('p'); empty.className='task-empty'; empty.textContent=isFiltered()?'No matching cards.':view==='archive'?'No archived cards.':view==='mine'?'No cards assigned to you yet.':'Create a card to get started.'; pane.append(empty); return;
    }
    const list=document.createElement('div'); list.className='task-results';
    for (const card of cards) {
      const row=document.createElement('div'); row.className='task-result';
      const main=document.createElement('div'); main.className='task-result-main';
      if (view==='archive') { const name=document.createElement('strong'); name.textContent=card.title; main.append(name); }
      else main.append(linkCard(card));
      const metadata=document.createElement('small'); metadata.textContent=card.board+' · '+card.list; main.append(metadata);
      const tags=document.createElement('div'); tags.className='task-result-tags';
      const priority=priorityBadge(card.priority); if(priority) tags.append(priority);
      const repeat=repeatBadge(card.repeat,view==='archive'); if(repeat) tags.append(repeat);
      if(card.due_date) { const date=document.createElement('time'); date.dateTime=card.due_date; updateBadge(date); tags.append(date); }
      for(const label of card.labels) { const tag=document.createElement('span'); tag.className='task-label-pill'; tag.dataset.color=label.color; tag.textContent=label.name; tags.append(tag); }
      if(card.assignees.length) { const people=document.createElement('small'); people.textContent=card.assignees.map(p=>p.email).join(', '); main.append(people); }
      row.append(main,tags);
      if(view==='archive'&&card.role!=='viewer') {
        const restore=document.createElement('button'); restore.type='button'; restore.textContent='Restore'; restore.setAttribute('aria-label','Restore '+card.title);
        restore.onclick=async()=>{ restore.disabled=true;try { await api('boards/'+card.board_id+'/lists/'+card.list_id+'/cards/'+card.id+'/archive','PATCH',{archived:false}); await load(); } catch(error){ notice.textContent=error.message; restore.disabled=false; } };
        row.append(restore);
      }
      list.append(row);
    }
    pane.append(list);
  }
  let dropDay;
  function markDay(cell) {
    if (dropDay === cell) return;
    dropDay?.classList.remove('drop-day');
    dropDay = cell;
    dropDay?.classList.add('drop-day');
  }
  const monthOf = key => { const [year,number] = key.split('-').map(Number); return new Date(year,number-1,1); };
  const focusCard = card => pane.querySelector('[data-card="'+card.id+'"]')?.focus();
  function showMoved(card) {
    if (view !== 'calendar') return;
    renderExplorer();
    focusCard(card);
  }
  const unsavedDates = new Map();
  let savingDates = false;
  function changeDate(card, date, follow) {
    if (card.due_date === date) return;
    if (!unsavedDates.has(card)) unsavedDates.set(card,{ date:card.due_date, month });
    loadVersion++; // Discard reads that started before this change.
    notice.textContent = '';
    card.due_date = date;
    if (follow) month = monthOf(date);
    showMoved(card);
    if (!savingDates) saveDates();
  }
  // Save in order. Moves made while saving are kept, and only the latest date is sent.
  async function saveDates() {
    savingDates = true;
    let problem = '';
    let last;
    while (unsavedDates.size) {
      const [card,saved] = unsavedDates.entries().next().value;
      const date = card.due_date;
      last = card;
      try {
        if (date !== saved.date) await api('boards/'+card.board_id+'/lists/'+card.list_id+'/cards/'+card.id+'/due-date','PATCH',{ due_date:date });
        saved.date = date;
        if (card.due_date === date) unsavedDates.delete(card);
      } catch (error) {
        problem = error.message;
        card.due_date = saved.date;
        month = saved.month;
        unsavedDates.delete(card);
        showMoved(card);
      }
    }
    savingDates = false;
    if (view === 'calendar') {
      await refreshExplorer(true);
      if (view === 'calendar' && document.activeElement === document.body) focusCard(last);
    }
    if (problem) notice.textContent = problem;
  }
  function enableDateMove(link, card) {
    link.dataset.card = card.id;
    link.draggable = card.role !== 'viewer';
    if (!link.draggable) return;
    link.title += ' (drag or use Alt + arrow keys to change the due date)';
    link.setAttribute('aria-keyshortcuts','Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight');
    link.ondragstart = event => {
      dragging = link;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain',card.title);
      link.classList.add('dragging');
    };
    link.ondragend = () => { markDay(null); finishDrag(); };
    link.onkeydown = event => {
      const days = { ArrowLeft:-1, ArrowRight:1, ArrowUp:-7, ArrowDown:7 }[event.key];
      if (!event.altKey || !days) return;
      event.preventDefault();
      const date = new Date(card.due_date+'T00:00:00Z');
      date.setUTCDate(date.getUTCDate()+days);
      changeDate(card,date.toISOString().slice(0,10),true);
    };
  }
  function enableDateDrop(cell, key, cards) {
    cell.ondragover = event => {
      if (!dragging) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      markDay(cell);
    };
    cell.ondragleave = event => { if (!cell.contains(event.relatedTarget)) markDay(null); };
    cell.ondrop = event => {
      if (!dragging) return;
      event.preventDefault();
      const card = cards.find(item => String(item.id) === dragging.dataset.card);
      markDay(null); finishDrag();
      if (card) changeDate(card,key);
    };
  }
  function showCalendar(cards) {
    const head=document.createElement('div'); head.className='task-results-heading';
    const heading=document.createElement('h2'); heading.textContent=month.toLocaleDateString(undefined,{month:'long',year:'numeric'});
    const controls=document.createElement('div'); controls.className='task-month-controls';
    for (const [label,action] of [['Previous month',()=>month=new Date(month.getFullYear(),month.getMonth()-1,1)],['Today',()=>{const n=new Date();month=new Date(n.getFullYear(),n.getMonth(),1)}],['Next month',()=>month=new Date(month.getFullYear(),month.getMonth()+1,1)]]) {
      const button=document.createElement('button');button.type='button';button.textContent=label==='Previous month'?'‹':label==='Next month'?'›':label;button.setAttribute('aria-label',label);button.onclick=()=>{action();renderExplorer()};controls.append(button);
    }
    head.append(heading,controls);pane.append(head);
    const calendar=document.createElement('div'); calendar.className='task-calendar';calendar.setAttribute('aria-label','Monthly deadline calendar');
    for(const day of ['Mon','Tue','Wed','Thu','Fri','Sat','Sun']){const name=document.createElement('div');name.className='task-weekday';name.textContent=day;calendar.append(name)}
    const start=new Date(month);start.setDate(1-(month.getDay()+6)%7);
    for(let i=0;i<42;i++) {
      const date=new Date(start.getFullYear(),start.getMonth(),start.getDate()+i);
      const key=dateKey(date);const cell=document.createElement('div');cell.className='task-day';cell.setAttribute('aria-label',date.toLocaleDateString());
      if(date.getMonth()!==month.getMonth()) cell.classList.add('outside-month');
      if(key===today()) cell.classList.add('task-today');
      const day=document.createElement('time');day.dateTime=key;day.textContent=date.getDate();cell.append(day);
      for(const card of cards.filter(c=>c.due_date===key)){const link=linkCard(card);link.title=card.title+' · '+card.board;link.dataset.priority=card.priority;enableDateMove(link,card);cell.append(link)}
      enableDateDrop(cell,key,cards);
      calendar.append(cell);
    }
    pane.append(calendar);
  }
  function renderExplorer() {
    pane.replaceChildren(); const found=taskData.filter(matches);
    if(view==='calendar') showCalendar(found); else showList(found);
  }
  async function refreshExplorer(quiet=false) {
    if(dragging || savingDates) return refreshBoard();
    const version=++loadVersion;
    const current=view;
    if(!quiet) pane.textContent='Loading tasks…';
    try {
      const cards=await api('tasks?view='+current);
      if(version!==loadVersion || view!==current) return;
      if(dragging) return refreshBoard();
      taskData=(insideBoard && ['calendar','archive'].includes(current))?cards.filter(card=>String(card.board_id)===selected):cards;
      updateOptions(taskData);renderExplorer();
    } catch(error) { if(version===loadVersion && !quiet) pane.textContent=error.message; }
  }
  function showView(refresh=true) {
    const boardView=view==='boards';
    tabs.forEach(tab=>tab.setAttribute('aria-pressed',String(tab.dataset.taskView===view)));
    filterBar.hidden=boardView&&!insideBoard;
    if(filterBar.hidden) setFilterPanel(false);
    syncFilterControls();
    filterNote.hidden=!boardView || !insideBoard || !isFiltered();
    grid.hidden=!boardView;
    pane.hidden=boardView;
    create.hidden=!boardView||insideBoard&&readOnly;
    find('#share').hidden=!boardView||!insideBoard||find('#role').textContent!=='owner';
    if(!boardView) { find('#finder').hidden=true; notice.textContent=''; if(refresh) refreshExplorer(); }
    else { loadVersion++; taskData=[]; pane.replaceChildren(); }
  }
  tabs.forEach(tab=>{ tab.onclick=()=>{ if(view===tab.dataset.taskView)return; view=tab.dataset.taskView; clearFilters();setFilterPanel(false);showView(false);load(); }; });
  function filterChanged() {
    syncFilterControls();
    clearTimeout(timer);
    if(view==='boards') timer=setTimeout(()=>load(),150);else renderExplorer();
  }
  for(const control of filters) control.addEventListener(control.type==='search'?'input':'change',filterChanged);
  clearButton.onclick=()=>{ clearFilters();filterChanged(); filterToggle.focus(); };
  window.addEventListener('pagehide',()=>{ loadVersion++;taskData=[];pane.replaceChildren();clearTimeout(timer);clearFilters(); });
  async function archivedLink() {
    const requested=linkedRequested; linkedRequested=null;
    if(!insideBoard||!requested||notice.textContent!=='That card is no longer available.') return;
    try {
      const cards=await api('tasks?view=archive');
      if(view==='boards' && !section.hidden && !dialog.open && cards.some(card=>String(card.id)===requested&&String(card.board_id)===selected)) {
        view='archive';clearFilters();setFilterPanel(false);showView();notice.textContent='This card is archived. Restore it to reopen.';
      }
    } catch { /* Preserve the normal unavailable message if access changed. */ }
  }
  function clearBoardTasks() {
    loadVersion++;taskData=[];pane.replaceChildren();pane.hidden=true;section.hidden=true;duplicateBoard.hidden=true;
  }
  showView(false);
  return {
    clearBoard:clearBoardTasks,filterBoard,isFiltered:()=>view==='boards'&&insideBoard&&isFiltered(),editCard,priorityBadge,repeatBadge,repeat:repeatValue,
    priority:()=>find('#card-priority').value,
    afterRender:()=>{ section.hidden=false;duplicateBoard.hidden=!insideBoard||find('#role').textContent!=='owner'||view!=='boards';showView(); if(linkedRequested) archivedLink(); },
  };
})();
