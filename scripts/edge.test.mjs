// The live engine's job is mostly to say no. These cases pin the math and every reason to hold.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyze,
  addSummary,
  devig,
  grade,
  matchEvent,
  model,
  normBooks,
} from '../src/lib/edge.ts';

const NOW = 1_800_000_000_000;
const game = (o = {}) => ({
  state: 'in',
  period: 4,
  clock: 360,
  preSpread: -2.5,
  espnWP: 0.78,
  feedAge: 0,
  players: {},
  home: { score: 98, abbr: 'WSH', name: 'Washington Wizards' },
  away: { score: 95, abbr: 'LAC', name: 'LA Clippers' },
  ...o,
});
const book = (key, h, a, age = 5) => ({
  key,
  title: key,
  markets: [
    {
      key: 'h2h',
      updated: NOW - age * 1000,
      outcomes: [
        { side: 'home', price: h },
        { side: 'away', price: a },
      ],
    },
  ],
});
const others = (age) => [
  book('draftkings', -340, 270, age),
  book('betmgm', -330, 265, age),
  book('pinnacle', -335, 290, age),
];
const run = (mine, g = game(), rest = others()) =>
  analyze({ sport: 'nba', game: g, books: [mine, ...rest], target: 'fanduel', now: NOW }).bets;
const home = (bets) => bets.find((b) => b.side === 'home');

test('de-vig is fair on a pick and shades the longshot', () => {
  assert.ok(Math.abs(devig(-110, -110) - 0.5) < 1e-9);
  assert.ok(devig(-300, 240) > 0.7183);
});
test('a soft price fires at tier 1 when market and model both agree', () => {
  const b = home(run(book('fanduel', -280, 220)));
  assert.equal(b.status, 'fire');
  assert.equal(b.tier, 1);
});
test('a price in line with the market does not fire', () => {
  assert.ok(run(book('fanduel', -350, 270)).every((b) => b.status !== 'fire'));
});
test('it never prices your book against itself', () => {
  assert.equal(home(run(book('fanduel', -280, 220))).books, 3);
});
test('stale price, stale comparison, moved score and thin market never fire', () => {
  const soft = book('fanduel', -280, 220);
  assert.ok(run(book('fanduel', -280, 220, 200)).every((b) => b.status !== 'fire'));
  assert.ok(run(soft, game(), others(200)).every((b) => b.status !== 'fire'));
  assert.equal(home(run(soft, game({ scoreAt: NOW - 1000 }))).status, 'hold');
  assert.equal(home(run(soft, game(), others().slice(0, 2))).status, 'hold');
});
test('an edge that is too good is held as a dead line', () => {
  const b = home(run(book('fanduel', -150, 130)));
  assert.ok(b.holds.some((h) => /dead line/.test(h)));
  assert.notEqual(b.status, 'fire');
});
test('spread cover odds fall as the line gets longer, and pregame has no spread-only model', () => {
  const m = model('nba', game());
  assert.ok(m.cover(-2.5) > m.cover(-3) && m.cover(-3) > m.cover(-3.5));
  assert.equal(model('nba', game({ state: 'pre', espnWP: null })), null);
});
test('neutral-site swaps still land on the right team', () => {
  const ev = {
    commence_time: '2026-12-27T18:00Z',
    home_team: 'Los Angeles Clippers',
    away_team: 'Washington Wizards',
    bookmakers: [
      {
        key: 'x',
        title: 'x',
        markets: [
          {
            key: 'h2h',
            last_update: '2026-12-27T18:00Z',
            outcomes: [
              { name: 'Washington Wizards', price: -200 },
              { name: 'Los Angeles Clippers', price: 170 },
            ],
          },
        ],
      },
    ],
  };
  const hit = matchEvent([ev], { ...game(), date: '2026-12-27T18:00Z' });
  assert.equal(normBooks(ev, hit)[0].markets[0].outcomes[0].side, 'home');
});
test('a score change between polls is remembered', () => {
  const memo = {};
  addSummary('nba', game(), {}, memo, 1);
  const g = addSummary('nba', game({ home: { ...game().home, score: 101 } }), {}, memo, 99);
  assert.equal(g.scoreAt, 99);
});
test('grading handles spreads, pushes and props', () => {
  const g = game({ players: { 'alex sarr': { points: 24 } } });
  assert.equal(grade({ market: 'spreads', side: 'away', point: 3 }, g), 'P');
  assert.equal(grade({ market: 'h2h', side: 'home' }, g), 'W');
  assert.equal(
    grade(
      { prop: true, market: 'player_points', player: 'Alex Sarr', side: 'Over', point: 27.5 },
      g,
    ),
    'L',
  );
  assert.equal(
    grade({ prop: true, market: 'player_points', player: 'Nobody', side: 'Over', point: 1.5 }, g),
    null,
  );
});
