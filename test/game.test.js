'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { Game, GameError, buildDeck } = require('../server/game');

const card = (color, value, id) => ({ id, color, value });

// Builds a game, then rigs hands / top card / turn for a deterministic scenario.
function rigged({ players = 3, hands, top, current = 0, drawPile } = {}) {
  const g = new Game(Array.from({ length: players }, (_, i) => ({ id: `p${i}`, name: `P${i}` })));
  if (hands) hands.forEach((h, i) => (g.players[i].hand = h));
  if (top) {
    g.discardPile = [top];
    g.color = top.color;
  }
  if (drawPile) g.drawPile = drawPile;
  g.currentIndex = current;
  return g;
}

test('deck has 108 cards with the standard composition', () => {
  const deck = buildDeck();
  assert.strictEqual(deck.length, 108);
  assert.strictEqual(deck.filter((c) => c.value === 'wild').length, 4);
  assert.strictEqual(deck.filter((c) => c.value === 'wild4').length, 4);
  assert.strictEqual(deck.filter((c) => c.value === '0').length, 4);
  assert.strictEqual(new Set(deck.map((c) => c.id)).size, 108);
});

test('deal gives 7 cards each and starts on a number card', () => {
  for (let i = 0; i < 50; i++) {
    const g = new Game([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }]);
    assert.ok(g.players.every((p) => p.hand.length === 7));
    assert.match(g.topCard.value, /^\d$/);
    assert.strictEqual(g.drawPile.length + g.discardPile.length + 21, 108);
  }
});

