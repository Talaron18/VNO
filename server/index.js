'use strict';

const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const { Game, GameError } = require('./game');

const MAX_PLAYERS = 10;
const OFFLINE_TURN_MS = Number(process.env.OFFLINE_TURN_MS) || 15000; // auto-play for disconnected players
const OFFLINE_REMOVE_MS = Number(process.env.OFFLINE_REMOVE_MS) || 3 * 60 * 1000;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I/O to avoid confusion with 1/0

function createUnoServer() {
  const app = express();
  const server = http.createServer(app);
  const io = new Server(server);
  const rooms = new Map();

  app.use(express.static(path.join(__dirname, '..', 'public')));
  app.get('/health', (req, res) => res.json({ ok: true, rooms: rooms.size }));

  const newId = () => crypto.randomBytes(12).toString('hex');

  function newRoomCode() {
    let code;
    do {
      code = Array.from({ length: 4 }, () => CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]).join('');
    } while (rooms.has(code));
    return code;
  }

  function cleanName(name) {
    const n = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 20);
    if (!n) throw new GameError('Please enter a name.');
    return n;
  }

  function viewFor(room, player) {
    return {
      code: room.code,
      you: player.id,
      hostId: room.hostId,
      round: room.round,
      players: room.players.map((p) => ({
        id: p.id,
        name: p.name,
        online: p.online,
        score: p.score,
        wins: p.wins,
      })),
      game: room.game ? room.game.stateFor(player.id) : null,
      chat: room.chat.slice(-30),
    };
  }

  function broadcast(room) {
    for (const p of room.players) {
      if (p.online && p.socketId) io.to(p.socketId).emit('state', viewFor(room, p));
    }
  }

  function addChat(room, name, text, system = false) {
    room.chatSeq = (room.chatSeq || 0) + 1;
    room.chat.push({ id: room.chatSeq, name, text, system, at: Date.now() });
    if (room.chat.length > 60) room.chat.shift();
  }

  // Called after anything changes: score finished rounds, push state, keep offline turns moving.
  function update(room) {
    const game = room.game;
    if (game && game.over && !game.scored) {
      game.scored = true;
      const winner = room.players.find((p) => p.id === game.winnerId);
      if (winner) {
        winner.score += game.roundPoints;
        winner.wins += 1;
      }
    }
    broadcast(room);
    scheduleOfflineTurn(room);
  }

  function scheduleOfflineTurn(room) {
    clearTimeout(room.offlineTimer);
    const game = room.game;
    if (!game || game.over) return;
    const current = room.players.find((p) => p.id === game.currentPlayer.id);
    if (current && current.online) return;
    const turnOwner = game.currentPlayer.id;
    room.offlineTimer = setTimeout(() => {
      if (room.game !== game || game.over || game.currentPlayer.id !== turnOwner) return;
      game.autoTurn(turnOwner);
      update(room);
    }, OFFLINE_TURN_MS).unref();
  }

  function removePlayer(room, player) {
    clearTimeout(player.removeTimer);
    room.players = room.players.filter((p) => p !== player);
    if (room.game) room.game.removePlayer(player.id);
    if (room.players.length === 0) {
      clearTimeout(room.offlineTimer);
      rooms.delete(room.code);
      return;
    }
    if (room.hostId === player.id) {
      room.hostId = (room.players.find((p) => p.online) || room.players[0]).id;
    }
    addChat(room, null, `${player.name} left the room.`, true);
    update(room);
  }

  function addPlayer(room, socket, name) {
    if (room.players.length >= MAX_PLAYERS) throw new GameError(`This room is full (max ${MAX_PLAYERS}).`);
    if (room.players.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
      throw new GameError('Someone in this room already has that name.');
    }
    const player = { id: newId(), token: newId(), name, socketId: socket.id, online: true, score: 0, wins: 0 };
    room.players.push(player);
    attach(socket, room, player);
    return player;
  }

  function attach(socket, room, player) {
    detach(socket);
    clearTimeout(player.removeTimer);
    player.socketId = socket.id;
    player.online = true;
    socket.data.roomCode = room.code;
    socket.data.playerId = player.id;
  }

  // Leave whichever room this socket is in (used when creating/joining another).
  function detach(socket) {
    const ctx = context(socket);
    if (ctx) removePlayer(ctx.room, ctx.player);
    socket.data.roomCode = null;
    socket.data.playerId = null;
  }

  function context(socket) {
    const room = rooms.get(socket.data.roomCode);
    const player = room && room.players.find((p) => p.id === socket.data.playerId);
    if (!player || player.socketId !== socket.id) return null;
    return { room, player };
  }

  io.on('connection', (socket) => {
    // Wraps a handler so GameErrors are reported back to the client instead of crashing.
    const on = (event, fn) => {
      socket.on(event, (payload, ack) => {
        const reply = typeof ack === 'function' ? ack : () => {};
        try {
          const result = fn(payload || {});
          reply({ ok: true, ...result });
        } catch (err) {
          if (!(err instanceof GameError)) console.error(err);
          const message = err instanceof GameError ? err.message : 'Something went wrong.';
          reply({ ok: false, error: message });
        }
      });
    };

    const requireRoom = () => {
      const ctx = context(socket);
      if (!ctx) throw new GameError('You are not in a room.');
      return ctx;
    };

    const requireGame = () => {
      const ctx = requireRoom();
      if (!ctx.room.game) throw new GameError('No round in progress.');
      return ctx;
    };

    on('create', ({ name }) => {
      name = cleanName(name);
      detach(socket);
      const room = { code: newRoomCode(), hostId: null, players: [], game: null, round: 0, chat: [] };
      rooms.set(room.code, room);
      const player = addPlayer(room, socket, name);
      room.hostId = player.id;
      addChat(room, null, `${name} created the room.`, true);
      update(room);
      return { code: room.code, token: player.token };
    });

    on('join', ({ code, name }) => {
      name = cleanName(name);
      const room = rooms.get(String(code || '').trim().toUpperCase());
      if (!room) throw new GameError('No room with that code.');
      const player = addPlayer(room, socket, name);
      addChat(room, null, `${name} joined.`, true);
      update(room);
      return { code: room.code, token: player.token };
    });

    on('resume', ({ code, token }) => {
      const room = rooms.get(String(code || '').toUpperCase());
      const player = room && room.players.find((p) => p.token === token);
      if (!player) throw new GameError('That session has expired.');
      const oldSocket = player.socketId && player.socketId !== socket.id && io.sockets.sockets.get(player.socketId);
      if (oldSocket) {
        oldSocket.data.roomCode = null;
        oldSocket.emit('kicked', 'You opened this game in another tab.');
      }
      attach(socket, room, player);
      update(room);
      return { code: room.code, token: player.token };
    });

    on('leave', () => {
      detach(socket);
    });

    on('start', () => {
      const { room, player } = requireRoom();
      const host = room.players.find((p) => p.id === room.hostId);
      if (player.id !== room.hostId && host && host.online) throw new GameError('Only the host can start the round.');
      if (room.game && !room.game.over) throw new GameError('A round is already in progress.');
      const seated = room.players.filter((p) => p.online);
      room.game = new Game(seated);
      room.round += 1;
      update(room);
    });

    on('play', ({ cardId, color }) => {
      const { room, player } = requireGame();
      room.game.play(player.id, Number(cardId), color);
      update(room);
    });

    on('draw', () => {
      const { room, player } = requireGame();
      room.game.draw(player.id);
      update(room);
    });

    on('pass', () => {
      const { room, player } = requireGame();
      room.game.pass(player.id);
      update(room);
    });

    on('uno', () => {
      const { room, player } = requireGame();
      room.game.callUno(player.id);
      update(room);
    });

    on('catch', () => {
      const { room, player } = requireGame();
      room.game.catchUno(player.id);
      update(room);
    });

    on('chat', ({ text }) => {
      const { room, player } = requireRoom();
      text = String(text || '').trim().slice(0, 200);
      if (!text) return;
      addChat(room, player.name, text);
      broadcast(room);
    });

    socket.on('disconnect', () => {
      const ctx = context(socket);
      if (!ctx) return;
      const { room, player } = ctx;
      player.online = false;
      player.removeTimer = setTimeout(() => {
        if (!player.online && rooms.get(room.code) === room) removePlayer(room, player);
      }, OFFLINE_REMOVE_MS).unref();
      update(room);
    });
  });

  return { app, server, io, rooms };
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST; // e.g. 127.0.0.1 when running behind nginx; all interfaces by default
  const { server } = createUnoServer();
  server.listen(port, host, () => console.log(`UNO server running at http://${host || 'localhost'}:${port}`));
}

module.exports = { createUnoServer };
