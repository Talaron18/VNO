'use strict';

const COLORS = ['red', 'yellow', 'green', 'blue'];
const HAND_SIZE = 7;
const LOG_LIMIT = 50;

const CARD_NAMES = {
  skip: 'Skip',
  reverse: 'Reverse',
  draw2: 'Draw Two',
  wild: 'Wild',
  wild4: 'Wild Draw Four',
};

class GameError extends Error {}

function buildDeck() {
  const deck = [];
  let id = 0;
  for (const color of COLORS) {
    deck.push({ id: id++, color, value: '0' });
    for (let n = 1; n <= 9; n++) {
      deck.push({ id: id++, color, value: String(n) });
      deck.push({ id: id++, color, value: String(n) });
    }
    for (const value of ['skip', 'reverse', 'draw2']) {
      deck.push({ id: id++, color, value });
      deck.push({ id: id++, color, value });
    }
  }
  for (let k = 0; k < 4; k++) {
    deck.push({ id: id++, color: 'wild', value: 'wild' });
    deck.push({ id: id++, color: 'wild', value: 'wild4' });
  }
  return deck;
}

function shuffle(arr, rng = Math.random) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

const isNumber = (card) => /^\d$/.test(card.value);

function cardPoints(card) {
  if (isNumber(card)) return Number(card.value);
  return card.color === 'wild' ? 50 : 20;
}

function describe(card) {
  const name = CARD_NAMES[card.value] || card.value;
  if (card.color === 'wild') return name;
  return `${card.color[0].toUpperCase()}${card.color.slice(1)} ${name}`;
}

const mod = (a, n) => ((a % n) + n) % n;

class Game {
  /**
   * @param {{id: string, name: string}[]} players in seating order
   */
  constructor(players, { rng = Math.random } = {}) {
    if (players.length < 2) throw new GameError('You need at least 2 players to start.');
    this.rng = rng;
    this.players = players.map((p) => ({ id: p.id, name: p.name, hand: [], saidUno: false }));
    this.drawPile = shuffle(buildDeck(), rng);
    this.discardPile = [];
    this.direction = 1;
    this.currentIndex = 0;
    this.color = null;
    this.hasDrawn = false; // current player drew a playable card and may play it or pass
    this.drawnCardId = null;
    this.unoVulnerable = null; // id of a player who is down to one card without calling UNO
    this.over = false;
    this.winnerId = null;
    this.roundPoints = 0;
    this.log = [];
    this.logSeq = 0;

    for (let i = 0; i < HAND_SIZE; i++) {
      for (const p of this.players) p.hand.push(this.drawPile.pop());
    }

    // Open on a number card; action cards are tucked back under the pile.
    let start = this.drawPile.pop();
    while (!isNumber(start)) {
      this.drawPile.unshift(start);
      start = this.drawPile.pop();
    }
    this.discardPile.push(start);
    this.color = start.color;
    this.currentIndex = Math.floor(rng() * this.players.length);
    this.addLog(`Starting card is ${describe(start)}. ${this.currentPlayer.name} goes first.`);
  }

  get currentPlayer() {
    return this.players[this.currentIndex];
  }

  get topCard() {
    return this.discardPile[this.discardPile.length - 1];
  }

  player(id) {
    return this.players.find((p) => p.id === id);
  }

  addLog(text) {
    this.log.push({ id: ++this.logSeq, text, at: Date.now() });
    if (this.log.length > LOG_LIMIT) this.log.shift();
  }

  canPlay(card) {
    return card.color === 'wild' || card.color === this.color || card.value === this.topCard.value;
  }

  // The player `steps` seats away in the current direction.
  peek(steps) {
    return this.players[mod(this.currentIndex + this.direction * steps, this.players.length)];
  }

  advance(steps = 1) {
    this.currentIndex = mod(this.currentIndex + this.direction * steps, this.players.length);
    this.hasDrawn = false;
    this.drawnCardId = null;
  }

