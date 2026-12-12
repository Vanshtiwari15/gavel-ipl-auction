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

## Bot mode (fewer than 10 friends)

Not 10 of you? Tick **"Fill empty teams with smart bots"** under *Create a room* on the home page,
or set **Empty teams → Fill with smart bots** in the lobby rules (host only). The host can then
start as soon as they have picked a team; every franchise nobody picked gets a computer owner
(e.g. 5 friends + 5 bots).

- Bots value each player from his base price, IPL experience, capped status and set; then adjust
  for what their squad still needs (batters, keepers, all-rounders, pace, spin, overseas slots),
  how much money is left in the room against the players still to come, and a reserve so they can
  always finish a playable XI. They never blow the purse on one man while many slots are open.
- Each bot has a personality (Aggressive, Balanced or Moneyball), a soft spot for players who
  played for its franchise, and a little randomness, so bots don't all stop at the same price.
- They bid fast and jump a few steps while a player is cheap, slow down near their limit, and
  sometimes snipe in the last seconds.
- A friend who arrives late can take over a bot's team (squad and purse) from *Grab a free team*.
  A friend who leaves mid-auction is replaced by a bot. If every human owner disconnects, the
  auction pauses: bots never play on alone.
- Code: `src/bots.js` (valuation and bidding), bot hooks in `src/room.js`; `test/bots.mjs` checks it.

## Player database

`src/players.json` holds every man who has **played at least one official IPL match** and has
**played professional cricket on or after 1 Jan 2025** (413 players when built on 11 Dec 2026).
In the lobby, the host chooses Quick (91 stars), Full (184) or Mega (all of them).

Each record has: id, full name, slug, country, Indian/overseas, primary role (Batter, Bowler,
All-rounder, Wicketkeeper; plus fast/spin for bowlers), category, capped/uncapped, batting and
bowling style, IPL teams, IPL seasons, IPL matches, professional status (date of the last match),
eligibility, base price, photo URL, photo source page, photo licence and author, and a
`verification` block that says where each fact came from.

Where the data comes from:

| Fact | Source |
|---|---|
| IPL matches, teams, seasons | Cricsheet IPL scorecards 2008–2026 (cricsheet.org, Open Data Commons Attribution) |
| Active since 1 Jan 2025 | Cricsheet men's matches of 2025–26: internationals, IPL, SMAT and the T20 leagues it covers |
| Capped | Cricsheet Test/ODI/T20I scorecards; for Afghanistan (not in Cricsheet), Wikipedia infobox debut dates |
| Full name, country | Wikipedia article title, Wikidata, most recent international side |
| Role | Existing game data, else Wikipedia infobox, else IPL stats |
| Photo, licence, author | Wikimedia Commons (only freely licensed photos) |

Limits to know:
- A player who played only first-class or List A cricket since 2025 (e.g. Ranji Trophy only) is
  not seen by Cricsheet. He goes to `src/players-review.json` (396 players) instead of the pool,
  together with genuinely retired players. Move a player over by hand once his status is checked.
- A retirement announced after a player's last match is not detected.
- 10 bowlers have no bowling style on record and are listed as fast bowlers (`role_source` says
  "pace assumed"). 3 recent uncapped players keep their scorecard short name (`name` verification
  "unverified").
- Base prices for players new to the game follow a rule: capped 60+ IPL matches ₹2 Cr, 25+ ₹1.5 Cr,
  10+ ₹1 Cr, else ₹75 L; uncapped 25+ matches ₹50 L, else ₹30 L. Players already in the game kept
  their old price and set.

To rebuild it (needs Python 3 and the Cricsheet files `ipl_json`, `2025_male_json`,
`2026_male_json`, `tests_male_json`, `odis_male_json`, `t20s_male_json` unzipped into
`<work>/cricsheet/x/<name>/`, plus `people.csv` in `<work>/cricsheet/`), run the scripts in
`scripts/players/` in order (`stage1.py` … `stage5.py`); each one's docstring gives its inputs.
`test/players.mjs` checks the result.

## Customize

- Teams and sets: `src/data.js`; players and base prices: `src/players.json` (prices in lakhs, 100 = ₹1 Cr)
- Rule options and defaults: `SETTING_OPTIONS` / `DEFAULT_SETTINGS` in `src/room.js`
- Buying limits (optional, host turns them on in the lobby): at most ₹80 Cr and 8 players from
  Marquee Set 1, and only one buy of ₹25 Cr or more per team. Bots follow them too. See `RULES`
  in `src/room.js`.
- Voice chat: the 🎙 button in the top bar (up to 12 people). Audio goes straight between
  browsers (WebRTC); the server only passes connection messages (`src/voice.js`). A free public
  STUN server is used. Some mobile networks block direct connections: then set a TURN relay with
  the `TURN_URL`, `TURN_USER` and `TURN_PASS` environment variables.
- Strategic break: after every 50 players (sold or unsold) the auction stops for 2 minutes, shows
  everyone sold so far and plays the lobby song; the host can end it early. Change with the
  `BREAK_EVERY` (players) and `BREAK_MS` (milliseconds) environment variables.
- Bid increments: `increment()` in `src/room.js` (and its copy in `public/app.js`)

## How it works

```
public/        static frontend (vanilla JS, no build step)
  index.html   shell
  app.js       views: home, lobby, auction, results; socket client
  styles.css
src/room.js    auction engine: rules, timers, bids, state snapshots
src/data.js    teams, sets; loads the player pool
src/players.json         player database (see "Player database")
src/players-review.json  IPL players held back: not active since 2025, or not verifiable
scripts/players/         Python scripts that build players.json from Cricsheet, Wikidata, Wikipedia
server.js      Express + Socket.IO, room registry, cleanup of idle rooms
```

The server is authoritative. Each change broadcasts a full room snapshot with the server time and
the bid deadline (`endsAt`). Clients only draw the countdown. Each browser keeps a random token in
`localStorage`, which is how a reconnecting player gets their seat back.
