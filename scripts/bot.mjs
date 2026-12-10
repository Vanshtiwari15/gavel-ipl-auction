// A test opponent: joins a room, picks a team and bids semi-randomly.
// Usage: node scripts/bot.mjs <ROOMCODE> [TEAM] [serverUrl]
//   e.g. node scripts/bot.mjs ABCDEF MI http://localhost:3000
import { io } from 'socket.io-client';

const [code, team = 'MI', url = 'http://localhost:3000'] = process.argv.slice(2);
if (!code) {
  console.log('Usage: node scripts/bot.mjs <ROOMCODE> [TEAM] [serverUrl]');
  process.exit(1);
}
const token = 'bot' + team.padEnd(12, 'x');
const s = io(url, { transports: ['websocket'] });
let lastPlayer = null;
let budget = 0;

s.on('connect', () => {
  s.emit('room:join', { code, name: `Bot ${team}`, token }, (r) => {
    if (!r.ok) return console.error('join failed:', r.error), process.exit(1);
    s.emit('team:pick', { teamId: team }, (r2) => console.log(r2.ok ? `Joined ${code} as ${team}` : r2.error));
  });
});

s.on('state', (st) => {
  const c = st.current;
  if (st.phase === 'results') return console.log('Auction over'), process.exit(0);
  if (!c || c.status !== 'bidding' || st.paused || c.bidder === team) return;
  if (c.playerId !== lastPlayer) {
    lastPlayer = c.playerId;
    // how much this bot is willing to pay for this player: 1x–4x the opening price
    budget = c.nextBid * (1 + Math.random() * 3);
  }
  if (c.nextBid > budget || Math.random() < 0.15) return;
  setTimeout(() => s.emit('bid', { amount: c.nextBid }, () => {}), 600 + Math.random() * 2200);
});
