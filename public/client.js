/* global io */
'use strict';

const socket = io();
const $ = (sel) => document.querySelector(sel);
const SESSION_KEY = 'uno-session';
const NAME_KEY = 'uno-name';
const SYMBOLS = { skip: '⊘', reverse: '⇄', draw2: '+2', wild: 'W', wild4: '+4' };
const AVATAR_COLORS = ['#e63946', '#1f6feb', '#2a9d55', '#f4a20d', '#8b5cf6', '#ec4899', '#0ea5e9', '#f97316', '#14b8a6', '#64748b'];

let state = null;
let lastTopCardId = null;
let lastLogId = 0;
let pendingWildId = null;

// ---------- helpers ----------

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function toast(message, type = 'info') {
  const t = el('div', `toast ${type}`, message);
  const box = $('#toasts');
  box.appendChild(t);
  while (box.children.length > 3) box.firstChild.remove();
  setTimeout(() => t.remove(), 3200);
}

function send(event, payload = {}) {
  return new Promise((resolve) => {
    socket.emit(event, payload, (res) => {
      if (!res || !res.ok) toast((res && res.error) || 'Something went wrong.', 'error');
      resolve(res || { ok: false });
    });
  });
}

function saveSession(code, token) {
  sessionStorage.setItem(SESSION_KEY, JSON.stringify({ code, token }));
  history.replaceState(null, '', `?room=${code}`);
}

function clearSession() {
  sessionStorage.removeItem(SESSION_KEY);
  history.replaceState(null, '', location.pathname);
}

function avatar(player, index) {
  const a = el('span', 'avatar', player.name[0].toUpperCase());
  a.style.background = AVATAR_COLORS[index % AVATAR_COLORS.length];
  return a;
}

function cardEl(card, tag = 'div') {
  const node = el(tag, `card ${card.color}`);
  const sym = SYMBOLS[card.value] || card.value;
  const oval = el('span', 'oval');
  oval.appendChild(el('span', 'sym', sym));
  node.append(el('span', 'corner tl', sym), oval, el('span', 'corner br', sym));
  node.setAttribute('aria-label', `${card.color} ${card.value}`);
  return node;
}

function showScreen(id) {
  for (const s of document.querySelectorAll('.screen')) s.classList.toggle('hidden', s.id !== id);
}

const nameOf = (id) => (state.players.find((p) => p.id === id) || {}).name || 'Someone';

// ---------- rendering ----------

function render() {
  if (!state) {
    showScreen('home');
    $('#color-picker').classList.add('hidden');
    $('#round-over').classList.add('hidden');
    return;
  }
  if (!state.game) {
    showScreen('lobby');
    renderLobby();
  } else {
    showScreen('game');
    renderGame();
  }
}

function renderLobby() {
  const isHost = state.you === state.hostId;
  $('#lobby-code').textContent = state.code;
  $('#lobby-count').textContent = `(${state.players.length}/10)`;
  const list = $('#lobby-players');
  list.replaceChildren();
  state.players.forEach((p, i) => {
    const li = el('li', p.online ? '' : 'dot-offline');
    li.append(avatar(p, i), el('span', '', p.name + (p.id === state.you ? ' (you)' : '')));
    const tags = [p.id === state.hostId && 'host', !p.online && 'offline'].filter(Boolean);
    if (tags.length) li.appendChild(el('span', 'tag', tags.join(' · ')));
    list.appendChild(li);
  });
  const enough = state.players.filter((p) => p.online).length >= 2;
  $('#start-btn').classList.toggle('hidden', !isHost);
  $('#start-btn').disabled = !enough;
  $('#lobby-hint').textContent = !enough
    ? 'Share the code — you need at least 2 players.'
    : isHost
      ? 'Everyone in? Start when ready.'
      : `Waiting for ${nameOf(state.hostId)} to start…`;
}

