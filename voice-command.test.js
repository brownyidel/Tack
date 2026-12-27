const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parse } = require('./public/voice-command');

const lists = ['To Do', 'Doing', 'Done', 'Not Done', 'R&D'].map((title, id) => ({ id, title }));

function adds(transcript, title, list, available = lists) {
  const result = parse(transcript, available);
  assert.deepEqual([result.title, result.list?.title], [title, list], transcript);
}

test('voice commands find the list however Chrome writes it', () => {
  for (const phrase of ['add milk to To Do', 'Add milk to to-do.', 'add milk to todo', 'add milk to do',
    'add milk todo', 'please add milk to the to do list']) adds(phrase, 'milk', 'To Do');
  adds('add budget to R and D', 'budget', 'R&D');
});

test('voice commands keep "to" inside the title and prefer the longest list name', () => {
  adds('add talk to Sam to Doing', 'talk to Sam', 'Doing');
  adds('add milk to not done', 'milk', 'Not Done');
  adds('add milk to done', 'milk', 'Done');
  adds('add milk to shopping list', 'milk', 'Shopping List', [{ title: 'Shopping List' }]);
  adds('add milk to קניות', 'milk', 'קניות', [{ title: 'קניות' }]);
});

test('voice commands refuse to guess', () => {
  const fails = (transcript, error, available = lists) => assert.equal(parse(transcript, available).error, error, transcript);
  fails('delete milk', 'command');
  fails('address the team to done', 'command');
  fails('add milk to groceries', 'list');
  fails('add get this done', 'list');
  fails('add milk', 'list', [{ title: '🎉' }]);
  fails('add', 'list');
  fails('add to To Do', 'title');
  fails('add milk to done', 'ambiguous', [{ title: 'Done' }, { title: 'done!' }]);
  fails('add ' + 'x'.repeat(81) + ' to done', 'long');
});
