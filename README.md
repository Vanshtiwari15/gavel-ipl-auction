# Gavel — IPL Mock Auction with Friends

A real-time IPL mock auction you can play with friends in the browser. No sign-up.
Create a room, share the link, everyone picks a franchise and bids live.

## Features

- **Rooms with 6-letter codes**: invite link, WhatsApp share, up to 10 franchises plus spectators
- **Real auction rules**: purse, max squad size, overseas limit, IPL-style bid increments, jump bids
- **Auction sets**: Marquee → capped → uncapped, shuffled within each set. Quick (~90 stars) or Full (~190) pool
- **Accelerated round**: unsold players come back once at the end
- **Host controls**: pause/resume, hammer now, end auction, remove player, restart with the same room
- **Doesn't hang**: the server owns the clock and state. Refresh, network drops or a backgrounded phone put you straight back in your seat with the same team. If every team owner disconnects, the auction pauses itself
- **Late joiners** can grab a free team mid-auction
- Live chat, emoji reactions, sounds, "going once / going twice", confetti when you sign someone
- Results: every squad by role, most expensive buy, biggest bidding war, steal of the night, copyable summary
- Mobile-first: sticky bid bar at the bottom on phones, <kbd>Space</kbd> to bid on desktop

## Run locally

```bash
npm install
npm start          # http://localhost:3000
```

To play on the same Wi-Fi, friends open `http://<your-computer-ip>:3000`.

Test opponent (bids by itself):

```bash
node scripts/bot.mjs ROOMCODE MI            # local
node scripts/bot.mjs ROOMCODE RCB https://your-app.onrender.com
```

Automated multiplayer test: `npm test`

## Deploy for free (Render)

1. Push this folder to a GitHub repo.
2. Go to <https://render.com>, sign in with GitHub, then **New → Blueprint** and pick the repo.
   `render.yaml` sets everything up: a free Node web service with a health check.
3. Your game will be at `https://gavel-ipl-auction.onrender.com` (or similar). Share that link.

Free-tier notes:
- The service **sleeps after ~15 min without traffic** (open games keep it awake with their heartbeats). The first visit after that takes ~30–60 s to wake up. Open the site a minute before you start.
- Rooms are kept in memory. They survive refreshes and reconnects, but are lost when the server sleeps, restarts or redeploys. Don't deploy mid-game.

Other free options that support WebSockets: **Koyeb** (free instance) and **Fly.io**. Run `npm start` with the `PORT` env var. Vercel/Netlify won't work: they don't keep WebSocket servers running.

## Customize

- Players, base prices, sets and teams: `src/data.js` (prices in lakhs, 100 = ₹1 Cr)
- Rule options and defaults: `SETTING_OPTIONS` / `DEFAULT_SETTINGS` in `src/room.js`
- Bid increments: `increment()` in `src/room.js` (and its copy in `public/app.js`)

## How it works

```
public/        static frontend (vanilla JS, no build step)
  index.html   shell
  app.js       views: home, lobby, auction, results; socket client
  styles.css
src/room.js    auction engine: rules, timers, bids, state snapshots
src/data.js    teams, sets, player pool
server.js      Express + Socket.IO, room registry, cleanup of idle rooms
```

The server is authoritative. Each change broadcasts a full room snapshot with the server time and
the bid deadline (`endsAt`). Clients only draw the countdown. Each browser keeps a random token in
`localStorage`, which is how a reconnecting player gets their seat back.
