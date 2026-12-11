// Checks the player database (src/players.json) against the eligibility rules. No network needed.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const db = require('../src/players.json');
const review = require('../src/players-review.json');
const { SETS, PLAYERS, inPool } = require('../src/data.js');

let passed = 0;
const ok = (name) => { passed++; console.log('  ✓', name); };
const P = db.players;

assert.ok(P.length >= 400, `expected 400+ eligible players, got ${P.length}`);
ok(`${P.length} eligible players`);

const unique = (key) => assert.equal(new Set(P.map((p) => p[key])).size, P.length, `duplicate ${key}`);
['id', 'slug', 'cricsheet_id'].forEach(unique);
assert.equal(new Set(P.map((p) => p.name.toLowerCase())).size, P.length, 'duplicate name');
ok('ids, slugs, Cricsheet ids and names are unique');

for (const p of P) {
  assert.ok(p.ipl_matches >= 1 && p.ipl_teams.length >= 1 && p.ipl_seasons.length >= 1, `${p.name}: no IPL match`);
  const last = p.professional_status.match(/\d{4}-\d{2}-\d{2}/)?.[0];
  assert.ok(last && last >= db.active_since, `${p.name}: not active since ${db.active_since}`);
  assert.equal(p.eligibility, 'eligible');
}
ok(`every player has an IPL match and a professional match since ${db.active_since}`);

const ROLES = new Set(['BAT', 'WK', 'AR', 'PACE', 'SPIN']);
for (const p of P) {
  assert.ok(ROLES.has(p.role), `${p.name}: bad role ${p.role}`);
  assert.ok(/^[A-Z]{2,3}$/.test(p.country), `${p.name}: bad country ${p.country}`);
  assert.equal(p.overseas, p.country !== 'IND', `${p.name}: overseas flag does not match country`);
  assert.ok(Number.isInteger(p.base) && p.base >= 20 && p.base <= 200, `${p.name}: base price ${p.base}`);
  assert.equal(typeof p.capped, 'boolean');
}
ok('roles, countries, overseas flags, capped flags and base prices are valid');

for (const p of P) {
  if (p.photo) {
    assert.ok(p.photo_source && p.photo_license?.license, `${p.name}: photo without source or licence`);
    assert.match(p.photo, /^https:\/\/(upload|thumb)\.wikimedia\.org\//, `${p.name}: photo not from Wikimedia`);
  } else {
    assert.equal(p.photo_license, null);
  }
}
ok(`${P.filter((p) => p.photo).length} photos, each with source page and licence`);

const reviewIds = new Set(review.not_eligible_or_needs_review.map((r) => r.cricsheet_id));
assert.ok(P.every((p) => !reviewIds.has(p.cricsheet_id)), 'a player is both eligible and in review');
ok(`${reviewIds.size} players held back for review, none of them in the pool`);

const count = (pool) => PLAYERS.filter((p) => inPool(SETS.find((s) => s.id === p.set), pool)).length;
const [q, f, m] = ['quick', 'full', 'mega'].map(count);
assert.ok(q > 0 && q < f && f < m && m === PLAYERS.length, `pools not nested: ${q} / ${f} / ${m}`);
ok(`pools nest: quick ${q} < full ${f} < mega ${m}`);

console.log(`\n${passed} player-database checks passed`);