function renderGame() {
  const g = state.game;
  const me = g.players.find((p) => p.id === state.you);
  const myTurn = g.currentPlayerId === state.you;
  const online = new Map(state.players.map((p) => [p.id, p.online]));

  $('#game-code').textContent = state.code;
  $('#round-label').textContent = `Round ${state.round}`;

  // Opponents, listed in turn order starting after me.
  const opp = $('#opponents');
  opp.replaceChildren();
  const myIdx = Math.max(0, g.players.findIndex((p) => p.id === state.you));
  const ordered = g.players.slice(myIdx + 1).concat(g.players.slice(0, myIdx)).filter((p) => p.id !== state.you);
  for (const p of ordered) {
    const box = el('div', 'opponent');
    if (p.id === g.currentPlayerId) box.classList.add('current');
    if (online.get(p.id) === false) box.classList.add('offline');
    box.appendChild(el('span', 'name', p.name + (online.get(p.id) === false ? ' (offline)' : '')));
    const mini = el('div', 'mini-hand');
    for (let i = 0; i < Math.min(p.cardCount, 10); i++) mini.appendChild(el('span', 'mini-card'));
    box.appendChild(mini);
    box.appendChild(el('span', 'count', `${p.cardCount} card${p.cardCount === 1 ? '' : 's'}`));
    if (p.cardCount === 1 && p.saidUno) box.appendChild(el('span', 'uno-flag', 'UNO'));
    opp.appendChild(box);
  }

  // Piles
  const discard = $('#discard');
  discard.replaceChildren();
  const top = cardEl(g.topCard);
  if (g.topCard.id !== lastTopCardId) {
    top.classList.add('fresh');
    lastTopCardId = g.topCard.id;
  }
  discard.appendChild(top);
  const ring = el('span', 'color-ring');
  ring.style.borderColor = `var(--${g.color})`;
  discard.appendChild(ring);
  $('#color-label').textContent = `Color: ${g.color}`;
  $('#draw-count').textContent = `${g.drawPileCount} left`;
  $('#direction').classList.toggle('ccw', g.direction === -1);

  const canDraw = myTurn && !g.hasDrawn;
  $('#draw-pile').disabled = !canDraw;
  $('#draw-pile').classList.toggle('can-draw', canDraw && !g.hand.some((c) => c.playable));

  // Status line
  const status = $('#status');
  status.classList.toggle('your-turn', myTurn);
  if (g.over) status.textContent = 'Round over';
  else if (!me) status.textContent = `You're watching — you'll be dealt in next round. ${nameOf(g.currentPlayerId)}'s turn.`;
  else if (myTurn) status.textContent = g.hasDrawn ? 'Play the card you drew, or pass.' : 'Your turn!';
  else status.textContent = `${nameOf(g.currentPlayerId)}'s turn`;

  // Actions
  const unoBtn = $('#uno-btn');
  const canUno = me && !g.over && !me.saidUno && (me.cardCount === 1 || (me.cardCount === 2 && myTurn));
  unoBtn.classList.toggle('hidden', !me);
  unoBtn.disabled = !canUno;
  $('#catch-btn').classList.toggle('hidden', !me || !g.unoVulnerable || g.unoVulnerable === state.you);
  if (g.unoVulnerable && g.unoVulnerable !== state.you) $('#catch-btn').textContent = `Catch ${nameOf(g.unoVulnerable)}!`;
  $('#pass-btn').classList.toggle('hidden', !g.hasDrawn);

  // My hand
  const hand = $('#hand');
  hand.replaceChildren();
  hand.classList.toggle('my-turn', myTurn);
  if (!g.hand) {
    hand.appendChild(el('p', 'spectating', 'Spectating this round'));
  } else {
    for (const card of g.hand) {
      const c = cardEl(card, 'button');
      if (card.playable) c.classList.add('playable');
      else c.disabled = !myTurn;
      if (card.id === g.drawnCardId) c.classList.add('drawn');
      c.addEventListener('click', () => onCardClick(card));
      hand.appendChild(c);
    }
  }

  renderSide();
  renderRoundOver();
  announceNewLog(g.log);
}

function renderSide() {
  const board = $('#scoreboard');
  board.replaceChildren();
  [...state.players]
    .sort((a, b) => b.score - a.score)
    .forEach((p) => {
      const li = el('li');
      li.append(el('span', '', `${p.name}${p.id === state.you ? ' (you)' : ''}`), el('b', '', `${p.score} pts`));
      board.appendChild(li);
    });

  // Merge game log and chat into one feed, oldest first.
  const feed = $('#feed');
  const nearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 40;
  feed.replaceChildren();
  const entries = [...state.game.log.map((e) => ({ ...e, game: true })), ...state.chat].sort((x, y) => x.at - y.at);
  for (const msg of entries) {
    if (msg.game) {
      feed.appendChild(el('li', 'game', msg.text));
    } else if (msg.system) {
      feed.appendChild(el('li', 'system', msg.text));
    } else {
      const li = el('li');
      li.append(el('b', '', `${msg.name}: `), document.createTextNode(msg.text));
      feed.appendChild(li);
    }
  }
  if (nearBottom) feed.scrollTop = feed.scrollHeight;
}

function renderRoundOver() {
  const g = state.game;
  const modal = $('#round-over');
  modal.classList.toggle('hidden', !g.over);
  if (!g.over) return;
  const winner = g.winnerId === state.you ? 'You win!' : `${nameOf(g.winnerId)} wins!`;
  $('#winner-title').textContent = g.winnerId ? `🎉 ${winner}` : 'Round ended';
  $('#winner-sub').textContent = g.roundPoints ? `+${g.roundPoints} points from the cards left in other hands` : '';

  const list = $('#final-hands');
  list.replaceChildren();
  for (const p of g.players) {
    const li = el('li');
    const who = el('div', 'who');
    const score = (state.players.find((sp) => sp.id === p.id) || {}).score || 0;
    who.append(el('span', '', p.name + (p.id === g.winnerId ? ' 🏆' : '')), el('span', 'muted', `${score} pts total`));
    const cards = el('div', 'cards');
    for (const c of p.hand || []) cards.appendChild(cardEl(c));
    if (!p.hand || !p.hand.length) cards.appendChild(el('span', 'muted', 'No cards left'));
    li.append(who, cards);
    list.appendChild(li);
  }
  const host = state.players.find((p) => p.id === state.hostId);
  const canStart = state.you === state.hostId || !host || !host.online;
  $('#next-round-btn').classList.toggle('hidden', !canStart);
  $('#next-round-hint').textContent = canStart ? '' : `Waiting for ${nameOf(state.hostId)} to start the next round…`;
}