  assertTurn(playerId) {
    if (this.over) throw new GameError('The round is over.');
    if (this.currentPlayer.id !== playerId) throw new GameError("It's not your turn.");
  }

  // Any action by someone else closes the window for catching a missed UNO.
  closeUnoWindow(actorId) {
    if (this.unoVulnerable && this.unoVulnerable !== actorId) this.unoVulnerable = null;
  }

  drawCards(player, count) {
    const drawn = [];
    for (let i = 0; i < count; i++) {
      if (this.drawPile.length === 0) this.reshuffle();
      if (this.drawPile.length === 0) break;
      const card = this.drawPile.pop();
      player.hand.push(card);
      drawn.push(card);
    }
    if (drawn.length) {
      player.saidUno = false;
      if (this.unoVulnerable === player.id) this.unoVulnerable = null;
    }
    return drawn;
  }

  reshuffle() {
    if (this.discardPile.length <= 1) return;
    const top = this.discardPile.pop();
    this.drawPile = shuffle(this.discardPile, this.rng);
    this.discardPile = [top];
    this.addLog('The discard pile was shuffled into a new draw pile.');
  }

  play(playerId, cardId, chosenColor) {
    this.assertTurn(playerId);
    const p = this.currentPlayer;
    const idx = p.hand.findIndex((c) => c.id === cardId);
    if (idx === -1) throw new GameError("You don't have that card.");
    const card = p.hand[idx];
    if (this.hasDrawn && card.id !== this.drawnCardId) {
      throw new GameError('After drawing you can only play the card you drew, or pass.');
    }
    if (!this.canPlay(card)) throw new GameError("That card doesn't match the color or symbol.");
    if (card.color === 'wild' && !COLORS.includes(chosenColor)) throw new GameError('Pick a color for your wild card.');

    this.closeUnoWindow(playerId);
    p.hand.splice(idx, 1);
    this.discardPile.push(card);
    this.color = card.color === 'wild' ? chosenColor : card.color;
    this.addLog(`${p.name} played ${describe(card)}${card.color === 'wild' ? ` and chose ${chosenColor}` : ''}.`);

    if (p.hand.length === 1 && !p.saidUno) this.unoVulnerable = p.id;

    let steps = 1;
    switch (card.value) {
      case 'skip':
        this.addLog(`${this.peek(1).name} is skipped.`);
        steps = 2;
        break;
      case 'reverse':
        if (this.players.length === 2) {
          this.addLog(`${this.peek(1).name} is skipped.`);
          steps = 2;
        } else {
          this.direction *= -1;
          this.addLog('Play direction reversed.');
        }
        break;
      case 'draw2':
      case 'wild4': {
        const victim = this.peek(1);
        const n = card.value === 'draw2' ? 2 : 4;
        this.drawCards(victim, n);
        this.addLog(`${victim.name} draws ${n} and is skipped.`);
        steps = 2;
        break;
      }
    }

    if (p.hand.length === 0) {
      this.finish(p);
      return;
    }
    this.advance(steps);
  }

  draw(playerId) {
    this.assertTurn(playerId);
    if (this.hasDrawn) throw new GameError('You already drew — play that card or pass.');
    this.closeUnoWindow(playerId);
    const p = this.currentPlayer;
    const [card] = this.drawCards(p, 1);
    if (!card) {
      this.addLog(`${p.name} couldn't draw (no cards left) and passed.`);
      this.advance(1);
    } else if (this.canPlay(card)) {
      this.hasDrawn = true;
      this.drawnCardId = card.id;
      this.addLog(`${p.name} drew a card.`);
    } else {
      this.addLog(`${p.name} drew a card and passed.`);
      this.advance(1);
    }
  }

  pass(playerId) {
    this.assertTurn(playerId);
    if (!this.hasDrawn) throw new GameError('You have to draw a card before passing.');
    this.addLog(`${this.currentPlayer.name} passed.`);
    this.advance(1);
  }

