// Course de motos — serveur multijoueur (Express + WebSocket)
// Solo : le jeu tourne côté client. Multijoueur : les salles sont en mémoire
// sur ce serveur. Aucune base de données, aucune inscription.
const express = require('express');
const http = require('http');
const path = require('path');
const { WebSocketServer } = require('ws');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (req, res) => res.json({ ok: true, rooms: rooms.size }));
// Petit état public (sans pseudo sensible) utile pour vérifier le déploiement.
app.get('/api/rooms', (req, res) => {
  res.json([...rooms.values()].map((r) => ({
    code: r.code, status: r.status, maxPlayers: r.maxPlayers,
    players: r.players.length,
  })));
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

const rooms = new Map(); // code -> room
const clients = new Map(); // ws -> { playerId, code }

const COLORS = ['#22b573', '#f5a623', '#e74c3c', '#4da6ff'];
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function newCode() {
  let code;
  do {
    code = Array.from({ length: 4 }, () => LETTERS[Math.floor(Math.random() * LETTERS.length)]).join('');
  } while (rooms.has(code));
  return code;
}
function newId() {
  return Math.random().toString(36).slice(2, 10);
}
function publicRoom(room) {
  return {
    code: room.code,
    status: room.status,
    maxPlayers: room.maxPlayers,
    hostId: room.hostId,
    players: room.players.map((p) => ({
      id: p.id, pseudo: p.pseudo, color: p.color, isHost: p.id === room.hostId,
      distance: p.distance, score: p.score, finished: p.finished,
      finishTime: p.finishTime, lane: p.lane ?? 1,
    })),
  };
}
function broadcast(room, msg) {
  const data = JSON.stringify(msg);
  for (const ws of wss.clients) {
    const info = clients.get(ws);
    if (info && info.code === room.code && ws.readyState === 1) ws.send(data);
  }
}
function send(ws, msg) {
  if (ws.readyState === 1) ws.send(JSON.stringify(msg));
}
function cleanupRoom(room) {
  if (room.players.length === 0) rooms.delete(room.code);
}
function removePlayer(ws) {
  const info = clients.get(ws);
  if (!info) return;
  clients.delete(ws);
  const room = rooms.get(info.code);
  if (!room) return;
  room.players = room.players.filter((p) => p.id !== info.playerId);
  if (room.hostId === info.playerId && room.players.length > 0) {
    room.hostId = room.players[0].id; // le plus ancien devient hôte
  }
  if (room.status === 'racing' && room.players.length > 0) {
    checkFinish(room);
  }
  broadcast(room, { type: 'roomUpdate', room: publicRoom(room) });
  cleanupRoom(room);
}
function checkFinish(room) {
  if (room.status !== 'racing') return;
  if (room.players.length > 0 && room.players.every((p) => p.finished)) {
    room.status = 'finished';
    broadcast(room, { type: 'raceFinished', room: publicRoom(room) });
  }
}

wss.on('connection', (ws) => {
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return send(ws, { type: 'error', message: 'Message invalide.' }); }

    if (msg.type === 'createRoom') {
      const pseudo = String(msg.pseudo || 'Pilote').trim().slice(0, 20) || 'Pilote';
      const maxPlayers = [2, 3, 4].includes(Number(msg.maxPlayers)) ? Number(msg.maxPlayers) : 2;
      const code = newCode();
      const playerId = newId();
      const room = {
        code, hostId: playerId, maxPlayers, status: 'waiting', createdAt: Date.now(),
        players: [{ id: playerId, pseudo, color: COLORS[0], distance: 0, score: 0, finished: false, finishTime: null, lane: 1 }],
      };
      rooms.set(code, room);
      clients.set(ws, { playerId, code });
      return send(ws, { type: 'roomCreated', code, playerId, room: publicRoom(room) });
    }

    if (msg.type === 'joinRoom') {
      const code = String(msg.code || '').trim().toUpperCase();
      const pseudo = String(msg.pseudo || 'Pilote').trim().slice(0, 20) || 'Pilote';
      const room = rooms.get(code);
      if (!room) return send(ws, { type: 'error', message: 'Code inconnu. Vérifie le code donné par l’hôte.' });
      if (room.status !== 'waiting') return send(ws, { type: 'error', message: 'Cette course a déjà commencé.' });
      if (room.players.length >= room.maxPlayers) return send(ws, { type: 'error', message: 'Cette course est complète.' });
      if (room.players.some((p) => p.pseudo.toLowerCase() === pseudo.toLowerCase())) {
        return send(ws, { type: 'error', message: 'Ce pseudo est déjà pris dans cette course.' });
      }
      const playerId = newId();
      room.players.push({
        id: playerId, pseudo, color: COLORS[room.players.length % COLORS.length],
        distance: 0, score: 0, finished: false, finishTime: null, lane: 1,
      });
      clients.set(ws, { playerId, code });
      send(ws, { type: 'roomJoined', code, playerId, room: publicRoom(room) });
      return broadcast(room, { type: 'roomUpdate', room: publicRoom(room) });
    }

    if (msg.type === 'startRace') {
      const info = clients.get(ws);
      const room = info && rooms.get(info.code);
      if (!room) return send(ws, { type: 'error', message: 'Tu n’es dans aucune course.' });
      if (room.hostId !== info.playerId) return send(ws, { type: 'error', message: 'Seul l’hôte peut lancer la course.' });
      if (room.status !== 'waiting') return send(ws, { type: 'error', message: 'La course est déjà lancée.' });
      if (room.players.length < 2) return send(ws, { type: 'error', message: 'Il faut au moins 2 joueurs pour lancer la course.' });
      room.status = 'racing';
      room.startedAt = Date.now();
      room.seed = Math.floor(Math.random() * 4294967296);
      for (const p of room.players) { p.distance = 0; p.score = 0; p.finished = false; p.finishTime = null; p.lane = 1; }
      return broadcast(room, { type: 'raceStarted', room: publicRoom(room), startedAt: room.startedAt, seed: room.seed });
    }

    if (msg.type === 'progress') {
      const info = clients.get(ws);
      const room = info && rooms.get(info.code);
      if (!room || room.status !== 'racing') return;
      const p = room.players.find((x) => x.id === info.playerId);
      if (!p || p.finished) return;
      p.distance = Math.max(p.distance, Number(msg.distance) || 0);
      p.score = Math.max(p.score, Number(msg.score) || 0);
      if ([0, 1, 2].includes(Number(msg.lane))) p.lane = Number(msg.lane);
      if (msg.finished) {
        p.finished = true;
        p.finishTime = Number(msg.finishTime) || (Date.now() - room.startedAt);
        p.distance = 2000;
      }
      broadcast(room, { type: 'roomUpdate', room: publicRoom(room) });
      return checkFinish(room);
    }

    if (msg.type === 'rematch') {
      const info = clients.get(ws);
      const room = info && rooms.get(info.code);
      if (!room) return send(ws, { type: 'error', message: 'Tu n’es dans aucune course.' });
      if (room.hostId !== info.playerId) return send(ws, { type: 'error', message: 'Seul l’hôte peut lancer une revanche.' });
      room.status = 'waiting';
      for (const p of room.players) { p.distance = 0; p.score = 0; p.finished = false; p.finishTime = null; p.lane = 1; }
      return broadcast(room, { type: 'rematch', room: publicRoom(room) });
    }

    if (msg.type === 'leaveRoom') {
      removePlayer(ws);
      return send(ws, { type: 'left' });
    }

    return send(ws, { type: 'error', message: 'Action inconnue.' });
  });

  ws.on('close', () => removePlayer(ws));
  ws.on('error', () => removePlayer(ws));
});

// Nettoyage : les salles en attente de plus de 2 h sont supprimées.
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (now - room.createdAt > 2 * 60 * 60 * 1000) rooms.delete(code);
  }
}, 15 * 60 * 1000).unref();

server.listen(PORT, () => {
  console.log(`Course de motos multi — en écoute sur le port ${PORT}`);
});
