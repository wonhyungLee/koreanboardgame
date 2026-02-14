import type {
  ClientToServerMessage,
  GameSettings,
  GameState,
  PlayerId,
  RoomCode,
  ServerToClientMessage,
  TeamId
} from '@yut/shared';

import { addLog, applyMove, applyThrow, createInitialState, startGame, withSettings } from '@yut/shared';

export interface Env {
  ROOM: DurableObjectNamespace;
}

const CORS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
  'access-control-allow-headers': 'content-type',
  'access-control-max-age': '86400'
};

function json(data: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  for (const [k, v] of Object.entries(CORS)) headers.set(k, v);
  headers.set('content-type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(data), { ...init, headers });
}

function makeRoomCode(): RoomCode {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 5; i++) code += alphabet[Math.floor(Math.random() * alphabet.length)];
  return code;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

    if (url.pathname === '/health') {
      return json({ ok: true });
    }

    if (url.pathname === '/api/rooms' && request.method === 'POST') {
      let body: any;
      try {
        body = await request.json();
      } catch {
        return json({ error: 'invalid json' }, { status: 400 });
      }

      const playerId = typeof body?.playerId === 'string' ? (body.playerId as string) : '';
      const name = typeof body?.name === 'string' ? (body.name as string) : '';
      const settings = body?.settings as Partial<GameSettings> | undefined;

      if (!playerId.trim()) return json({ error: 'playerId required' }, { status: 400 });

      // Very low collision probability, but retry on conflict anyway.
      for (let attempt = 0; attempt < 20; attempt++) {
        const roomCode = makeRoomCode();
        const id = env.ROOM.idFromName(roomCode);
        const stub = env.ROOM.get(id);

        const resp = await stub.fetch('https://room/create', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ roomCode, playerId, name, settings })
        });

        if (resp.status === 409) continue;
        if (!resp.ok) {
          const text = await resp.text().catch(() => '');
          return json({ error: text || 'failed to create room' }, { status: resp.status });
        }

        return json({ roomCode });
      }

      return json({ error: 'failed to allocate room' }, { status: 500 });
    }

    const wsMatch = url.pathname.match(/^\/ws\/([A-Za-z0-9]+)$/);
    if (wsMatch) {
      const code = wsMatch[1]!.toUpperCase();
      const id = env.ROOM.idFromName(code);
      const stub = env.ROOM.get(id);
      return stub.fetch(request);
    }

    return new Response('not found', { status: 404, headers: CORS });
  }
} satisfies ExportedHandler<Env>;

type SocketInfo = {
  playerId: PlayerId | null;
};

export class RoomDurableObject {
  private state: DurableObjectState;
  private _game: GameState | null | undefined;
  private sockets = new Map<WebSocket, SocketInfo>();

  constructor(state: DurableObjectState) {
    this.state = state;
    this._game = undefined;
  }

  private async game(): Promise<GameState | null> {
    if (this._game !== undefined) return this._game;
    const stored = await this.state.storage.get<GameState>('state');
    this._game = stored ?? null;
    return this._game;
  }

  private async save(game: GameState) {
    this._game = game;
    await this.state.storage.put('state', game);
  }

