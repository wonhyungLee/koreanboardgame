import { BOARD, isBoardPos } from './board.js';
import type {
  GameSettings,
  GameState,
  GroupState,
  LogEntry,
  Pos,
  TeamId,
  YutResult,
  YutResultKind
} from './types.js';

function now() {
  return Date.now();
}

function uid(prefix = '') {
  return prefix + Math.random().toString(16).slice(2) + Math.random().toString(16).slice(2);
}

function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n));
}

export const DEFAULT_SETTINGS: GameSettings = {
  enableBackdo: true,
  stickFlatProb: 0.5,
  backdoWhenNoPiece: 'skip'
};

export function createInitialState(roomCode: string, hostPlayerId: string): GameState {
  const teams = {
    A: { id: 'A' as const, name: '파란팀', color: '#1d4ed8' },
    B: { id: 'B' as const, name: '빨간팀', color: '#dc2626' }
  };

  const groups: Record<string, GroupState> = {};

  // 4 pieces per team.
  for (const teamId of ['A', 'B'] as const) {
    for (let i = 0; i < 4; i++) {
      const pieceId = `${teamId}${i}`;
      const groupId = uid('g_');
      groups[groupId] = {
        id: groupId,
        teamId,
        pieces: [pieceId],
        pos: 'OFF',
        prevPos: null
      };
    }
  }

  const state: GameState = {
    version: 1,
    phase: 'lobby',
    roomCode,
    settings: { ...DEFAULT_SETTINGS },
    players: {
      [hostPlayerId]: {
        id: hostPlayerId,
        name: '호스트',
        teamId: null,
        isHost: true,
        joinedAt: now()
      }
    },
    teams,
    turn: {
      teamId: 'A',
      throwCredits: 1,
      pending: []
    },
    groups,
    winnerTeamId: null,
    log: []
  };

  addLog(state, `방 생성됨: ${roomCode}`);
  return state;
}

export function withSettings(state: GameState, patch: Partial<GameSettings>) {
  state.settings = {
    ...state.settings,
    ...patch,
    stickFlatProb: clamp(patch.stickFlatProb ?? state.settings.stickFlatProb, 0.45, 0.65)
  };
}

export function addLog(state: GameState, text: string) {
  const entry: LogEntry = { id: uid('log_'), at: now(), text };
  state.log = [...state.log.slice(-49), entry];
}

export function startGame(state: GameState) {
  if (state.phase !== 'lobby') throw new Error('already started');
  state.phase = 'playing';
  state.turn = { teamId: 'A', throwCredits: 1, pending: [] };
  addLog(state, '게임 시작');
}

function rollStick(pFlat: number) {
  return Math.random() < pFlat ? 'FLAT' : 'ROUND';
}

export function rollYut(settings: GameSettings): YutResultKind {
  // Model: 4 sticks with flat probability.
  // BACKDO: if exactly 1 flat and it's the marked stick.
  const p = clamp(settings.stickFlatProb, 0.45, 0.65);
  const marked = rollStick(p);
  const others = [rollStick(p), rollStick(p), rollStick(p)];
  const flatCount = (marked === 'FLAT' ? 1 : 0) + others.filter((s) => s === 'FLAT').length;

  if (flatCount === 0) return 'MO';
  if (flatCount === 4) return 'YUT';
  if (flatCount === 3) return 'GEOL';
  if (flatCount === 2) return 'GAE';

  // flatCount === 1
  if (settings.enableBackdo && marked === 'FLAT') return 'BACKDO';
  return 'DO';
}

export function createResult(kind: YutResultKind): YutResult {
  return { id: uid('r_'), kind, createdAt: now() };
}

function stepsFor(kind: YutResultKind): number {
  switch (kind) {
    case 'DO':
      return 1;
    case 'GAE':
      return 2;
    case 'GEOL':
      return 3;
    case 'YUT':
      return 4;
    case 'MO':
      return 5;
    case 'BACKDO':
      return -1;
  }
}

export function canThrow(state: GameState, teamId: TeamId) {
  return state.phase === 'playing' && state.turn.teamId === teamId && state.turn.throwCredits > 0;
}

