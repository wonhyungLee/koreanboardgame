import * as http from 'node:http';
import { WebSocketServer } from 'ws';

import type {
  ClientToServerMessage,
  GameSettings,
  GameState,
  PlayerId,
  RoomCode,
  ServerToClientMessage,
  TeamId
} from '@yut/shared';

import {
  applyMove,
  applyThrow,
  createInitialState,
  startGame,
  withSettings
} from '@yut/shared';

const PORT = Number(process.env.PORT ?? 8787);

function setCors(res: http.ServerResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'content-type');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function readJson(req: http.IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk.toString('utf8');
      if (data.length > 1_000_000) {
        reject(new Error('body too large'));
        try {
          req.destroy();
        } catch {
          // ignore
        }
      }
    });
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

type Conn = {
  ws: import('ws').WebSocket;
  roomCode: RoomCode | null;
  playerId: PlayerId | null;
};

type Room = {
  code: RoomCode;
  state: GameState;
  conns: Set<Conn>;
};

const rooms = new Map<RoomCode, Room>();

function makeRoomCode(): RoomCode {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let attempt = 0; attempt < 20; attempt++) {
    let code = '';
    for (let i = 0; i < 5; i++) code += alphabet[Math.floor(Math.random() * alphabet.length)];
    if (!rooms.has(code)) return code;
  }
  // Fallback
  return `R${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
}

function send(conn: Conn, msg: ServerToClientMessage) {
  if (conn.ws.readyState !== conn.ws.OPEN) return;
  conn.ws.send(JSON.stringify(msg));
}

function broadcast(room: Room) {
  const payload: ServerToClientMessage = { type: 'state', state: room.state };
  for (const c of room.conns) send(c, payload);
}

function error(conn: Conn, message: string) {
  send(conn, { type: 'error', message });
}

function mustRoom(conn: Conn): Room {
  if (!conn.roomCode) throw new Error('not in room');
  const room = rooms.get(conn.roomCode);
  if (!room) throw new Error('room missing');
  return room;
}

function mustPlayer(conn: Conn): PlayerId {
  if (!conn.playerId) throw new Error('no player');
  return conn.playerId;
}

function ensurePlayer(room: Room, playerId: PlayerId, name: string) {
  const existing = room.state.players[playerId];
  if (existing) {
    existing.name = name || existing.name;
    return;
  }

  const isHost = Object.values(room.state.players).every((p) => !p.isHost);
  room.state.players[playerId] = {
    id: playerId,
    name: name || '플레이어',
    teamId: null,
    isHost,
    joinedAt: Date.now()
  };
}

function isHost(room: Room, playerId: PlayerId) {
  return !!room.state.players[playerId]?.isHost;
}

function handle(conn: Conn, msg: ClientToServerMessage) {
  try {
    switch (msg.type) {
      case 'ping': {
        send(conn, { type: 'pong', t: msg.t });
        return;
      }

      case 'create_room': {
        const code = makeRoomCode();
        const state = createInitialState(code, msg.playerId);
        if (msg.settings) withSettings(state, msg.settings);
        // Set host name.
        state.players[msg.playerId]!.name = msg.name || '호스트';

        const room: Room = { code, state, conns: new Set() };
        rooms.set(code, room);

        conn.roomCode = code;
        conn.playerId = msg.playerId;
        room.conns.add(conn);

        broadcast(room);
        return;
      }

      case 'join_room': {
        const code = msg.roomCode.toUpperCase();
        if (conn.roomCode && conn.roomCode !== code) {
          error(conn, '방 코드가 일치하지 않아요. 다시 참가해 주세요.');
          return;
        }
        const room = rooms.get(code);
        if (!room) {
          error(conn, '방을 찾을 수 없어요. 코드가 맞는지 확인해 주세요.');
          return;
        }

        conn.roomCode = code;
        conn.playerId = msg.playerId;
        room.conns.add(conn);

        ensurePlayer(room, msg.playerId, msg.name);
        broadcast(room);
        return;
      }

      case 'set_name': {
        const room = mustRoom(conn);
        const pid = mustPlayer(conn);
        room.state.players[pid]!.name = msg.name;
        room.state.version += 1;
        broadcast(room);
        return;
      }

      case 'set_team': {
        const room = mustRoom(conn);
        const pid = mustPlayer(conn);
        room.state.players[pid]!.teamId = msg.teamId;
        room.state.version += 1;
        broadcast(room);
        return;
      }

      case 'start_game': {
        const room = mustRoom(conn);
        const pid = mustPlayer(conn);
        if (!isHost(room, pid)) {
          error(conn, '호스트만 시작할 수 있어요.');
          return;
        }
        startGame(room.state);
        broadcast(room);
        return;
      }

      case 'throw': {
        const room = mustRoom(conn);
        const pid = mustPlayer(conn);
        const player = room.state.players[pid];
        if (!player?.teamId) {
          error(conn, '팀을 먼저 선택해 주세요.');
          return;
        }
        applyThrow(room.state, player.teamId as TeamId);
        broadcast(room);
        return;
      }

      case 'move': {
        const room = mustRoom(conn);
        const pid = mustPlayer(conn);
        const player = room.state.players[pid];
        if (!player?.teamId) {
          error(conn, '팀을 먼저 선택해 주세요.');
          return;
        }

        applyMove(room.state, player.teamId as TeamId, msg.resultId, msg.groupId, msg.dest);
        broadcast(room);
        return;
      }

      default: {
        const _exhaustive: never = msg;
        return _exhaustive;
      }
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : 'unknown error';
    error(conn, message);
  }
}

const server = http.createServer((req, res) => {
  void (async () => {
    setCors(res);

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.url === '/api/rooms' && req.method === 'POST') {
      try {
        const body = await readJson(req);
        const playerId = body?.playerId;
        const name = body?.name;
        const settings = body?.settings;

        if (typeof playerId !== 'string' || playerId.trim().length < 2) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'playerId required' }));
          return;
        }

        const code = makeRoomCode();
        const state = createInitialState(code, playerId);
        if (settings && typeof settings === 'object') withSettings(state, settings);
        state.players[playerId]!.name =
          typeof name === 'string' && name.trim() ? name.trim().slice(0, 24) : '호스트';

        const room: Room = { code, state, conns: new Set() };
        rooms.set(code, room);

        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ roomCode: code }));
        return;
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'invalid json' }));
        return;
      }
    }

    res.writeHead(404);
    res.end('not found');
  })();
});

const wss = new WebSocketServer({ server });

wss.on('connection', (ws, req) => {
  const conn: Conn = { ws, roomCode: null, playerId: null };
  try {
    const u = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const m = u.pathname.match(/^\/ws\/([A-Za-z0-9]+)$/);
    if (m) conn.roomCode = m[1]!.toUpperCase();
  } catch {
    // ignore
  }

  ws.on('message', (data) => {
    try {
      const parsed = JSON.parse(data.toString());
      handle(conn, parsed as ClientToServerMessage);
    } catch {
      error(conn, '메시지 형식이 올바르지 않아요.');
    }
  });

  ws.on('close', () => {
    try {
      if (conn.roomCode) rooms.get(conn.roomCode)?.conns.delete(conn);
    } catch {
      // ignore
    }
  });

  ws.on('error', () => {
    try {
      if (conn.roomCode) rooms.get(conn.roomCode)?.conns.delete(conn);
    } catch {
      // ignore
    }
  });
});

server.listen(PORT, () => {
  console.log(`[server] ws://localhost:${PORT} (health: /health)`);
});
