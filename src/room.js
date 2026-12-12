// A single auction room. The server is the only source of truth: it owns the
// clock, validates every bid and broadcasts full state snapshots, so a client
// that lags, refreshes or reconnects can never desync or freeze the game.

const crypto = require('crypto');
const { TEAM_IDS, SETS, PLAYERS, PLAYER_BY_ID, inPool } = require('./data');
const bots = require('./bots');

const REVEAL_MS = 2800; // how long SOLD / UNSOLD stays on screen
const QUICK_SKIP_MS = 1200; // reveal time when nobody could have bid
const FIRST_BID_BONUS_MS = 5000; // extra time to read a new player card
const HOST_HANDOVER_MS = 20000; // host away this long -> someone else becomes host
const AUTO_START_MS = 10000; // countdown once all 10 franchises are taken
// Strategic break: after every BREAK_EVERY players (sold or unsold) the auction stops for BREAK_MS.
// Both can be changed with environment variables (the tests use short values).
const BREAK_EVERY = Math.max(1, Number(process.env.BREAK_EVERY) || 50);
const BREAK_MS = Math.max(1000, Number(process.env.BREAK_MS) || 120000);
// Teams that must be picked before the host can start. Rule: all 10.
// (Set the MIN_TEAMS environment variable to allow smaller games, e.g. MIN_TEAMS=2.)
const MIN_TEAMS = Math.max(1, Math.min(TEAM_IDS.length, Number(process.env.MIN_TEAMS) || TEAM_IDS.length));
const CHAT_KEEP = 60;

const SETTING_OPTIONS = {
  purse: [6000, 9000, 10000, 12000, 15000, 20000],
  squadMax: [11, 15, 18, 25],
  overseasMax: [4, 6, 8],
  bidTimer: [5, 10, 15],
  pool: ['quick', 'full', 'mega'],
  accelerated: [true, false],
  shuffle: [true, false],
  bots: [true, false],
  buyRules: [false, true], // the optional team buying limits below (RULES)
};

const DEFAULT_SETTINGS = {
  purse: 12000, // 120 Cr
  squadMax: 18,
  overseasMax: 8,
  bidTimer: 15,
  pool: 'quick',
  accelerated: true,
  shuffle: true,
  bots: false, // fill empty franchises with computer players when the auction starts
  buyRules: false, // off unless the host turns them on in the lobby
};

// Team buying limits (lakhs). Checked on every bid; the browser shows the same reasons.
const RULES = {
  marqueeSet: 'M1', // Marquee Set 1
  marqueeMaxSpend: 8000, // at most ₹80 Cr in total on Marquee Set 1 players
  marqueeMaxPlayers: 8, // at most 8 Marquee Set 1 players
  bigBuyPrice: 2500, // a buy of ₹25 Cr or more ...
  bigBuyMax: 1, // ... only one such player per team
};

// Official-style IPL bid increments (lakhs)
function increment(amount) {
  if (amount < 100) return 5;
  if (amount < 200) return 10;
  if (amount < 300) return 20;
  return 25;
}

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const publicId = () => crypto.randomBytes(6).toString('base64url');

class Room {
  constructor(code, io) {
    this.code = code;
    this.io = io;
    this.members = new Map(); // secret token -> member
    this.hostId = null; // public member id
    this.settings = { ...DEFAULT_SETTINGS };
    this.chat = [];
    this.lastActive = Date.now();
    this.timer = null;
    this.hostTimer = null;
    this.botTimers = [];
    this.voice = new Map(); // socket id -> { memberId, muted } for voice chat (src/voice.js)
    this.resetGame();
  }

  // ---------- lifecycle ----------

  resetGame() {
    this.clearTimer();
    this.cancelAutoStart();
    // bots only live for one auction; they are dealt in again at the next start
    for (const m of [...this.members.values()]) if (m.bot) this.members.delete(m.token);
    this.phase = 'lobby';
    this.teams = {};
    for (const id of TEAM_IDS) this.teams[id] = { id, purse: this.settings.purse, squad: [] };
    this.queue = [];
    this.qIndex = -1;
    this.round = 'main';
    this.current = null;
    this.sold = [];
    this.unsold = [];
    this.paused = false;
    this.pauseReason = null;
    this.pendingNext = false;
    this.done = 0; // players that have gone under the hammer (sold or unsold)
    this.breakUntil = null;
  }

  destroy() {
    this.clearTimer();
    this.clearBotTimers();
    this.cancelAutoStart();
    clearTimeout(this.hostTimer);
  }