export function applyThrow(state: GameState, teamId: TeamId) {
  if (!canThrow(state, teamId)) throw new Error('cannot throw');

  state.turn.throwCredits -= 1;

  const kind = rollYut(state.settings);
  const result = createResult(kind);
  state.turn.pending = [...state.turn.pending, result];

  if (kind === 'YUT' || kind === 'MO') {
    state.turn.throwCredits += 1;
  }

  addLog(state, `${teamId} 던짐: ${kind}`);

  // If BACKDO but no piece on board, apply setting.
  if (kind === 'BACKDO') {
    const hasOnBoard = Object.values(state.groups).some(
      (g) => g.teamId === teamId && g.pos !== 'OFF' && g.pos !== 'FIN'
    );
    if (!hasOnBoard) {
      if (state.settings.backdoWhenNoPiece === 'skip') {
        addLog(state, `뒷도: 말이 없어 차례를 넘깁니다`);
        // Consume this result immediately.
        state.turn.pending = state.turn.pending.filter((r) => r.id !== result.id);
        endTurnIfDone(state);
      } else if (state.settings.backdoWhenNoPiece === 'treat_as_do') {
        // Convert to DO.
        const patched: YutResult = { ...result, kind: 'DO' };
        state.turn.pending = state.turn.pending.map((r) => (r.id === result.id ? patched : r));
        addLog(state, `뒷도: 말이 없어 '도'로 처리`);
      }
    }
  }

  bump(state);
  return result;
}

function bump(state: GameState) {
  state.version += 1;
}

export interface MoveOption {
  groupId: string;
  resultId: string;
  dest: Pos;
  path: Pos[];
}

function exploreForward(from: Pos, steps: number): Array<{ dest: Pos; path: Pos[] }> {
  if (steps <= 0) return [];

  const out: Array<{ dest: Pos; path: Pos[] }> = [];

  const dfs = (pos: Pos, remaining: number, path: Pos[]) => {
    if (remaining === 0) {
      out.push({ dest: pos, path });
      return;
    }

    const node = BOARD.nodes[pos];
    if (!node) return;
    if (pos === 'FIN') {
      out.push({ dest: 'FIN', path });
      return;
    }

    const nexts = node.next;
    for (const n of nexts) {
      const nextPos = n;
      if (nextPos === 'FIN') {
        out.push({ dest: 'FIN', path: [...path, 'FIN'] });
        continue;
      }
      dfs(nextPos, remaining - 1, [...path, nextPos]);
    }
  };

  dfs(from, steps, [from]);

  // De-dup by dest with the shortest path (all equal length in this graph).
  const seen = new Map<Pos, { dest: Pos; path: Pos[] }>();
  for (const item of out) {
    const prev = seen.get(item.dest);
    if (!prev || item.path.length < prev.path.length) seen.set(item.dest, item);
  }
  return [...seen.values()];
}

export function legalMoves(state: GameState, teamId: TeamId): MoveOption[] {
  if (state.phase !== 'playing') return [];
  if (state.turn.teamId !== teamId) return [];

  const options: MoveOption[] = [];

  for (const result of state.turn.pending) {
    const steps = stepsFor(result.kind);

    for (const group of Object.values(state.groups)) {
      if (group.teamId !== teamId) continue;
      if (group.pos === 'FIN') continue;

      if (steps > 0) {
        const startPos = group.pos;
        const paths = exploreForward(startPos, steps);
        for (const p of paths) {
          options.push({ groupId: group.id, resultId: result.id, dest: p.dest, path: p.path });
        }
      } else {
        // BACKDO
        if (!state.settings.enableBackdo) continue;

        if (group.pos === 'OFF') {
          // Can't move back from OFF.
          continue;
        }

        const back = group.prevPos;
        if (!back) continue;
        options.push({ groupId: group.id, resultId: result.id, dest: back, path: [group.pos, back] });
      }
    }
  }

  // Filter impossible: moving to OFF is not a thing here.
  return options.filter((o) => o.dest !== 'OFF');
}

function findGroup(state: GameState, groupId: string) {
  const g = state.groups[groupId];
  if (!g) throw new Error('group not found');
  return g;
}

function findResult(state: GameState, resultId: string) {
  const r = state.turn.pending.find((x) => x.id === resultId);
  if (!r) throw new Error('result not found');
  return r;
}

function groupsAt(state: GameState, pos: Pos) {
  return Object.values(state.groups).filter((g) => g.pos === pos && g.pos !== 'OFF' && g.pos !== 'FIN');
}

function splitToOff(state: GameState, teamId: TeamId, pieces: string[]) {
  for (const pieceId of pieces) {
    const gid = uid('g_');
    state.groups[gid] = { id: gid, teamId, pieces: [pieceId], pos: 'OFF', prevPos: null };
  }
}

function removeGroup(state: GameState, groupId: string) {
  const g = state.groups[groupId];
  if (!g) return;
  delete state.groups[groupId];
}