  callUno(playerId) {
    if (this.over) throw new GameError('The round is over.');
    const p = this.player(playerId);
    if (!p) throw new GameError("You're not in this round.");
    const isTurn = this.currentPlayer.id === playerId;
    if (!(p.hand.length === 1 || (p.hand.length === 2 && isTurn))) {
      throw new GameError('Call UNO when you are about to play your second-to-last card.');
    }
    if (p.saidUno) return;
    p.saidUno = true;
    if (this.unoVulnerable === p.id) this.unoVulnerable = null;
    this.addLog(`${p.name} shouts "UNO!"`);
  }

  catchUno(catcherId) {
    if (this.over) throw new GameError('The round is over.');
    const catcher = this.player(catcherId);
    if (!catcher) throw new GameError("You're not in this round.");
    const target = this.unoVulnerable && this.player(this.unoVulnerable);
    if (!target) throw new GameError('Nobody to catch right now.');
    if (target.id === catcherId) throw new GameError("You can't catch yourself — call UNO!");
    this.unoVulnerable = null;
    this.drawCards(target, 2);
    this.addLog(`${catcher.name} caught ${target.name} not saying UNO! ${target.name} draws 2.`);
  }

  // Used when a disconnected player's turn comes up.
  autoTurn(playerId) {
    if (this.over || this.currentPlayer.id !== playerId) return;
    if (!this.hasDrawn) this.draw(playerId);
    if (!this.over && this.currentPlayer.id === playerId && this.hasDrawn) this.pass(playerId);
  }

  finish(winner) {
    this.over = true;
    this.winnerId = winner.id;
    this.unoVulnerable = null;
    this.roundPoints = this.players.reduce((sum, p) => sum + p.hand.reduce((s, c) => s + cardPoints(c), 0), 0);
    this.addLog(`${winner.name} wins the round and scores ${this.roundPoints} points!`);
  }

  removePlayer(playerId) {
    const idx = this.players.findIndex((p) => p.id === playerId);
    if (idx === -1) return;
    const [p] = this.players.splice(idx, 1);
    this.drawPile.unshift(...p.hand);
    if (this.unoVulnerable === playerId) this.unoVulnerable = null;
    this.addLog(`${p.name} left the round.`);
    if (this.over) return;

    if (this.players.length < 2) {
      this.over = true;
      this.winnerId = this.players[0] ? this.players[0].id : null;
      this.roundPoints = 0;
      this.addLog('Not enough players left — round over.');
      return;
    }
    if (idx < this.currentIndex) {
      this.currentIndex--;
    } else if (idx === this.currentIndex) {
      // The turn goes to whoever would have been next.
      this.currentIndex = this.direction === 1 ? idx % this.players.length : mod(idx - 1, this.players.length);
      this.hasDrawn = false;
      this.drawnCardId = null;
    }
  }

  stateFor(viewerId) {
    const me = this.player(viewerId);
    const myTurn = !this.over && this.currentPlayer.id === viewerId;
    return {
      players: this.players.map((p) => ({
        id: p.id,
        name: p.name,
        cardCount: p.hand.length,
        saidUno: p.saidUno,
        hand: this.over ? p.hand : undefined, // hands are revealed at round end
      })),
      hand: me
        ? me.hand.map((c) => ({
            ...c,
            playable: myTurn && this.canPlay(c) && (!this.hasDrawn || c.id === this.drawnCardId),
          }))
        : null,
      topCard: this.topCard,
      color: this.color,
      direction: this.direction,
      drawPileCount: this.drawPile.length,
      currentPlayerId: this.over ? null : this.currentPlayer.id,
      hasDrawn: myTurn && this.hasDrawn,
      drawnCardId: myTurn ? this.drawnCardId : null,
      unoVulnerable: this.unoVulnerable,
      over: this.over,
      winnerId: this.winnerId,
      roundPoints: this.roundPoints,
      log: this.log.slice(-20),
    };
  }
}

module.exports = { Game, GameError, COLORS, buildDeck, cardPoints, describe };