  // When every franchise has an owner, start the auction automatically after a short countdown.
  // The host can still start earlier with fewer teams.
  checkAutoStart() {
    const full = this.phase === 'lobby' && TEAM_IDS.every((id) => this.ownerOf(id));
    if (full && !this.autoStartAt) {
      this.autoStartAt = Date.now() + AUTO_START_MS;
      this.autoTimer = setTimeout(() => {
        this.autoTimer = null;
        this.autoStartAt = null;
        if (this.phase === 'lobby') this.startGame();
      }, AUTO_START_MS);
      this.system(`All ${TEAM_IDS.length} teams are in! The auction starts in ${AUTO_START_MS / 1000} seconds…`);
    } else if (!full && this.autoStartAt) {
      this.cancelAutoStart();
      this.system('Auto-start paused — a team is free again');
    }
  }

  cancelAutoStart() {
    clearTimeout(this.autoTimer);
    this.autoTimer = null;
    this.autoStartAt = null;
  }

  clearTimer() {
    clearTimeout(this.timer);
    this.timer = null;
  }

  touch() {
    this.lastActive = Date.now();
  }

  // ---------- members ----------

  memberByToken(token) {
    return this.members.get(token);
  }

  memberById(id) {
    for (const m of this.members.values()) if (m.id === id) return m;
    return null;
  }

  ownerOf(teamId) {
    for (const m of this.members.values()) if (m.teamId === teamId) return m;
    return null;
  }

  join(token, name, socketId) {
    let m = this.members.get(token);
    if (!m) {
      m = { id: publicId(), token, name, teamId: null, sockets: new Set(), joinedAt: Date.now() };
      this.members.set(token, m);
    } else if (name) {
      m.name = name;
    }
    m.sockets.add(socketId);
    if (!this.hostId || !this.memberById(this.hostId)) this.hostId = m.id;
    this.touch();
    return m;
  }

  detach(member, socketId) {
    member.sockets.delete(socketId);
    if (member.sockets.size > 0) return;
    this.touch();
    // auto-pause if every team owner dropped, so the clock doesn't burn through players
    this.autoPauseIfEmpty();
    if (member.id === this.hostId) {
      clearTimeout(this.hostTimer);
      this.hostTimer = setTimeout(() => this.handOverHost(), HOST_HANDOVER_MS);
    }
    this.emit();
  }

  handOverHost() {
    const host = this.memberById(this.hostId);
    if (host && host.sockets.size > 0) return;
    const online = [...this.members.values()].filter((m) => m.sockets.size > 0);
    const next = online.find((m) => m.teamId) || online[0];
    if (next) {
      this.hostId = next.id;
      this.system(`${next.name} is now the host`);
      this.emit();
    }
  }

  // Human team owners with the page open (bots don't count: they must not play on alone).
  connectedOwners() {
    return [...this.members.values()].filter((m) => m.teamId && !m.bot && m.sockets.size > 0);
  }

  autoPauseIfEmpty() {
    if (this.phase === 'auction' && !this.paused && this.connectedOwners().length === 0) {
      this.doPause('Everyone disconnected');
    }
  }

  isHost(m) {
    return m.id === this.hostId;
  }

  // ---------- lobby actions ----------

  pickTeam(m, teamId) {
    if (!TEAM_IDS.includes(teamId)) return 'Unknown team';
    if (this.phase === 'results') return 'The auction is over';
    const owner = this.ownerOf(teamId);
    if (owner && owner !== m && !owner.bot) return `${owner.name} already picked ${teamId}`;
    if (m.teamId && this.phase !== 'lobby') return 'You cannot switch teams mid-auction';
    if (owner && owner.bot) this.members.delete(owner.token); // a friend arrived: the bot steps aside
    m.teamId = teamId;
    if (this.phase === 'auction') {
      this.system(owner && owner.bot ? `${m.name} took over ${teamId} from the bot` : `${m.name} joined the auction as ${teamId}`);
      this.botsThink();
      if (this.paused && this.pauseReason === 'Everyone disconnected') this.pauseReason = 'Waiting for host to resume';
    }
    this.checkAutoStart();
    this.touch();
    this.emit();
  }

  releaseTeam(m) {
    if (this.phase !== 'lobby') return 'You can only change teams in the lobby';
    m.teamId = null;
    this.checkAutoStart();
    this.emit();
  }

