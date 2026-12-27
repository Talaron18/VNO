# UNO Online

Real-time multiplayer UNO in the browser. Players create a room, share the 4-letter code (or invite link), and play from any device — phone, tablet or desktop.

## Run it

```bash
npm install
npm start          # http://localhost:3000  (set PORT to change)
npm test           # rules-engine unit tests + socket integration tests
```

To play across devices on the same Wi-Fi, open `http://<your-computer's-LAN-IP>:3000` on each device. To play over the internet, deploy it to any Node host that supports WebSockets (Render, Railway, Fly.io, a VPS, …) — it's a single process with no database.

## Deploy behind nginx

`deploy/` has a ready-made setup: Node listens privately on `127.0.0.1:3000`, and nginx exposes it publicly on port 36354 (change the `listen` lines to use another port). nginx has to *proxy* to Node rather than serve files from a folder, because the game needs the live backend and WebSocket connections.

```bash
git clone https://github.com/Talaron18/VNO.git ~/VNO && cd ~/VNO && npm install --omit=dev

# 1. Keep the Node server running (edit User/WorkingDirectory in the file first)
sudo cp deploy/uno.service /etc/systemd/system/uno.service
sudo systemctl daemon-reload && sudo systemctl enable --now uno

# 2. Put nginx in front of it
sudo cp deploy/nginx-uno.conf /etc/nginx/sites-available/uno
sudo ln -s /etc/nginx/sites-available/uno /etc/nginx/sites-enabled/uno
sudo nginx -t && sudo systemctl reload nginx

# 3. Open the port (plus router port-forwarding / cloud security group if applicable)
sudo ufw allow 36354/tcp
```

Players then open `http://<server-ip>:36354`. Without systemd, `HOST=127.0.0.1 PORT=3000 npm start` works too.

### HTTPS

Use `deploy/nginx-uno-https.conf` instead of `nginx-uno.conf`: point `ssl_certificate` / `ssl_certificate_key` at your certificate and copy it over `/etc/nginx/sites-available/uno`. Plain `http://` requests on the same port are redirected to `https://`. The app needs no changes — the browser automatically switches to secure WebSockets (`wss://`).

## Home page for the whole site

`home/` holds a painted trail home page that links each tool on this domain: Uno, the song landscape and more.
`deploy/nginx-trail.conf` serves it at `/`, moves the game to `/uno/` (no code change; old `/?room=` links still work)
and sends `/song/` to the song landscape on `127.0.0.1:8000`.

```bash
cd ~/VNO && git pull
sudo openssl x509 -in /etc/nginx/ssl/shell.kenxu.top/cert.pem -noout -enddate   # must be in the future
sudo mkdir -p /var/www/trail && sudo cp -r home/. /var/www/trail/
sudo cp /etc/nginx/sites-available/uno ~/uno.nginx.bak                          # for a rollback
sudo cp deploy/nginx-trail.conf /etc/nginx/sites-available/uno
sudo nginx -t && sudo systemctl reload nginx
```

Rollback: `sudo cp ~/uno.nginx.bak /etc/nginx/sites-available/uno && sudo nginx -t && sudo systemctl reload nginx`

The links live in the `STOPS` list near the end of `home/index.html`.
While nothing answers on port 8000, `/song/` shows `home/trail/offline.html`.

To serve the song landscape from your own computer instead of the server, keep `python server.py` running there and open a tunnel:

```bash
ssh -N -o ServerAliveInterval=30 -R 127.0.0.1:8000:127.0.0.1:8000 main@<server>
```

Set `ACCESS_CODE` before sharing the link, because every story costs money on the language model key.

## How it works

```
server/
  game.js    Pure UNO rules engine (deck, turns, actions, UNO calls, scoring). No I/O.
  index.js   Express (serves public/) + Socket.IO: rooms, sessions, reconnects.
public/
  index.html, style.css, client.js   Frontend (vanilla JS, no build step).
test/        node:test suites.
```

- **The server is authoritative.** Clients send intents (`play`, `draw`, `pass`, `uno`, `catch`); the server validates them against the rules and sends each player a personalised state. You only ever receive your own hand, so nobody can peek at other cards from dev tools.
- **Reconnects:** each player gets a secret session token (kept in `sessionStorage`). Refresh the page or drop off Wi-Fi and you rejoin with the same hand. If a disconnected player's turn comes up, the server auto-draws/passes for them after 15s; players offline for 3 minutes are removed.
- **Rooms** hold 2–10 players. People who join mid-round spectate and are dealt in next round. If the host leaves, host passes to someone else.

### Socket API

| Client → server | Payload |
| --- | --- |
| `create` | `{ name }` → ack `{ ok, code, token }` |
| `join` | `{ code, name }` → ack `{ ok, code, token }` |
| `resume` | `{ code, token }` |
| `start` | – (host; starts a new round) |
| `play` | `{ cardId, color? }` (`color` required for wilds) |
| `draw`, `pass`, `uno`, `catch`, `leave` | – |
| `chat` | `{ text }` |

The server pushes `state` (full per-player view) after every change. Every request is acknowledged with `{ ok: true }` or `{ ok: false, error }`.

## Rules implemented

Standard 108-card deck, 7 cards each, first discard is always a number card.

- Match the top card by color or symbol; Wild / Wild Draw Four can always be played.
- **Skip**, **Reverse** (acts as Skip with 2 players), **Draw Two**, **Wild Draw Four** — the victim draws and loses their turn.
- If you draw a playable card you may play *that* card or pass; otherwise your turn ends.
- **UNO:** press UNO when you're about to play your second-to-last card. If you forget, anyone can hit **Catch!** before the next player moves, and you draw 2.
- When the draw pile runs out, the discard pile is reshuffled.
- Round winner scores the cards left in everyone else's hands (numbers = face value, action cards = 20, wilds = 50). Scores carry across rounds.

Simplifications: no stacking of +2/+4, and no Wild Draw Four challenge.
