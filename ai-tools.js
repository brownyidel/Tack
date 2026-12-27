// The only things the AI can do. Each tool acts as the signed-in user through
// board-actions.js; the model never sees the database, SQL or a user id.
const { tool } = require('ai');
const { z } = require('zod');
const { sessionUser } = require('./auth');
const { ActionError, findBoard, createBoard, createList, createCard } = require('./board-actions');
const { boardAudience } = require('./live');
const { visibleBoards } = require('./members');
const { PRIORITIES, active } = require('./tasks');

const LIMITS = { boards: 1, lists: 10, cards: 60 };
const id = z.number().int().positive();
const title = z.string().min(1).max(80);

function createTools({ db, user, session, publish, onSignedOut }) {
  const work = { created: { boards: 0, lists: 0, cards: 0 }, board: null };

  // Every call checks that the session is still valid. The actions then check the board role.
  const guard = run => async input => {
    try {
      if (sessionUser(db, session)?.id !== user) {
        onSignedOut();
        throw new ActionError(401, 'The user signed out.');
      }
      return run(input);
    } catch (error) {
      if (error instanceof ActionError) throw error;
      console.error('AI tool failed:', error);
      throw new Error('Request failed.');
    }
  };

  function create(kind, run) {
    if (work.created[kind] >= LIMITS[kind]) {
      throw new ActionError(429, `The limit is ${LIMITS[kind]} new ${kind} per message.`);
    }
    const { board, result } = run();
    work.created[kind]++;
    work.board = { id: board.id, title: board.title };
    publish?.(new Set(boardAudience(db, board.id)), { type: kind === 'boards' ? 'board' : 'content', board: board.id });
    return result;
  }

  const tools = {
    list_boards: tool({
      description: 'List the boards the user can see, newest first, with their role on each.',
      inputSchema: z.object({}),
      execute: guard(() => db.prepare(visibleBoards + ' ORDER BY b.id DESC LIMIT 100').all({ user })),
    }),
    read_board: tool({
      description: 'Read one board: its lists and up to 200 of its cards.',
      inputSchema: z.object({ board_id: id }),
      execute: guard(({ board_id }) => {
        const board = findBoard(db, user, board_id);
        const lists = db.prepare('SELECT id, title FROM lists WHERE board_id = ? ORDER BY position, id').all(board.id);
        const cards = db.prepare(`
          SELECT c.list_id, c.title, c.due_date FROM cards c JOIN lists l ON l.id = c.list_id
          WHERE l.board_id = ? AND ${active('c')} ORDER BY l.position, l.id, c.position, c.id LIMIT 200
        `).all(board.id);
        return { ...board, lists, cards };
      }),
    }),
    create_board: tool({
      description: 'Create a private board owned by the user. Use the returned id to add lists.',
      inputSchema: z.object({ title }),
      execute: guard(input => create('boards', () => {
        const board = createBoard(db, user, input.title);
        return { board, result: board };
      })),
    }),
    create_list: tool({
      description: 'Add a list to the end of a board the user owns or edits.',
      inputSchema: z.object({ board_id: id, title }),
      execute: guard(input => create('lists', () => {
        const board = findBoard(db, user, input.board_id);
        return { board, result: createList(db, user, board.id, input.title) };
      })),
    }),
    create_card: tool({
      description: 'Add a card to the end of a list.',
      inputSchema: z.object({
        board_id: id,
        list_id: id,
        title,
        description: z.string().max(2000).optional(),
        due_date: z.string().optional().describe('YYYY-MM-DD'),
        priority: z.enum(PRIORITIES).optional(),
        checklist: z.array(z.string().min(1).max(120)).max(30).optional().describe('Steps to tick off'),
      }),
      execute: guard(input => create('cards', () => {
        const board = findBoard(db, user, input.board_id);
        const card = createCard(db, user, board.id, input.list_id, {
          title: input.title,
          description: input.description,
          due_date: input.due_date,
          priority: input.priority,
          checklist: input.checklist?.map(item => ({ title: item, completed: false })),
        });
        return { board, result: { id: card.id, title: card.title } };
      })),
    }),
  };
  return { tools, work };
}

module.exports = { createTools, LIMITS };
