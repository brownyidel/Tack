const { test } = require('node:test');
const assert = require('node:assert/strict');
const { nextDate, today, validRepeat } = require('./repeats');

test('next return dates cover weekdays, short months, leap years and year end', () => {
  const cases = [
    ['daily', null, '2026-12-31', '2027-01-01'],
    ['weekly', 0, '2026-12-26', '2026-12-27'],
    ['weekly', 0, '2026-12-27', '2027-01-03'],
    ['weekly', 3, '2026-12-31', '2027-01-06'],
    ['monthly', 31, '2027-01-31', '2027-02-28'],
    ['monthly', 31, '2027-02-28', '2027-03-31'],
    ['monthly', 30, '2028-01-30', '2028-02-29'],
    ['monthly', 15, '2027-01-14', '2027-01-15'],
    ['monthly', 15, '2026-12-15', '2027-01-15'],
  ];
  for (const [frequency, day, after, expected] of cases) {
    assert.equal(nextDate({ frequency, day }, after), expected, `${frequency} ${day} after ${after}`);
  }
});

test('the calendar day follows the time zone', () => {
  const now = new Date('2026-12-27T04:30:00Z');
  assert.equal(today('America/New_York', now), '2026-12-26');
  assert.equal(today('UTC', now), '2026-12-27');
  assert.equal(today('Pacific/Kiritimati', new Date('2026-12-27T10:00:00Z')), '2026-12-28');
});

test('repeat choices are validated', () => {
  const time_zone = 'UTC';
  for (const repeat of [null, { frequency: 'daily', time_zone }, { frequency: 'weekly', day: 0, time_zone },
    { frequency: 'monthly', day: 31, time_zone }]) assert.ok(validRepeat(repeat));
  for (const repeat of ['weekly', [], {}, { frequency: 'yearly', day: 1, time_zone }, { frequency: 'daily', day: 1, time_zone },
    { frequency: 'weekly', day: 7, time_zone }, { frequency: 'weekly', time_zone }, { frequency: 'weekly', day: '0', time_zone },
    { frequency: 'monthly', day: 0, time_zone }, { frequency: 'monthly', day: 32, time_zone },
    { frequency: 'daily' }, { frequency: 'daily', time_zone: 'Mars/Base' }]) assert.equal(validRepeat(repeat), false, JSON.stringify(repeat));
});
