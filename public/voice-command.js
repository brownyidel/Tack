// Turns "add milk to To Do" into a card title and one of the board's lists.
// Kept free of browser code so Node can test it.
const voiceCommand = (() => {
  // "To Do", "to-do" and "todo" should all compare equal.
  const key = text => text.toLowerCase().replaceAll('&', 'and').replace(/[^\p{L}\p{N}]/gu, '');

  function matchList(words, lists) {
    // Starting from the left finds the longest list name that ends the sentence.
    for (let start = 0; start < words.length; start++) {
      const spoken = key(words.slice(start).join(' '));
      const matches = spoken ? lists.filter(list => key(list.title) === spoken) : [];
      if (!matches.length) continue;
      const before = words.slice(0, start);
      if (/^to the$/i.test(before.slice(-2).join(' '))) before.pop();
      if (before.at(-1)?.toLowerCase() === 'to') before.pop();
      // Chrome often hears "to To Do" as a single "to do".
      else if (words[start].toLowerCase() !== 'to' && spoken !== 'todo') continue;
      return { title: before.join(' '), matches };
    }
  }

  function parse(transcript, lists) {
    const command = transcript.trim().replace(/[.!?]+$/, '').match(/^(?:please\s+)?add(?:\s+(.*))?$/i);
    if (!command) return { error: 'command' };
    const words = (command[1] || '').split(/\s+/).filter(Boolean);
    let found = matchList(words, lists);
    // Also accept "add milk to the Doing list".
    if (!found && words.at(-1)?.toLowerCase() === 'list') found = matchList(words.slice(0, -1), lists);
    if (!found) return { error: 'list' };
    if (!found.title) return { error: 'title' };
    if (found.matches.length > 1) return { error: 'ambiguous', name: found.matches[0].title };
    if (found.title.length > 80) return { error: 'long' };
    return { title: found.title, list: found.matches[0] };
  }

  return { parse };
})();

if (typeof module !== 'undefined') module.exports = voiceCommand;
