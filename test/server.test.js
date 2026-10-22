'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { io: connect } = require('socket.io-client');
const { createUnoServer } = require('../server');

function setup() {
  const { server, io } = createUnoServer();
  return new Promise((resolve) => {
    server.listen(0, () => {
      const url = `http://localhost:${server.address().port}`;
      const clients = [];
      resolve({
        url,
        client() {
          const c = connect(url, { transports: ['websocket'], forceNew: true });
          c.latest = null;
          c.on('state', (s) => (c.latest = s));
          clients.push(c);
          return c;
        },
        close() {
          clients.forEach((c) => c.close());
          io.close();
          server.close();
        },
      });
    });
  });
}

const call = (c, event, payload) => new Promise((res) => c.emit(event, payload, res));
const nextState = (c) => new Promise((res) => c.once('state', res));
const tick = () => new Promise((r) => setTimeout(r, 15));

test('players can create, join, start and play a full round over sockets', async () => {
  const env = await setup();
  try {
    const alice = env.client();
    const bob = env.client();

    const created = await call(alice, 'create', { name: 'Alice' });
    assert.ok(created.ok);
    assert.match(created.code, /^[A-Z]{4}$/);

    assert.strictEqual((await call(bob, 'join', { code: 'ZZZZ', name: 'Bob' })).ok, false);
    assert.strictEqual((await call(bob, 'join', { code: created.code, name: 'alice' })).error, 'Someone in this room already has that name.');
    assert.ok((await call(bob, 'join', { code: created.code.toLowerCase(), name: 'Bob' })).ok);

    assert.strictEqual((await call(bob, 'start')).error, 'Only the host can start the round.');
    assert.ok((await call(alice, 'start')).ok);
    await tick();

    const byId = new Map([[alice.latest.you, alice], [bob.latest.you, bob]]);
    assert.strictEqual(alice.latest.game.hand.length, 7);
    // Opponent hands are not leaked.
    assert.ok(alice.latest.game.players.every((p) => p.hand === undefined));

    let moves = 0;
    while (!alice.latest.game.over && moves < 3000) {
      const g = alice.latest.game;
      const c = byId.get(g.currentPlayerId);
      const view = c.latest.game;
      const playable = view.hand.find((card) => card.playable);
      if (view.hand.length === 2) await call(c, 'uno');
      let res;
      if (playable) res = await call(c, 'play', { cardId: playable.id, color: 'red' });
      else if (view.hasDrawn) res = await call(c, 'pass');
      else res = await call(c, 'draw');
      assert.ok(res.ok, res.error);
      await tick();
      moves++;
    }
    assert.ok(alice.latest.game.over);
    const winner = alice.latest.players.find((p) => p.id === alice.latest.game.winnerId);
    assert.strictEqual(winner.score, alice.latest.game.roundPoints);
    assert.strictEqual(winner.wins, 1);

    // Host can deal another round.
    assert.ok((await call(alice, 'start')).ok);
  } finally {
    env.close();
  }
});

test('a player can reconnect with their session token', async () => {
  const env = await setup();
  try {
    const alice = env.client();
    const bob = env.client();
    const { code } = await call(alice, 'create', { name: 'Alice' });
    const joined = await call(bob, 'join', { code, name: 'Bob' });
    await call(alice, 'start');
    await tick();
    const handBefore = bob.latest.game.hand.map((c) => c.id);

    bob.close();
    await tick();
    assert.strictEqual(alice.latest.players.find((p) => p.name === 'Bob').online, false);

    const bob2 = env.client();
    const resumed = await call(bob2, 'resume', { code, token: joined.token });
    assert.ok(resumed.ok);
    await tick();
    assert.deepStrictEqual(bob2.latest.game.hand.map((c) => c.id), handBefore);
    assert.strictEqual(alice.latest.players.find((p) => p.name === 'Bob').online, true);

    assert.strictEqual((await call(env.client(), 'resume', { code, token: 'nope' })).ok, false);
  } finally {
    env.close();
  }
});

test('leaving mid-round ends it when one player remains, host moves on', async () => {
  const env = await setup();
  try {
    const alice = env.client();
    const bob = env.client();
    const { code } = await call(alice, 'create', { name: 'Alice' });
    await call(bob, 'join', { code, name: 'Bob' });
    await call(alice, 'start');
    await call(alice, 'leave');
    await tick();
    assert.ok(bob.latest.game.over);
    assert.strictEqual(bob.latest.hostId, bob.latest.you);
    assert.strictEqual(bob.latest.players.length, 1);
  } finally {
    env.close();
  }
});
