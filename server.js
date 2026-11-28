// Course de motos — serveur multijoueur (Express + WebSocket)
// Solo : le jeu tourne côté client. Multijoueur : les salles sont en mémoire
// sur ce serveur. Aucune base de données, aucune inscription.
const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { WebSocketServer } = require('ws');

const app = express();
const PORT = process.env.PORT || 3000;

const FINISH = 6000;            // longueur de la course (m)
const COUNTDOWN_MS = 3000;      // compte à rebours côté client
const MAX_SPEED_MPS = 75;       // vitesse max plausible (boost = ~68 m/s)
const AFTER_FIRST_MS = 60000;   // la course se termine 60 s après le premier arrivé
const HEARTBEAT_MS = 25000;     // ping WebSocket (évite les coupures du proxy Render)

// Compteur de visites PRIVE : combien de personnes ont ouvert le jeu.
// Un cookie anonyme (cmv) distingue un nouveau visiteur d'un rechargement.
// Sauvegarde dans stats.json (remis a zero a chaque redeploiement Render).
// Lecture reservee a celui qui connait STATS_KEY (variable d'environnement
// Render, jamais dans le code ni sur GitHub) : /api/stats?key=TA_CLE
const STATS_FILE = path.join(__dirname, 'stats.json');
let stats = { visits: 0, visitors: 0 };
try { const saved = JSON.parse(fs.readFileSync(STATS_FILE, 'utf8')); stats.visits = saved.visits || 0; stats.visitors = saved.visitors || 0; } catch {}
function saveStats() { try { fs.writeFileSync(STATS_FILE, JSON.stringify(stats)); } catch {} }
const STATS_KEY = process.env.STATS_KEY || '';
app.get('/', (req, res, next) => {
  stats.visits += 1;
  const cookies = Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split('=').map(decodeURIComponent)).filter((p) => p[0]));
  if (!cookies.cmv) { stats.visitors += 1; res.cookie('cmv', newId(), { maxAge: 365 * 24 * 60 * 60 * 1000, httpOnly: true }); }
  saveStats();
  next();
});
app.get('/api/stats', (req, res) => {
  if (!STATS_KEY || req.query.key !== STATS_KEY) return res.status(403).json({ error: 'Acces refuse.' });
  res.json({ visits: stats.visits, visitors: stats.visitors, rooms: rooms.size });
});
app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (req, res) => res.json({ ok: true, rooms: rooms.size }));
// Petit état public (sans pseudo) utile pour vérifier le déploiement.
app.get('/api/rooms', (req, res) => {
  res.json([...rooms.values()].map((r) => ({
    code: r.code, status: r.status, maxPlayers: r.maxPlayers,
    players: r.players.length,
  })));
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, maxPayload: 4096 });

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
function freshPlayer(id, pseudo, color) {
  return { id, pseudo, color, distance: 0, score: 0, lane: 1, finished: false, finishTime: null };
}
function publicRoom(room) {
  return {
    code: room.code,
    status: room.status,
    maxPlayers: room.maxPlayers,
    hostId: room.hostId,
    players: room.players.map((p) => ({
      id: p.id, pseudo: p.pseudo, color: p.color, isHost: p.id === room.hostId,
      distance: p.distance, score: p.score, lane: p.lane, finished: p.finished,
      finishTime: p.finishTime,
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
function clearEndTimer(room) {
  if (room.endTimer) { clearTimeout(room.endTimer); room.endTimer = null; }
}
function cleanupRoom(room) {
  if (room.players.length === 0) { clearEndTimer(room); rooms.delete(room.code); }
}
function finishRace(room) {
  if (room.status !== 'racing') return;
  clearEndTimer(room);
  // Les pilotes qui n'ont pas fini sont "non classés" (finishTime = null).
  for (const p of room.players) if (!p.finished) { p.finished = true; p.finishTime = null; }
  room.status = 'finished';
  broadcast(room, { type: 'raceFinished', room: publicRoom(room) });
}
function checkFinish(room) {
  if (room.status !== 'racing') return;
  if (room.players.length > 0 && room.players.every((p) => p.finished)) finishRace(room);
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
  broadcast(room, { type: 'roomUpdate', room: publicRoom(room) });
  if (room.status === 'racing' && room.players.length > 0) checkFinish(room);
  cleanupRoom(room);
}

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return send(ws, { type: 'error', message: 'Message invalide.' }); }
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'ping') return send(ws, { type: 'pong' });

    if (msg.type === 'createRoom') {
      removePlayer(ws); // un joueur = une seule salle à la fois
      const pseudo = String(msg.pseudo || 'Pilote').trim().slice(0, 20) || 'Pilote';
      const maxPlayers = [2, 3, 4].includes(Number(msg.maxPlayers)) ? Number(msg.maxPlayers) : 2;
      const code = newCode();
      const playerId = newId();
      const room = {
        code, hostId: playerId, maxPlayers, status: 'waiting', createdAt: Date.now(),
        seed: 0, startedAt: 0, endTimer: null,
        players: [freshPlayer(playerId, pseudo, COLORS[0])],
      };
      rooms.set(code, room);
      clients.set(ws, { playerId, code });
      return send(ws, { type: 'roomCreated', code, playerId, room: publicRoom(room) });
    }

    if (msg.type === 'joinRoom') {
      removePlayer(ws);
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
      const used = new Set(room.players.map((p) => p.color));
      const color = COLORS.find((c) => !used.has(c)) || COLORS[room.players.length % COLORS.length];
      room.players.push(freshPlayer(playerId, pseudo, color));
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
      clearEndTimer(room);
      room.status = 'racing';
      room.seed = Math.floor(Math.random() * 4294967296); // même trafic pour tous les pilotes
      room.startedAt = Date.now() + COUNTDOWN_MS;           // top départ = fin du compte à rebours
      for (const p of room.players) { p.distance = 0; p.score = 0; p.lane = 1; p.finished = false; p.finishTime = null; }
      return broadcast(room, { type: 'raceStarted', room: publicRoom(room), seed: room.seed, startedAt: room.startedAt });
    }

    if (msg.type === 'progress') {
      const info = clients.get(ws);
      const room = info && rooms.get(info.code);
      if (!room || room.status !== 'racing') return;
      const p = room.players.find((x) => x.id === info.playerId);
      if (!p || p.finished) return;

      // Le serveur ne fait pas aveuglément confiance au navigateur :
      // la distance et le score sont plafonnés par le temps écoulé.
      const now = Date.now();
      const elapsed = Math.max(0, (now - room.startedAt) / 1000);
      const maxDist = Math.min(FINISH, elapsed * MAX_SPEED_MPS + 80);
      const claimed = Math.min(Math.max(0, Number(msg.distance) || 0), maxDist);
      p.distance = Math.max(p.distance, claimed);
      p.score = Math.max(p.score, Math.min(Math.max(0, Number(msg.score) || 0), 150 * elapsed + 300));
      const lane = Math.round(Number(msg.lane));
      p.lane = lane >= 0 && lane <= 2 ? lane : 1;

      if (msg.finished && p.distance >= FINISH - 5) {
        p.finished = true;
        p.distance = FINISH;
        p.finishTime = now - room.startedAt; // temps mesuré par le serveur : équitable
        if (!room.endTimer) room.endTimer = setTimeout(() => finishRace(room), AFTER_FIRST_MS);
      }
      broadcast(room, { type: 'roomUpdate', room: publicRoom(room) });
      return checkFinish(room);
    }

    if (msg.type === 'rematch') {
      const info = clients.get(ws);
      const room = info && rooms.get(info.code);
      if (!room) return send(ws, { type: 'error', message: 'Tu n’es dans aucune course.' });
      if (room.hostId !== info.playerId) return send(ws, { type: 'error', message: 'Seul l’hôte peut lancer une revanche.' });
      clearEndTimer(room);
      room.status = 'waiting';
      for (const p of room.players) { p.distance = 0; p.score = 0; p.lane = 1; p.finished = false; p.finishTime = null; }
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

// Heartbeat : ping toutes les 25 s ; une connexion qui ne répond pas est fermée.
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, HEARTBEAT_MS).unref();

// Nettoyage : les salles de plus de 2 h sont supprimées.
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (now - room.createdAt > 2 * 60 * 60 * 1000) { clearEndTimer(room); rooms.delete(code); }
  }
}, 15 * 60 * 1000).unref();

server.listen(PORT, () => {
  console.log(`Course de motos multi — en écoute sur le port ${PORT}`);
});