  updateSettings(m, patch) {
    if (!this.isHost(m)) return 'Only the host can change settings';
    if (this.phase !== 'lobby') return 'Settings are locked once the auction starts';
    for (const [k, v] of Object.entries(patch || {})) {
      if (SETTING_OPTIONS[k] && SETTING_OPTIONS[k].includes(v)) this.settings[k] = v;
    }
    for (const t of Object.values(this.teams)) t.purse = this.settings.purse;
    this.emit();
  }

  kick(m, targetId) {
    if (!this.isHost(m)) return 'Only the host can remove players';
    const target = this.memberById(targetId);
    if (!target || target === m) return 'Cannot remove that player';
    this.members.delete(target.token);
    for (const sid of target.sockets) {
      if (this.voice.delete(sid)) this.io.to(this.code).emit('voice:left', { id: sid });
      const s = this.io.sockets.sockets.get(sid);
      if (s) {
        s.emit('kicked');
        s.leave(this.code);
        s.data.code = null;
      }
    }
    this.system(`${target.name} was removed by the host`);
    if (!target.bot) this.botTakesOver(target.teamId);
    this.checkAutoStart();
    this.autoPauseIfEmpty();
    this.emit();
  }

  leave(m) {
    this.members.delete(m.token);
    if (m.id === this.hostId) {
      const humans = [...this.members.values()].filter((x) => !x.bot);
      const next = humans.find((x) => x.sockets.size > 0) || humans[0];
      this.hostId = next ? next.id : null;
    }
    this.system(`${m.name} left the room`);
    this.botTakesOver(m.teamId);
    this.checkAutoStart();
    this.autoPauseIfEmpty();
    this.emit();
  }

  // ---------- auction flow ----------

  start(m) {
    if (!this.isHost(m)) return 'Only the host can start';
    const owners = [...this.members.values()].filter((x) => x.teamId).length;
    if (this.settings.bots) {
      if (owners < 1) return 'Pick a team first — bots take the empty ones';
    } else if (owners < MIN_TEAMS) return `All ${MIN_TEAMS} teams must join first (${owners}/${MIN_TEAMS} picked)`;
    return this.startGame();
  }

  startGame() {
    if (this.phase !== 'lobby') return 'Already started';
    if (this.settings.bots) this.fillWithBots();
    const owners = [...this.members.values()].filter((x) => x.teamId);
    if (owners.length < 1) return 'At least one player must pick a team';
    this.cancelAutoStart();

    const sets = SETS.filter((s) => inPool(s, this.settings.pool));
    this.queue = [];
    for (const set of sets) {
      const ids = PLAYERS.filter((p) => p.set === set.id).map((p) => p.id);
      this.queue.push(...(this.settings.shuffle ? shuffle(ids) : ids));
    }
    for (const t of Object.values(this.teams)) {
      t.purse = this.settings.purse;
      t.squad = [];
    }
    this.phase = 'auction';
    this.system('The auction has started. Good luck!');
    this.next();
  }

  activeTeams() {
    return [...this.members.values()].filter((x) => x.teamId).map((x) => this.teams[x.teamId]);
  }

  overseasCount(team) {
    return team.squad.filter((s) => PLAYER_BY_ID.get(s.playerId).overseas).length;
  }

  // Why a team cannot bid `amount` on `player`, or null if it can.
  bidBlocker(team, player, amount) {
    if (team.squad.length >= this.settings.squadMax) return 'Your squad is full';
    if (player.overseas && this.overseasCount(team) >= this.settings.overseasMax) return 'Overseas slots full';
    if (amount > team.purse) return 'Not enough purse';
    if (!this.settings.buyRules) return null;
    if (player.set === RULES.marqueeSet) {
      const m1 = team.squad.filter((s) => PLAYER_BY_ID.get(s.playerId).set === RULES.marqueeSet);
      if (m1.length >= RULES.marqueeMaxPlayers) return `Marquee Set 1 limit reached (${RULES.marqueeMaxPlayers} players)`;
      const spent = m1.reduce((a, s) => a + s.price, 0);
      if (spent + amount > RULES.marqueeMaxSpend) {
        const left = RULES.marqueeMaxSpend - spent;
        return left < player.base ? 'Marquee Set 1 budget of ₹80 Cr used up' : `Marquee Set 1 budget: only ₹${left >= 100 ? +(left / 100).toFixed(2) + ' Cr' : left + ' L'} left`;
      }
    }
    if (amount >= RULES.bigBuyPrice && team.squad.filter((s) => s.price >= RULES.bigBuyPrice).length >= RULES.bigBuyMax) {
      return 'You already have a ₹25 Cr+ player';
    }
    return null;
  }

