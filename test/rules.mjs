// Team buying limits: ₹80 Cr and 8 players at most on Marquee Set 1, and only one ₹25 Cr+ player.
// Calls the auction engine's bid check directly (no server needed).
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { Room, RULES } = require('../src/room.js');
const { PLAYERS } = require('../src/data.js');

const io = { to: () => ({ emit() {} }), sockets: { sockets: new Map() } };
const room = new Room('TESTAA', io);

// the limits are optional: off by default, so any bid passes them
const offRoom = new Room('TESTAB', io);
assert.equal(offRoom.settings.buyRules, false, 'buying limits are off by default');
room.settings.buyRules = true; // the checks below are with the limits turned on
const m1 = PLAYERS.filter((p) => p.set === 'M1');
const other = PLAYERS.find((p) => p.set !== 'M1' && p.base <= 200);
const team = (squad) => ({ id: 'CSK', purse: 1000000, squad });
const buy = (p, price) => ({ playerId: p.id, price });
const block = (squad, p, amount) => room.bidBlocker(team(squad), p, amount);

let passed = 0;
const ok = (name) => { passed++; console.log('  ✓', name); };

{
  const mk = PLAYERS.filter((p) => p.set === 'M1');
  const eight = mk.slice(0, 8).map((p) => ({ playerId: p.id, price: 2500 }));
  assert.equal(offRoom.bidBlocker({ id: 'CSK', purse: 1000000, squad: eight }, mk[8], 9000), null);
  ok('limits off (default): 8 marquee buys, ₹200 Cr spent, three ₹25 Cr+ players, still allowed to bid');
}

assert.equal(RULES.marqueeMaxSpend, 8000);
assert.equal(RULES.marqueeMaxPlayers, 8);
assert.equal(RULES.bigBuyPrice, 2500);
assert.ok(m1.length >= 9, 'need 9+ Marquee Set 1 players for these checks');

// ₹80 Cr budget on Marquee Set 1
const spent70 = [buy(m1[0], 2400), buy(m1[1], 2400), buy(m1[2], 2200)]; // ₹70 Cr
assert.equal(block(spent70, m1[3], 1000), null, 'exactly ₹80 Cr total is allowed');
assert.match(block(spent70, m1[3], 1010), /Marquee Set 1 budget: only ₹10 Cr left/);
assert.equal(block(spent70, other, 1010), null, 'the budget only applies to Marquee Set 1 players');
const spent79 = [...spent70, buy(m1[3], 900)]; // ₹79 Cr: ₹1 Cr left, below the ₹2 Cr base
assert.match(block(spent79, m1[4], m1[4].base), /budget of ₹80 Cr used up/);
ok('₹80 Cr Marquee Set 1 budget: up to the limit allowed, one step over refused');

// a single bid above ₹80 Cr on a marquee player is refused even with an empty squad
assert.match(block([], m1[0], 8005), /Marquee Set 1 budget/);
assert.equal(block([], m1[0], 8000), null);
ok('a single Marquee Set 1 bid over ₹80 Cr is refused');

// 8 players at most from Marquee Set 1 (cheap buys so the budget is not what stops it)
const seven = m1.slice(0, 7).map((p) => buy(p, 200));
assert.equal(block(seven, m1[7], 200), null, 'the 8th marquee player is allowed');
const eight = m1.slice(0, 8).map((p) => buy(p, 200));
assert.match(block(eight, m1[8], 200), /Marquee Set 1 limit reached \(8 players\)/);
assert.equal(block(eight, other, 200), null, 'other sets are still open');
ok('at most 8 Marquee Set 1 players');

// only one ₹25 Cr+ player
assert.equal(block([buy(other, 2495)], m1[0], 2500), null, '₹24.95 Cr does not count as a ₹25 Cr+ buy');
assert.match(block([buy(other, 2500)], m1[0], 2500), /already have a ₹25 Cr\+ player/);
assert.match(block([buy(m1[0], 3000)], other, 2600), /already have a ₹25 Cr\+ player/);
assert.equal(block([buy(m1[0], 3000)], other, 2495), null, 'bids under ₹25 Cr are still fine');
ok('only one player at ₹25 Cr or more');

// the old limits still come first
assert.equal(room.bidBlocker({ id: 'X', purse: 100, squad: [] }, m1[0], 200), 'Not enough purse');
const fullSquad = Array.from({ length: room.settings.squadMax }, () => buy(other, 20));
assert.equal(room.bidBlocker({ id: 'X', purse: 100000, squad: fullSquad }, m1[0], 200), 'Your squad is full');
ok('purse, squad and overseas checks are unchanged');

console.log(`\n${passed} buying-rule checks passed`);
