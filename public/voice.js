const voiceControl = (() => {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const button = find('#voice');
  const panel = find('#voice-panel');
  const status = find('#voice-status');
  const undo = find('#voice-undo');
  let session;
  let added;

  const speechErrors = {
    'not-allowed': 'Microphone access is blocked. Allow it in Chrome’s site settings, then try again.',
    'service-not-allowed': 'Speech recognition is blocked in this browser.',
    'audio-capture': 'No microphone was found.',
    'no-speech': 'I didn’t hear anything. Try again.',
    network: 'Speech recognition couldn’t connect. Check your internet connection.',
  };

  function say(message) {
    status.textContent = message;
  }

  function finish() {
    session = null;
    button.textContent = 'Voice';
    button.classList.remove('listening');
  }

  function cancel() {
    const current = session;
    finish();
    current?.abort();
  }

  function forget() {
    added = null;
    undo.hidden = true;
  }

  function explain(error, heard, lists, name) {
    if (error === 'title') return heard + ' Say what to add before the list name.';
    if (error === 'long') return 'That card name is over 80 characters. Try a shorter one.';
    if (error === 'ambiguous') return heard + ' More than one list is called “' + name + '”. Rename one and try again.';
    if (error === 'command') return heard + ' Try “add milk to To Do”.';
    if (!lists.length) return 'Add a list to this board first.';
    return heard + ' I couldn’t match a list. This board has: ' + lists.map(list => list.title).join(', ') + '.';
  }

  // Used for requests to Tack, separately from speech recognition errors.
  async function request(work) {
    button.disabled = undo.disabled = true;
    try {
      await work();
    } catch (error) {
      say(error instanceof TypeError ? 'Couldn’t reach Tack. Check the board before trying again.' : error.message);
    } finally {
      button.disabled = undo.disabled = false;
    }
  }

  function run(transcripts) {
    return request(async () => {
      const lists = await api(collection);
      const results = transcripts.map(text => voiceCommand.parse(text, lists));
      // Chrome's first guess wins unless only a later one is a valid command.
      const result = results.find(item => !item.error) || results[0];
      if (result.error) return say(explain(result.error, 'Heard “' + transcripts[0] + '”.', lists, result.name));
      const card = await api(collection + '/' + result.list.id + '/cards', 'POST', { title: result.title });
      added = card;
      undo.hidden = false;
      say('Added “' + card.title + '” to ' + result.list.title + '.' +
        (taskTools.isFiltered() ? ' Your filters may be hiding it.' : ''));
      refreshBoard();
    });
  }

  button.onclick = () => {
    if (session) {
      cancel();
      return say('Canceled.');
    }
    forget();
    const recognition = new Recognition();
    session = recognition;
    recognition.lang = 'en-US';
    recognition.interimResults = true;
    recognition.maxAlternatives = 5;
    // A canceled session can still deliver events, so ignore all but the current one.
    recognition.onresult = event => {
      if (session !== recognition) return;
      const result = event.results[event.results.length - 1];
      if (!result.isFinal) return say('Listening… ' + result[0].transcript);
      const transcripts = Array.from(result, option => option.transcript.trim());
      cancel();
      run(transcripts);
    };
    recognition.onerror = event => {
      if (session !== recognition) return;
      finish();
      say(speechErrors[event.error] || 'Speech recognition failed. Try again.');
    };
    recognition.onend = () => {
      if (session !== recognition) return;
      finish();
      say(speechErrors['no-speech']);
    };
    button.textContent = 'Stop listening';
    button.classList.add('listening');
    say('Listening…');
    try {
      recognition.start();
    } catch {
      finish();
      say('Speech recognition failed. Try again.');
    }
  };

  undo.onclick = () => request(async () => {
    // Someone may have moved the card since it was added.
    const card = (await api('boards/' + selected + '/cards')).find(item => item.id === added.id);
    if (card) await api(collection + '/' + card.list_id + '/cards/' + card.id, 'DELETE');
    say(card ? 'Removed “' + card.title + '”.' : 'That card is no longer on the board.');
    forget();
    refreshBoard();
    button.focus();
  });

  function show(allowed) {
    const visible = Boolean(Recognition) && allowed;
    button.hidden = panel.hidden = !visible;
    if (!visible) {
      cancel();
      forget();
      say('');
    }
  }

  window.addEventListener('pagehide', () => show(false));

  return { show };
})();