  nextBidAmount() {
    const c = this.current;
    if (!c) return null;
    const p = PLAYER_BY_ID.get(c.playerId);
    return c.bid == null ? p.base : c.bid + increment(c.bid);
  }

  next() {
    this.clearTimer();
    if (this.phase !== 'auction') return;
    if (this.paused) {
      this.pendingNext = true;
      this.emit();
      return;
    }
    const active = this.activeTeams();
    if (active.length && active.every((t) => t.squad.length >= this.settings.squadMax)) {
      this.system('Every squad is full');
      return this.finish();
    }

    this.qIndex++;
    if (this.qIndex >= this.queue.length) {
      if (this.round === 'main' && this.settings.accelerated && this.unsold.length) {
        this.round = 'accelerated';
        this.queue = shuffle(this.unsold);
        this.unsold = [];
        this.qIndex = 0;
        this.system(`Accelerated round: ${this.queue.length} unsold players return`);
        this.event({ type: 'round', round: 'accelerated' });
      } else {
        return this.finish();
      }
    }

    const player = PLAYER_BY_ID.get(this.queue[this.qIndex]);
    const now = Date.now();
    this.current = {
      playerId: player.id,
      bid: null,
      bidder: null,
      history: [],
      status: 'bidding',
      startedAt: now,
      endsAt: now + this.settings.bidTimer * 1000 + FIRST_BID_BONUS_MS,
      remaining: null,
    };

    const anyone = this.activeTeams().some((t) => !this.bidBlocker(t, player, player.base));
    if (!anyone) {
      this.finalize(QUICK_SKIP_MS);
      return;
    }
    this.schedule();
    this.botsThink();
    this.emit();
  }

  schedule() {
    this.clearTimer();
    const ms = Math.max(0, this.current.endsAt - Date.now());
    this.timer = setTimeout(() => this.finalize(), ms);
  }

  bid(m, amount) {
    const c = this.current;
    if (this.phase !== 'auction' || !c || c.status !== 'bidding') return 'Bidding is closed';
    if (this.paused) return 'Auction is paused';
    if (!m.teamId) return 'Pick a team to bid';
    if (c.bidder === m.teamId) return 'You already hold the highest bid';
    const min = this.nextBidAmount();
    amount = Number(amount);
    if (!Number.isInteger(amount) || amount % 5 !== 0) return 'Invalid amount';
    if (amount < min) return 'Someone bid first — try again';
    if (amount > min + 2000) return 'Jump bid too large';
    const team = this.teams[m.teamId];
    const player = PLAYER_BY_ID.get(c.playerId);
    const blocker = this.bidBlocker(team, player, amount);
    if (blocker) return blocker;

    const now = Date.now();
    c.bid = amount;
    c.bidder = m.teamId;
    c.history.push({ teamId: m.teamId, amount, at: now });
    c.endsAt = Math.max(c.endsAt, now + this.settings.bidTimer * 1000);
    if (!m.bot) this.touch();
    this.schedule();
    this.botsThink();
    this.event({ type: 'bid', teamId: m.teamId, amount, playerId: player.id });
    this.emit();
  }

  finalize(revealMs = REVEAL_MS) {
    this.clearTimer();
    this.clearBotTimers();
    const c = this.current;
    if (!c || c.status !== 'bidding') return;
    const player = PLAYER_BY_ID.get(c.playerId);
    if (c.bidder) {
      const team = this.teams[c.bidder];
      team.purse -= c.bid;
      team.squad.push({ playerId: player.id, price: c.bid });
      this.sold.push({ playerId: player.id, teamId: c.bidder, price: c.bid, round: this.round });
      c.status = 'sold';
      this.event({ type: 'sold', teamId: c.bidder, amount: c.bid, playerId: player.id });
      const owner = this.ownerOf(c.bidder);
      if (owner && owner.bot) bots.celebrate(this, owner, player.id, c.bid);
    } else {
      this.unsold.push(player.id);
      c.status = 'unsold';
      this.event({ type: 'unsold', playerId: player.id });
    }
    c.endsAt = null;
    this.done++;
    this.timer = setTimeout(() => this.afterReveal(), revealMs);
    this.emit();
  }

