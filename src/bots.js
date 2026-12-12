// Computer-controlled franchises ("bots") that fill the empty teams when fewer than 10 friends join.
//
// A bot decides on every player how much it is willing to pay, from:
//   - how good the player is (base price, IPL experience, capped, marquee set),
//   - what its squad still needs (batters, keepers, all-rounders, pace, spin; overseas slots),
//   - how much money is left in the market: purse vs. the players still to come, so a rich room
//     with a small pool gets expensive and a bot never ends up with unspent crores,
//   - a reserve so it can always fill a playable XI at base prices,
//   - its personality (Aggressive / Balanced / Moneyball), a soft spot for its own old players
//     and a little randomness, so two bots never value a player exactly the same.
// It bids the minimum increment, after a human-like pause, sometimes waiting until the last
// seconds of the clock, and stops the moment the price passes its limit.

const crypto = require('crypto');
const { PLAYERS, PLAYER_BY_ID } = require('./data');

const MARQUEE = new Set(['M1', 'M2']);
const MIN_PRICE = 30; // lowest base price in the pool (lakhs)

// Share of the squad each role should take, and the minimum a sensible XI needs.
const MIX = { BAT: 0.24, WK: 0.11, AR: 0.24, PACE: 0.26, SPIN: 0.15 };
const MIN_ROLE = { BAT: 3, WK: 1, AR: 2, PACE: 3, SPIN: 1 };

const STYLES = {
  aggressive: { label: 'Aggressive', spend: 1.15, star: 1.25, uncapped: 0.95, snipe: 0.15, react: [600, 1700], jump: 0.12 },
  balanced: { label: 'Balanced', spend: 1.0, star: 1.05, uncapped: 1.0, snipe: 0.3, react: [800, 2300], jump: 0.04 },
  moneyball: { label: 'Moneyball', spend: 0.92, star: 0.85, uncapped: 1.25, snipe: 0.5, react: [900, 2600], jump: 0 },
};
const STYLE_IDS = Object.keys(STYLES);

const BOT_LINES = {
  star: ['Worth every rupee 💸', 'Had to have him.', 'Franchise player secured 🔒', 'Captain material right there.'],
  steal: ['Steal of the century 🕵️', 'Thank you very much 🙏', 'Nobody saw that coming?'],
};

const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const pick = (arr) => arr[crypto.randomInt(arr.length)];

// 0..1: how good a player is, from what the data knows about him.
function quality(p) {
  const price = (p.base - MIN_PRICE) / (200 - MIN_PRICE);
  const exp = Math.min(1, Math.log1p(p.iplMatches || 0) / Math.log1p(200));
  return clamp(0.55 * price + 0.35 * exp + (p.capped ? 0.05 : 0) + (MARQUEE.has(p.set) ? 0.12 : 0), 0.02, 1);
}

// "Fair" price in lakhs at a ₹120 Cr purse; only its ratio to the rest of the pool matters.
const QUALITY = new Map(PLAYERS.map((p) => [p.id, quality(p)]));
const FAIR = new Map(PLAYERS.map((p) => [p.id, p.base + Math.pow(QUALITY.get(p.id), 2.2) * 2300]));

function newBotMember(teamId, id, usedStyles = []) {
  // spread personalities across the table
  const free = STYLE_IDS.filter((s) => !usedStyles.includes(s));
  const style = pick(free.length ? free : STYLE_IDS);
  return {
    id,
    token: `bot:${id}`,
    name: `${teamId} Bot`,
    teamId,
    sockets: new Set(),
    joinedAt: Date.now(),
    bot: true,
    style,
    favRole: pick(Object.keys(MIX)),
    noise: new Map(), // playerId -> personal valuation wobble
  };
}

// What the whole room still has to sell, worked out once per lot and shared by all bots.
function market(room) {
  const c = room.current;
  const key = `${room.round}:${room.qIndex}`;
  if (room._market && room._market.key === key) return room._market;
  const ids = room.queue.slice(room.qIndex);
  // unsold players come back in the accelerated round, usually cheaper
  const comeback = room.round === 'main' && room.settings.accelerated ? room.unsold : [];
  // fair values, best first: teams with few slots left only buy from the top of this list
  const fairs = ids.map((id) => FAIR.get(id)).concat(comeback.map((id) => FAIR.get(id) * 0.4)).sort((a, b) => b - a);
  const top = [0];
  for (const f of fairs) top.push(top[top.length - 1] + f);
  const count = ids.length + comeback.length * 0.4;
  const roles = {};
  for (const id of ids) {
    const r = PLAYER_BY_ID.get(id).role;
    roles[r] = (roles[r] || 0) + 1;
  }
  room._market = { key, playerId: c && c.playerId, top, count: Math.max(1, count), roles };
  return room._market;
}