function mergeGroups(state: GameState, baseId: string, intoId: string, prevPosForMerged: Pos | null) {
  const a = state.groups[baseId];
  const b = state.groups[intoId];
  if (!a || !b) return;
  if (a.teamId !== b.teamId) throw new Error('cannot merge different teams');
  if (a.pos !== b.pos) throw new Error('cannot merge different positions');

  const mergedPieces = [...a.pieces, ...b.pieces].sort();
  b.pieces = mergedPieces;
  b.prevPos = prevPosForMerged;
  removeGroup(state, baseId);
  return b;
}

function endTurnIfDone(state: GameState) {
  if (state.turn.pending.length > 0) return;
  if (state.turn.throwCredits > 0) return;

  const next: TeamId = state.turn.teamId === 'A' ? 'B' : 'A';
  state.turn = { teamId: next, throwCredits: 1, pending: [] };
  addLog(state, `턴 종료. 다음: ${next}`);
}

function checkWinner(state: GameState) {
  for (const teamId of ['A', 'B'] as const) {
    const piecesTotal = 4;
    let finished = 0;
    for (const g of Object.values(state.groups)) {
      if (g.teamId !== teamId) continue;
      for (const p of g.pieces) {
        if (g.pos === 'FIN') finished += 1;
      }
    }

    if (finished >= piecesTotal) {
      state.winnerTeamId = teamId;
      state.phase = 'ended';
      addLog(state, `${teamId} 승리!`);
      break;
    }
  }
}

export function applyMove(state: GameState, teamId: TeamId, resultId: string, groupId: string, dest: Pos) {
  if (state.phase !== 'playing') throw new Error('not playing');
  if (state.turn.teamId !== teamId) throw new Error('not your turn');

  const result = findResult(state, resultId);
  const group = findGroup(state, groupId);
  if (group.teamId !== teamId) throw new Error('wrong team');

  // Validate destination against computed legal moves.
  const options = legalMoves(state, teamId).filter((o) => o.resultId === resultId && o.groupId === groupId);
  const chosen = options.find((o) => o.dest === dest);
  if (!chosen) throw new Error('illegal move');

  // Consume the result.
  state.turn.pending = state.turn.pending.filter((r) => r.id !== resultId);

  const fromPos = group.pos;
  const toPos = dest;

  // Move group.
  group.pos = toPos;
  group.prevPos = chosen.path.length >= 2 ? chosen.path[chosen.path.length - 2] ?? null : null;

  // If finished, keep as FIN.
  if (toPos === 'FIN') {
    addLog(state, `${teamId} 말 (${group.pieces.join(',')}) 완주`);
    checkWinner(state);
    bump(state);
    endTurnIfDone(state);
    bump(state);
    return;
  }

  // Capture or merge at destination.
  const here = groupsAt(state, toPos).filter((g) => g.id !== group.id);

  // Capture opponents.
  const opponents = here.filter((g) => g.teamId !== teamId);
  if (opponents.length > 0) {
    for (const og of opponents) {
      addLog(state, `${teamId} 잡기: ${og.teamId} 말 (${og.pieces.join(',')})`);
      const capturedPieces = og.pieces;
      removeGroup(state, og.id);
      splitToOff(state, og.teamId, capturedPieces);
    }

    // Extra throw for capture, but not double if using YUT/MO.
    if (result.kind !== 'YUT' && result.kind !== 'MO') {
      state.turn.throwCredits += 1;
    }
  }

  // Merge own stacks.
  const allies = here.filter((g) => g.teamId === teamId);
  if (allies.length > 0) {
    // Merge into the first ally group (stable).
    const into = allies[0]!;
    mergeGroups(state, group.id, into.id, group.prevPos);
    addLog(state, `${teamId} 업기: ${into.pieces.length}개 말 함께 이동`);
  }

  addLog(state, `${teamId} 이동: ${fromPos} -> ${toPos}`);

  checkWinner(state);
  endTurnIfDone(state);
  bump(state);
}

export function summarizeKind(kind: YutResultKind) {
  switch (kind) {
    case 'DO':
      return '도(1)';
    case 'GAE':
      return '개(2)';
    case 'GEOL':
      return '걸(3)';
    case 'YUT':
      return '윷(4, 한번 더)';
    case 'MO':
      return '모(5, 한번 더)';
    case 'BACKDO':
      return '뒷도(-1)';
  }
}

export function groupDisplayPos(pos: Pos) {
  if (pos === 'OFF') return '대기';
  if (pos === 'FIN') return '완주';
  return pos;
}

export function nodeLabel(pos: Pos) {
  if (!isBoardPos(pos)) return null;
  return BOARD.nodes[pos]?.label ?? null;
}