  // After every BREAK_EVERY players, take a break (unless the auction is about to end anyway).
  afterReveal() {
    const left = this.queue.length - (this.qIndex + 1) + (this.round === 'main' && this.settings.accelerated ? this.unsold.length : 0);
    const active = this.activeTeams();
    const allFull = active.length && active.every((t) => t.squad.length >= this.settings.squadMax);
    if (this.done % BREAK_EVERY !== 0 || left <= 0 || allFull) return this.next();
    this.clearTimer();
    this.breakStartedAt = Date.now();
    this.breakUntil = this.breakStartedAt + BREAK_MS;
    this.timer = setTimeout(() => this.endBreak(), BREAK_MS);
    this.system(`Strategic break after ${this.done} players: back in ${Math.round(BREAK_MS / 60000) || 1} minute${BREAK_MS > 60000 ? 's' : ''}`);
    this.event({ type: 'break', until: this.breakUntil, done: this.done });
    this.emit();
  }

  endBreak() {
    if (!this.breakUntil) return;
    this.breakUntil = null;
    this.next();
  }

  skipBreak(m) {
    if (!this.isHost(m)) return 'Only the host can end the break';
    if (!this.breakUntil) return;
    this.system(`${m.name} ended the break`);
    this.endBreak();
  }

  finish() {
    this.clearTimer();
    this.clearBotTimers();
    this.breakUntil = null;
    this.phase = 'results';
    this.current = null;
    this.paused = false;
    this.pendingNext = false;
    this.event({ type: 'finished' });
    this.emit();
  }

  // ---------- host controls ----------

  doPause(reason) {
    this.paused = true;
    this.pauseReason = reason;
    const c = this.current;
    if (c && c.status === 'bidding') {
      c.remaining = Math.max(0, c.endsAt - Date.now());
      c.endsAt = null;
      this.clearTimer();
    }
    this.clearBotTimers();
  }

  pause(m) {
    if (!this.isHost(m)) return 'Only the host can pause';
    if (this.phase !== 'auction' || this.paused) return;
    this.doPause(`Paused by ${m.name}`);
    this.emit();
  }

  resume(m) {
    if (!this.isHost(m)) return 'Only the host can resume';
    if (this.phase !== 'auction' || !this.paused) return;
    this.paused = false;
    this.pauseReason = null;
    if (this.pendingNext) {
      this.pendingNext = false;
      return this.next();
    }
    const c = this.current;
    if (c && c.status === 'bidding') {
      c.endsAt = Date.now() + Math.max(c.remaining ?? 0, 4000);
      c.remaining = null;
      this.schedule();
      this.botsThink();
    }
    this.emit();
  }

  hammer(m) {
    if (!this.isHost(m)) return 'Only the host can do that';
    if (this.current && this.current.status === 'bidding') this.finalize();
  }

  end(m) {
    if (!this.isHost(m)) return 'Only the host can end the auction';
    if (this.phase !== 'auction') return;
    this.system('The host ended the auction');
    this.finish();
  }

  backToLobby(m) {
    if (!this.isHost(m)) return 'Only the host can do that';
    if (this.phase !== 'results') return;
    this.resetGame();
    this.system('New auction — pick your teams');
    this.emit();
  }

  // ---------- bots ----------

  bots() {
    return [...this.members.values()].filter((m) => m.bot);
  }

  addBot(teamId) {
    if (!teamId || this.ownerOf(teamId)) return null;
    const used = this.bots().map((b) => b.style);
    const bot = bots.newBotMember(teamId, publicId(), used);
    this.members.set(bot.token, bot);
    return bot;
  }

  // Every franchise nobody picked gets a computer owner.
  fillWithBots() {
    const added = TEAM_IDS.filter((id) => !this.ownerOf(id)).map((id) => this.addBot(id)).filter(Boolean);
    if (added.length) {
      this.system(`🤖 ${added.length} bot${added.length > 1 ? 's' : ''} joined: ${added.map((b) => `${b.teamId} (${bots.STYLES[b.style].label})`).join(', ')}. Friends can still take over a bot's team.`);
    }
    return added;
  }

  // A player left mid-auction: in bot mode their team keeps playing under a bot.
  botTakesOver(teamId) {
    if (!teamId || this.phase !== 'auction' || !this.settings.bots || this.ownerOf(teamId)) return;
    const bot = this.addBot(teamId);
    if (bot) {
      this.system(`🤖 A bot took over ${teamId}`);
      this.botsThink();
    }
  }

