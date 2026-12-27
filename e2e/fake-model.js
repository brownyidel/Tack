// A scripted stand-in for the AI model: no key, no network, no cost.
const { MockLanguageModelV4 } = require('ai/test');

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};
let calls = 0;
const say = text => ({
  content: [{ type: 'text', text }], finishReason: { unified: 'stop', raw: undefined }, usage, warnings: [],
});
const use = (...tools) => ({
  content: tools.map(([toolName, input]) => ({
    type: 'tool-call', toolCallId: 'call-' + ++calls, toolName, input: JSON.stringify(input),
  })),
  finishReason: { unified: 'tool-calls', raw: undefined }, usage, warnings: [],
});

// Tool results since the latest user message, one array per step.
function steps(prompt) {
  const start = prompt.findLastIndex(message => message.role === 'user');
  return prompt.slice(start).filter(message => message.role === 'tool')
    .map(message => message.content.map(part => part.output));
}

// Each script entry gets the earlier results and returns the next model response.
function scripted(...script) {
  return new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      const results = steps(prompt);
      return script[results.length](results);
    },
  });
}

const party = [
  () => use(['create_board', { title: 'Birthday party' }]),
  ([[board]]) => use(...['To do', 'Shopping', 'Done'].map(title => ['create_list', { board_id: board.value.id, title }])),
  ([[board], lists]) => use(
    ['create_card', { board_id: board.value.id, list_id: lists[0].value.id, title: 'Send invitations', checklist: ['Write guest list', 'Send'] }],
    ['create_card', { board_id: board.value.id, list_id: lists[0].value.id, title: 'Book a venue', priority: 'high' }],
    ['create_card', { board_id: board.value.id, list_id: lists[1].value.id, title: 'Order the cake', due_date: '2027-01-10' }],
  ),
  () => say('Your birthday party board is ready. <b>Enjoy!</b>'),
];

module.exports = { scripted, party, say, use };