// Pop a toast for game events that happen to you, so they're hard to miss.
function announceNewLog(log) {
  const me = state.players.find((p) => p.id === state.you);
  for (const entry of log) {
    if (entry.id <= lastLogId) continue;
    if (lastLogId && me && entry.text.includes(me.name) && /draws|caught|skipped/.test(entry.text)) toast(entry.text);
  }
  if (log.length) lastLogId = log[log.length - 1].id;
}

// ---------- actions ----------

function onCardClick(card) {
  if (!card.playable) {
    if (state.game.currentPlayerId === state.you) toast("That card can't be played right now.", 'error');
    return;
  }
  if (card.color === 'wild') {
    pendingWildId = card.id;
    $('#color-picker').classList.remove('hidden');
    return;
  }
  send('play', { cardId: card.id });
}

for (const swatch of document.querySelectorAll('.swatch')) {
  swatch.addEventListener('click', () => {
    $('#color-picker').classList.add('hidden');
    if (pendingWildId !== null) send('play', { cardId: pendingWildId, color: swatch.dataset.color });
    pendingWildId = null;
  });
}
$('#cancel-color').addEventListener('click', () => {
  pendingWildId = null;
  $('#color-picker').classList.add('hidden');
});

$('#draw-pile').addEventListener('click', () => send('draw'));
$('#pass-btn').addEventListener('click', () => send('pass'));
$('#uno-btn').addEventListener('click', () => send('uno'));
$('#catch-btn').addEventListener('click', () => send('catch'));
$('#start-btn').addEventListener('click', () => send('start'));
$('#next-round-btn').addEventListener('click', () => send('start'));
$('#toggle-side-btn').addEventListener('click', () => $('#side').classList.toggle('open'));

$('#chat-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $('#chat-input');
  if (input.value.trim()) send('chat', { text: input.value });
  input.value = '';
});

for (const btn of document.querySelectorAll('.leave-btn')) {
  btn.addEventListener('click', async () => {
    if (state && state.game && !state.game.over && !confirm('Leave the game in progress?')) return;
    await send('leave');
    clearSession();
    state = null;
    render();
  });
}

function getName() {
  const name = $('#name-input').value.trim();
  if (!name) {
    toast('Please enter your name first.', 'error');
    $('#name-input').focus();
    return null;
  }
  localStorage.setItem(NAME_KEY, name);
  return name;
}

$('#create-btn').addEventListener('click', async () => {
  const name = getName();
  if (!name) return;
  const res = await send('create', { name });
  if (res.ok) saveSession(res.code, res.token);
});

async function join() {
  const name = getName();
  const code = $('#code-input').value.trim().toUpperCase();
  if (!name) return;
  if (code.length !== 4) return toast('Enter the 4-letter room code.', 'error');
  const res = await send('join', { code, name });
  if (res.ok) saveSession(res.code, res.token);
}
$('#join-btn').addEventListener('click', join);
$('#code-input').addEventListener('keydown', (e) => e.key === 'Enter' && join());
$('#name-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') ($('#code-input').value.trim() ? join() : $('#create-btn').click());
});

$('#copy-link-btn').addEventListener('click', async () => {
  const link = `${location.origin}${location.pathname}?room=${state.code}`;
  try {
    await navigator.clipboard.writeText(link);
    toast('Invite link copied!');
  } catch {
    prompt('Copy this link:', link);
  }
});

// ---------- socket wiring ----------

socket.on('state', (s) => {
  state = s;
  render();
});

socket.on('kicked', (msg) => {
  state = null;
  render();
  toast(msg, 'error');
});

// On (re)connect, pick up where we left off if this tab was in a room.
socket.on('connect', () => {
  const saved = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
  if (!saved) return;
  socket.emit('resume', saved, (res) => {
    if (!res.ok) {
      clearSession();
      state = null;
      render();
    }
  });
});

socket.on('disconnect', () => toast('Connection lost — reconnecting…', 'error'));

// Prefill from storage / invite link.
$('#name-input').value = localStorage.getItem(NAME_KEY) || '';
const roomParam = new URLSearchParams(location.search).get('room');
if (roomParam) $('#code-input').value = roomParam.toUpperCase().slice(0, 4);
render();