  clearBotTimers() {
    for (const t of this.botTimers) clearTimeout(t);
    this.botTimers = [];
  }

  // After every change on the block, each bot decides whether (and when) to bid.
  botsThink() {
    this.clearBotTimers();
    const c = this.current;
    if (this.phase !== 'auction' || this.paused || !c || c.status !== 'bidding' || !c.endsAt) return;
    const list = this.bots().filter((b) => b.teamId);
    if (!list.length) return;
    const nextBid = this.nextBidAmount();
    const bids = c.history.length;
    for (const b of list) {
      const plan = bots.decide(this, b, nextBid, increment);
      if (!plan) continue;
      this.botTimers.push(setTimeout(() => {
        const now = this.current;
        // only act if nothing changed while the bot was "thinking"
        if (now !== c || now.status !== 'bidding' || this.paused || now.history.length !== bids) return;
        if (this.ownerOf(b.teamId) !== b) return;
        this.bid(b, plan.amount);
      }, plan.delay));
    }
  }

  botSay(bot, text) {
    this.pushChat({ from: bot.id, name: bot.name, teamId: bot.teamId, text, at: Date.now() });
  }

  botReact(bot, emoji) {
    this.io.to(this.code).emit('react', { emoji, name: bot.name, teamId: bot.teamId });
  }

  // ---------- chat ----------

  say(m, text) {
    text = String(text || '').trim().slice(0, 240);
    if (!text) return;
    const now = Date.now();
    if (m.lastChat && now - m.lastChat < 400) return 'Slow down';
    m.lastChat = now;
    this.pushChat({ from: m.id, name: m.name, teamId: m.teamId, text, at: now });
  }

  react(m, emoji) {
    const allowed = ['🔥', '😂', '😱', '👏', '💸', '🤡'];
    if (!allowed.includes(emoji)) return;
    const now = Date.now();
    if (m.lastReact && now - m.lastReact < 300) return;
    m.lastReact = now;
    this.io.to(this.code).emit('react', { emoji, name: m.name, teamId: m.teamId });
  }

  system(text) {
    this.pushChat({ system: true, text, at: Date.now() });
  }

  pushChat(msg) {
    this.chat.push(msg);
    if (this.chat.length > CHAT_KEEP) this.chat.shift();
    this.io.to(this.code).emit('chat', msg);
  }

  // ---------- broadcast ----------

  event(e) {
    this.io.to(this.code).emit('evt', e);
  }

  snapshot() {
    const owners = {};
    for (const m of this.members.values()) if (m.teamId) owners[m.teamId] = m.id;
    return {
      code: this.code,
      phase: this.phase,
      hostId: this.hostId,
      settings: this.settings,
      round: this.round,
      paused: this.paused,
      pauseReason: this.pauseReason,
      autoStartAt: this.autoStartAt || null,
      breakUntil: this.breakUntil,
      breakStartedAt: this.breakUntil ? this.breakStartedAt : null,
      breakEvery: BREAK_EVERY,
      done: this.done,
      minTeams: MIN_TEAMS,
      serverNow: Date.now(),
      members: [...this.members.values()].map((m) => ({
        id: m.id,
        name: m.name,
        teamId: m.teamId,
        online: m.bot ? true : m.sockets.size > 0,
        bot: !!m.bot,
        style: m.bot ? bots.STYLES[m.style].label : undefined,
        voice: m.bot ? null : this.voiceState(m),
      })),
      teams: TEAM_IDS.map((id) => ({ ...this.teams[id], ownerId: owners[id] || null })),
      current: this.current && {
        ...this.current,
        history: this.current.history.slice(-8),
        nextBid: this.current.status === 'bidding' ? this.nextBidAmount() : null,
      },
      qIndex: this.qIndex,
      qLength: this.queue.length,
      upcoming: this.phase === 'auction' ? this.queue.slice(this.qIndex + 1, this.qIndex + 6) : [],
      sold: this.sold,
      unsold: this.unsold,
    };
  }

  // 'on', 'muted' or null: whether this person is in voice chat (from any of their tabs)
  voiceState(m) {
    let state = null;
    for (const sid of m.sockets) {
      const v = this.voice.get(sid);
      if (v) state = v.muted && state !== 'on' ? 'muted' : 'on';
    }
    return state;
  }

  emit() {
    this.io.to(this.code).emit('state', this.snapshot());
  }
}

module.exports = { Room, increment, DEFAULT_SETTINGS, SETTING_OPTIONS, RULES };