test('rejects out-of-turn and non-matching plays', () => {
  const g = rigged({ hands: [[card('blue', '3', 1), card('red', '7', 2)], [card('red', '1', 3)], [card('red', '2', 4)]], top: card('red', '5', 99) });
  assert.throws(() => g.play('p1', 3), GameError);
  assert.throws(() => g.play('p0', 1), /doesn't match/);
  g.play('p0', 2);
  assert.strictEqual(g.currentPlayer.id, 'p1');
  assert.strictEqual(g.color, 'red');
});

test('matching by symbol changes color', () => {
  const g = rigged({ hands: [[card('blue', '5', 1), card('red', '1', 2)], [], []], top: card('red', '5', 99) });
  g.play('p0', 1);
  assert.strictEqual(g.color, 'blue');
});

test('skip, reverse and draw two', () => {
  let g = rigged({ hands: [[card('red', 'skip', 1), card('red', '1', 2)], [card('red', '1', 3)], [card('red', '1', 4)]], top: card('red', '5', 99) });
  g.play('p0', 1);
  assert.strictEqual(g.currentPlayer.id, 'p2');

  g = rigged({ hands: [[card('red', 'reverse', 1), card('red', '1', 2)], [card('red', '1', 3)], [card('red', '1', 4)]], top: card('red', '5', 99) });
  g.play('p0', 1);
  assert.strictEqual(g.currentPlayer.id, 'p2');
  assert.strictEqual(g.direction, -1);

  g = rigged({ hands: [[card('red', 'draw2', 1), card('red', '1', 2)], [card('red', '1', 3)], [card('red', '1', 4)]], top: card('red', '5', 99) });
  g.play('p0', 1);
  assert.strictEqual(g.players[1].hand.length, 3);
  assert.strictEqual(g.currentPlayer.id, 'p2');
});

test('reverse acts as skip with two players', () => {
  const g = rigged({ players: 2, hands: [[card('red', 'reverse', 1), card('red', '1', 2)], [card('red', '1', 3)]], top: card('red', '5', 99) });
  g.play('p0', 1);
  assert.strictEqual(g.currentPlayer.id, 'p0');
});

test('wild requires a color; wild draw four hits the next player', () => {
  const g = rigged({ hands: [[card('wild', 'wild4', 1), card('red', '1', 2)], [card('red', '1', 3)], [card('red', '1', 4)]], top: card('red', '5', 99) });
  assert.throws(() => g.play('p0', 1), /Pick a color/);
  g.play('p0', 1, 'green');
  assert.strictEqual(g.color, 'green');
  assert.strictEqual(g.players[1].hand.length, 5);
  assert.strictEqual(g.currentPlayer.id, 'p2');
});

test('drawing a playable card lets you play only that card or pass', () => {
  const g = rigged({
    hands: [[card('blue', '1', 1), card('red', '2', 2)], [card('red', '1', 3)], [card('red', '1', 4)]],
    top: card('red', '5', 99),
    drawPile: [card('red', '9', 50)],
  });
  g.draw('p0');
  assert.strictEqual(g.currentPlayer.id, 'p0');
  assert.throws(() => g.draw('p0'), /already drew/);
  assert.throws(() => g.play('p0', 2), /only play the card you drew/);
  g.play('p0', 50);
  assert.strictEqual(g.currentPlayer.id, 'p1');
});

test('drawing an unplayable card ends the turn', () => {
  const g = rigged({
    hands: [[card('blue', '1', 1)], [card('red', '1', 3)], [card('red', '1', 4)]],
    top: card('red', '5', 99),
    drawPile: [card('green', '9', 50)],
  });
  g.draw('p0');
  assert.strictEqual(g.currentPlayer.id, 'p1');
  assert.throws(() => g.pass('p1'), /draw a card before passing/);
});

test('discard pile reshuffles when the draw pile runs out', () => {
  const g = rigged({ hands: [[card('blue', '1', 1)], [], []], top: card('red', '5', 99), drawPile: [] });
  g.discardPile = [card('green', '3', 10), card('green', '4', 11), card('red', '5', 99)];
  g.draw('p0');
  assert.strictEqual(g.discardPile.length, 1);
  assert.strictEqual(g.topCard.id, 99);
  assert.strictEqual(g.players[0].hand.length + g.drawPile.length, 3);
});

test('forgetting UNO can be caught for a 2 card penalty', () => {
  const g = rigged({ hands: [[card('red', '1', 1), card('red', '2', 2)], [card('red', '3', 3)], [card('red', '4', 4)]], top: card('red', '5', 99) });
  g.play('p0', 1);
  assert.strictEqual(g.unoVulnerable, 'p0');
  assert.throws(() => g.catchUno('p0'), /catch yourself/);
  g.catchUno('p2');
  assert.strictEqual(g.players[0].hand.length, 3);
  assert.strictEqual(g.unoVulnerable, null);
});

test('calling UNO before playing protects you', () => {
  const g = rigged({ hands: [[card('red', '1', 1), card('red', '2', 2)], [card('red', '3', 3)], [card('red', '4', 4)]], top: card('red', '5', 99) });
  g.callUno('p0');
  g.play('p0', 1);
  assert.strictEqual(g.unoVulnerable, null);
  assert.throws(() => g.catchUno('p1'), /Nobody/);
});

test('the catch window closes once the next player acts', () => {
  const g = rigged({ hands: [[card('red', '1', 1), card('red', '2', 2)], [card('red', '3', 3), card('red', '6', 5), card('red', '8', 6)], [card('red', '4', 4)]], top: card('red', '5', 99) });
  g.play('p0', 1);
  g.play('p1', 3);
  assert.strictEqual(g.unoVulnerable, null);
});

test('emptying your hand wins and scores the other hands', () => {
  const g = rigged({
    hands: [[card('red', '1', 1)], [card('blue', '7', 3), card('wild', 'wild', 5)], [card('green', 'skip', 4)]],
    top: card('red', '5', 99),
  });
  g.play('p0', 1);
  assert.ok(g.over);
  assert.strictEqual(g.winnerId, 'p0');
  assert.strictEqual(g.roundPoints, 7 + 50 + 20);
  assert.throws(() => g.draw('p1'), /round is over/);
});

test('removing the current player passes the turn correctly', () => {
  const g = rigged({ players: 4, current: 1 });
  g.removePlayer('p1');
  assert.strictEqual(g.currentPlayer.id, 'p2');

  const h = rigged({ players: 4, current: 1 });
  h.direction = -1;
  h.removePlayer('p1');
  assert.strictEqual(h.currentPlayer.id, 'p0');

  const k = rigged({ players: 3, current: 2 });
  k.removePlayer('p0');
  assert.strictEqual(k.currentPlayer.id, 'p2');
});

test('round ends when only one player remains', () => {
  const g = rigged({ players: 2 });
  g.removePlayer('p1');
  assert.ok(g.over);
  assert.strictEqual(g.winnerId, 'p0');
});

test('state hides other players hands until the round is over', () => {
  const g = rigged();
  const s = g.stateFor('p0');
  assert.strictEqual(s.hand.length, 7);
  assert.ok(s.players.every((p) => p.hand === undefined));
  assert.strictEqual(g.stateFor('spectator').hand, null);
});

test('random games always terminate with a consistent card count', () => {
  for (let round = 0; round < 200; round++) {
    const n = 2 + (round % 6);
    const g = new Game(Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `P${i}` })));
    let moves = 0;
    while (!g.over && moves < 5000) {
      const p = g.currentPlayer;
      const playable = p.hand.filter((c) => g.canPlay(c) && (!g.hasDrawn || c.id === g.drawnCardId));
      if (p.hand.length === 2 && Math.random() < 0.7) g.callUno(p.id);
      if (playable.length) g.play(p.id, playable[0].id, 'blue');
      else if (g.hasDrawn) g.pass(p.id);
      else g.draw(p.id);
      if (g.unoVulnerable && Math.random() < 0.5) {
        const other = g.players.find((q) => q.id !== g.unoVulnerable);
        g.catchUno(other.id);
      }
      const total = g.drawPile.length + g.discardPile.length + g.players.reduce((s, q) => s + q.hand.length, 0);
      assert.strictEqual(total, 108);
      moves++;
    }
    assert.ok(g.over, `game with ${n} players did not finish`);
  }
});