  private send(ws: WebSocket, msg: ServerToClientMessage) {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // ignore
    }
  }

  private broadcastState(game: GameState) {
    const payload: ServerToClientMessage = { type: 'state', state: game };
    for (const ws of this.sockets.keys()) this.send(ws, payload);
  }

  private error(ws: WebSocket, message: string) {
    this.send(ws, { type: 'error', message });
  }

  private ensurePlayer(game: GameState, playerId: PlayerId, name: string) {
    const existing = game.players[playerId];
    if (existing) {
      existing.name = name || existing.name;
      return { created: false };
    }

    const isHost = Object.values(game.players).every((p) => !p.isHost);
    game.players[playerId] = {
      id: playerId,
      name: name || '플레이어',
      teamId: null,
      isHost,
      joinedAt: Date.now()
    };
    return { created: true, isHost };
  }

  private isHost(game: GameState, playerId: PlayerId) {
    return !!game.players[playerId]?.isHost;
  }

  private mustPlayer(ws: WebSocket): PlayerId {
    const pid = this.sockets.get(ws)?.playerId;
    if (!pid) throw new Error('no player');
    return pid;
  }

  private async handle(ws: WebSocket, msg: ClientToServerMessage) {
    switch (msg.type) {
      case 'ping': {
        this.send(ws, { type: 'pong', t: msg.t });
        return;
      }

      case 'create_room': {
        // Cloudflare에서는 보통 HTTP(/api/rooms)로 방을 생성합니다.
        this.error(ws, '방 생성은 HTTP(/api/rooms)로 해주세요.');
        return;
      }

      case 'join_room': {
        const game = await this.game();
        if (!game) {
          this.error(ws, '방을 찾을 수 없어요. 호스트가 먼저 방을 만들어야 해요.');
          return;
        }
        if (game.roomCode.toUpperCase() !== msg.roomCode.toUpperCase()) {
          this.error(ws, '방 코드가 일치하지 않아요.');
          return;
        }

        this.sockets.set(ws, { playerId: msg.playerId });
        const before = !!game.players[msg.playerId];
        const info = this.ensurePlayer(game, msg.playerId, msg.name);
        if (!before) addLog(game, `${msg.name || '플레이어'} 참가`);
        if (info.created && info.isHost) addLog(game, `호스트 지정됨`);
        game.version += 1;
        await this.save(game);
        this.broadcastState(game);
        return;
      }

      case 'set_name': {
        const game = await this.game();
        if (!game) throw new Error('room missing');
        const pid = this.mustPlayer(ws);
        game.players[pid]!.name = msg.name;
        game.version += 1;
        await this.save(game);
        this.broadcastState(game);
        return;
      }

      case 'set_team': {
        const game = await this.game();
        if (!game) throw new Error('room missing');
        const pid = this.mustPlayer(ws);
        game.players[pid]!.teamId = msg.teamId;
        game.version += 1;
        await this.save(game);
        this.broadcastState(game);
        return;
      }

      case 'start_game': {
        const game = await this.game();
        if (!game) throw new Error('room missing');
        const pid = this.mustPlayer(ws);
        if (!this.isHost(game, pid)) {
          this.error(ws, '호스트만 시작할 수 있어요.');
          return;
        }
        startGame(game);
        await this.save(game);
        this.broadcastState(game);
        return;
      }

      case 'throw': {
        const game = await this.game();
        if (!game) throw new Error('room missing');
        const pid = this.mustPlayer(ws);
        const player = game.players[pid];
        if (!player?.teamId) {
          this.error(ws, '팀을 먼저 선택해 주세요.');
          return;
        }
        applyThrow(game, player.teamId as TeamId);
        await this.save(game);
        this.broadcastState(game);
        return;
      }

      case 'move': {
        const game = await this.game();
        if (!game) throw new Error('room missing');
        const pid = this.mustPlayer(ws);
        const player = game.players[pid];
        if (!player?.teamId) {
          this.error(ws, '팀을 먼저 선택해 주세요.');
          return;
        }
        applyMove(game, player.teamId as TeamId, msg.resultId, msg.groupId, msg.dest);
        await this.save(game);
        this.broadcastState(game);
        return;
      }

      default: {
        const _exhaustive: never = msg;
        return _exhaustive;
      }
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === 'POST' && url.pathname === '/create') {
      const existing = await this.state.storage.get('state');
      if (existing) return json({ error: 'room exists' }, { status: 409 });

      let body: any;
      try {
        body = await request.json();
      } catch {
        return json({ error: 'invalid json' }, { status: 400 });
      }

      const roomCode = typeof body?.roomCode === 'string' ? (body.roomCode as string).toUpperCase() : '';
      const playerId = typeof body?.playerId === 'string' ? (body.playerId as string) : '';
      const name = typeof body?.name === 'string' ? (body.name as string) : '';
      const settings = body?.settings as Partial<GameSettings> | undefined;

      if (!roomCode || !playerId) return json({ error: 'missing fields' }, { status: 400 });

      const game = createInitialState(roomCode, playerId);
      if (settings && typeof settings === 'object') withSettings(game, settings);
      game.players[playerId]!.name = name.trim() ? name.trim().slice(0, 24) : '호스트';

      await this.save(game);
      return json({ ok: true });
    }

    if (request.headers.get('Upgrade') === 'websocket') {
      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];

      server.accept();
      this.sockets.set(server, { playerId: null });

      server.addEventListener('message', (evt) => {
        void (async () => {
          try {
            const raw = typeof evt.data === 'string' ? evt.data : '';
            const msg = JSON.parse(raw) as ClientToServerMessage;
            await this.handle(server, msg);
          } catch (e) {
            const message = e instanceof Error ? e.message : 'unknown error';
            this.error(server, message === 'no player' ? '먼저 방에 참가해 주세요.' : message);
          }
        })();
      });

      const cleanup = () => {
        try {
          this.sockets.delete(server);
        } catch {
          // ignore
        }
      };

      server.addEventListener('close', cleanup);
      server.addEventListener('error', cleanup);

      return new Response(null, { status: 101, webSocket: client });
    }

    return new Response('not found', { status: 404 });
  }
}