// The most this bot would pay for the player on the block, in lakhs (0 = not interested).
function maxPrice(room, bot) {
  const c = room.current;
  const team = room.teams[bot.teamId];
  const player = PLAYER_BY_ID.get(c.playerId);
  const s = room.settings;
  const style = STYLES[bot.style];
  const slotsLeft = s.squadMax - team.squad.length;
  if (slotsLeft <= 0) return 0;

  const overseasLeft = s.overseasMax - room.overseasCount(team);
  if (player.overseas && overseasLeft <= 0) return 0;

  const m = market(room);
  const buyers = room.activeTeams().filter((t) => t.squad.length < s.squadMax).length || 1;
  const fairShare = m.count / buyers; // players each team can expect to land from here on
  const expectedBuys = Math.max(1, Math.min(slotsLeft, Math.ceil(fairShare * 1.1)));
  const targetSquad = Math.min(s.squadMax, team.squad.length + expectedBuys);

  // squad needs
  const have = team.squad.filter((x) => PLAYER_BY_ID.get(x.playerId).role === player.role).length;
  const target = Math.max(Math.min(MIN_ROLE[player.role], targetSquad), Math.round(targetSquad * MIX[player.role]));
  let need;
  if (have < target) need = 1 + 0.4 * ((target - have) / target);
  else if (have === target) need = 0.75;
  else need = 0.5 / (have - target + 1);
  // a squad with no keeper gets nervous
  if (player.role === 'WK' && have === 0 && team.squad.length >= targetSquad / 2) need = Math.max(need, 1.6);
  // few of this role left in the pool -> grab one while you can
  const left = m.roles[player.role] || 1;
  if (have < target && left <= (target - have) * buyers * 0.6) need *= 1.2;
  // still short of a squad -> any decent body will do
  if (team.squad.length < Math.min(11, targetSquad)) need = Math.max(need, 0.8);
  // last overseas slot is for someone special
  if (player.overseas && overseasLeft === 1 && QUALITY.get(player.id) < 0.6 && slotsLeft > 2) need *= 0.6;

  // money: spread what is left over the players this team can still expect to buy
  // the room will sell about expectedBuys × buyers players, mostly the best ones still to come
  const sold = Math.min(m.top.length - 1, expectedBuys * buyers);
  const myFair = (m.top[sold] / Math.max(1, sold)) * expectedBuys;
  const inflation = clamp(team.purse / Math.max(1, myFair), 0.35, 4);

  const q = QUALITY.get(player.id);
  if (!bot.noise.has(player.id)) bot.noise.set(player.id, rand(0.88, 1.12));
  let value = FAIR.get(player.id) * inflation * need * style.spend * bot.noise.get(player.id);
  if (q > 0.75) value *= style.star;
  if (!player.capped) value *= style.uncapped;
  if (player.role === bot.favRole) value *= 1.08;
  if ((player.iplTeams || []).includes(bot.teamId)) value *= 1.15; // loyalty to old boys
  if (room.round === 'accelerated') value *= 0.85;

  // never leave too little to finish a playable squad at base prices
  const minSquad = Math.min(s.squadMax, 11, team.squad.length + Math.ceil(fairShare));
  const reserve = MIN_PRICE * Math.max(0, minSquad - team.squad.length - 1);
  // and don't blow the purse on one man while lots of slots are open
  const capShare = slotsLeft <= 2 ? 1 : q > 0.85 ? 0.2 : q > 0.6 ? 0.15 : 0.1;
  const cap = Math.min(team.purse - reserve, team.purse * Math.min(1, capShare * Math.max(1, 6 / expectedBuys) * Math.min(1.1, style.spend)));
  return Math.max(0, Math.floor(Math.min(value, cap)));
}

// Should this bot bid now? Returns { amount, delay } or null.
function decide(room, bot, nextBid, increment) {
  const c = room.current;
  if (!c || c.bidder === bot.teamId) return null;
  const limit = maxPrice(room, bot);
  if (nextBid > limit) return null;
  const team = room.teams[bot.teamId];
  const player = PLAYER_BY_ID.get(c.playerId);
  // the room's buying limits (when the host turned them on) apply to bots too
  const allowed = (amt) => !room.bidBlocker(team, player, amt);
  if (!allowed(nextBid)) return null;
  const style = STYLES[bot.style];
  let amount = nextBid;
  const remaining = c.endsAt - Date.now();
  if (remaining < 700) return null;
  let delay = rand(style.react[0], style.react[1]);

  if (nextBid < limit * 0.8) {
    // the price is still far below what this bot would pay: bid fast and jump a few steps,
    // like a real paddle war, so a star doesn't take a hundred tiny raises
    const steps = 1 + crypto.randomInt(bot.style === 'aggressive' ? 6 : bot.style === 'balanced' ? 4 : 2);
    for (let i = 0; i < steps; i++) {
      const up = amount + increment(amount);
      if (up > limit * 0.8 || up > team.purse || up > nextBid + 2000 || !allowed(up)) break;
      amount = up;
    }
    delay = rand(350, 1100);
  } else {
    // getting close to the limit: think a bit longer; an aggressive bot sometimes jumps anyway
    const jump = nextBid + increment(nextBid);
    if (c.bid != null && Math.random() < style.jump && jump <= limit && jump <= team.purse && allowed(jump)) amount = jump;
    // a sniper's habit, or a cheap player nobody wants yet: wait for the last seconds
    const lateBid = Math.random() < style.snipe || (c.bid == null && limit < nextBid * 1.3);
    if (lateBid && remaining > 3500) delay = remaining - rand(1100, 2400);
  }
  delay = clamp(delay, 250, remaining - 450);
  return { amount, delay };
}

// A short reaction after a bot wins a player.
function celebrate(room, bot, playerId, price) {
  const p = PLAYER_BY_ID.get(playerId);
  const fair = FAIR.get(playerId);
  const now = Date.now();
  if (bot.lastTalk && now - bot.lastTalk < 30000) return;
  if (price >= 1200 && Math.random() < 0.5) {
    bot.lastTalk = now;
    room.botReact(bot, pick(['🔥', '💸', '👏']));
    if (Math.random() < 0.5) room.botSay(bot, pick(BOT_LINES.star));
  } else if (price === p.base && fair > p.base * 2.5 && Math.random() < 0.5) {
    bot.lastTalk = now;
    room.botSay(bot, pick(BOT_LINES.steal));
  }
}

module.exports = { STYLES, newBotMember, maxPrice, decide, celebrate, quality, FAIR };
