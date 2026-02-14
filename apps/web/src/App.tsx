import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  ClientToServerMessage,
  GameState,
  PlayerId,
  Pos,
  ServerToClientMessage,
  TeamId
} from '@yut/shared';
import { BOARD, legalMoves, summarizeKind } from '@yut/shared';

import './App.css';

type ConnStatus = 'disconnected' | 'connecting' | 'connected';

function uid() {
  return Math.random().toString(16).slice(2) + Math.random().toString(16).slice(2);
}

function httpBase() {
  const env = (import.meta as any).env as Record<string, string | undefined>;
  const url = env.VITE_HTTP_URL;
  if (url) return url.replace(/\/$/, '');

  const proto = location.protocol; // http: | https:
  const host = location.hostname;
  const port = env.VITE_BACKEND_PORT ?? env.VITE_WS_PORT ?? '8787';
  return `${proto}//${host}:${port}`;
}

function wsBase() {
  const env = (import.meta as any).env as Record<string, string | undefined>;
  const url = env.VITE_WS_URL;
  if (url) return url.replace(/\/$/, '');

  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const host = location.hostname;
  const port = env.VITE_BACKEND_PORT ?? env.VITE_WS_PORT ?? '8787';
  return `${proto}://${host}:${port}`;
}

function TeamBadge({ teamId }: { teamId: TeamId }) {
  return (
    <span className={teamId === 'A' ? 'teamBadge teamA' : 'teamBadge teamB'}>
      {teamId === 'A' ? '파란팀' : '빨간팀'}
    </span>
  );
}

function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n));
}


export default function App() {
  const [status, setStatus] = useState<ConnStatus>('disconnected');
  const [state, setState] = useState<GameState | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState(() => localStorage.getItem('yut:name') ?? '');
  const [roomCodeInput, setRoomCodeInput] = useState('');

  const playerId = useMemo<PlayerId>(() => {
    const key = 'yut:playerId';
    const existing = localStorage.getItem(key);
    if (existing) return existing;
    const id = `p_${uid()}`;
    localStorage.setItem(key, id);
    return id;
  }, []);

  const wsRef = useRef<WebSocket | null>(null);

  const my = state?.players[playerId] ?? null;
  const myTeamId = my?.teamId ?? null;

  const activeTeamId = state?.turn.teamId ?? 'A';
  const isMyTurn = state?.phase === 'playing' && !!myTeamId && myTeamId === activeTeamId;

  const [selectedResultId, setSelectedResultId] = useState<string | null>(null);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);

  const send = (msg: ClientToServerMessage) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== ws.OPEN) {
      setError('서버와 연결이 끊어졌어요.');
      return;
    }
    ws.send(JSON.stringify(msg));
  };

  const disconnect = () => {
    const ws = wsRef.current;
    wsRef.current = null;
    try {
      ws?.close();
    } catch {
      // ignore
    }
    setStatus('disconnected');
    setState(null);
    setSelectedResultId(null);
    setSelectedGroupId(null);
  };

  const connectToRoom = (roomCode: string) => {
    const code = roomCode.trim().toUpperCase();
    if (!code) return;

    disconnect();
    setError(null);
    setStatus('connecting');

    const ws = new WebSocket(`${wsBase()}/ws/${code}`);
    wsRef.current = ws;

    ws.onopen = () => {
      if (wsRef.current !== ws) return;
      setStatus('connected');
      ws.send(
        JSON.stringify({
          type: 'join_room',
          roomCode: code,
          playerId,
          name: name.trim() || '플레이어'
        } satisfies ClientToServerMessage)
      );
    };
    ws.onclose = () => {
      if (wsRef.current !== ws) return;
      setStatus('disconnected');
    };
    ws.onerror = () => {
      if (wsRef.current !== ws) return;
      setError('연결 오류가 발생했어요.');
    };

    ws.onmessage = (evt) => {
      if (wsRef.current !== ws) return;
      try {
        const msg = JSON.parse(evt.data) as ServerToClientMessage;
        if (msg.type === 'state') {
          setState(msg.state);
          setError(null);

          // Clear selection if it becomes invalid.
          setSelectedResultId((rid) => (msg.state.turn.pending.some((r) => r.id === rid) ? rid : null));
          setSelectedGroupId((gid) => (msg.state.groups[gid ?? ''] ? gid : null));
        } else if (msg.type === 'error') {
          setError(msg.message);
        }
      } catch {
        // ignore
      }
    };
  };

  const createRoom = async () => {
    setError(null);
    setStatus('connecting');
    try {
      const resp = await fetch(`${httpBase()}/api/rooms`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          playerId,
          name: name.trim() || '호스트',
          settings: {
            enableBackdo: true,
            stickFlatProb: 0.5,
            backdoWhenNoPiece: 'skip'
          }
        })
      });
      if (!resp.ok) {
        const txt = await resp.text().catch(() => '');
        setError(txt || '방 생성에 실패했어요.');
        setStatus('disconnected');
        return;
      }
      const data = (await resp.json()) as { roomCode?: string };
      const code = (data.roomCode ?? '').toUpperCase();
      if (!code) {
        setError('방 코드를 받지 못했어요.');
        setStatus('disconnected');
        return;
      }
      connectToRoom(code);
    } catch {
      setError('방 생성 중 오류가 발생했어요.');
      setStatus('disconnected');
    }
  };

  useEffect(() => {
    localStorage.setItem('yut:name', name);
  }, [name]);

  const moveOptions = useMemo(() => {
    if (!state || !myTeamId) return [];
    return legalMoves(state, myTeamId);
  }, [state, myTeamId]);

  const highlightedDests = useMemo(() => {
    if (!selectedGroupId || !selectedResultId) return new Set<Pos>();
    const s = new Set<Pos>();
    for (const o of moveOptions) {
      if (o.groupId === selectedGroupId && o.resultId === selectedResultId) s.add(o.dest);
    }
    return s;
  }, [moveOptions, selectedGroupId, selectedResultId]);

  const canThrow = !!state && !!myTeamId && isMyTurn && state.turn.throwCredits > 0;

  const screen: 'home' | 'lobby' | 'game' = !state ? 'home' : state.phase === 'lobby' ? 'lobby' : 'game';

  const header = (
    <header className="header">
      <div className="brand">
        <div className="brandMark" aria-hidden />
        <div>
          <div className="brandTitle">가족 윷놀이</div>
          <div className="brandSub">모바일에서 함께 즐기는 실시간 보드게임</div>
        </div>
      </div>
      <div className="status">
        <span className={status === 'connected' ? 'dot ok' : 'dot'} />
        <span>{status === 'connected' ? '연결됨' : status === 'connecting' ? '연결중' : '끊김'}</span>
      </div>
    </header>
  );

  return (
    <div className="app">
      {header}

      {error ? <div className="toast">{error}</div> : null}

      <main className="main">
        {screen === 'home' ? (
          <section className="card" style={{ animation: 'popIn 280ms ease-out both' }}>
            <h2>방 만들기 또는 참가하기</h2>
            <div className="field">
              <label>내 이름</label>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="예: 민준" />
            </div>

            <div className="row">
              <button
                className="primary"
                onClick={createRoom}
                disabled={status === 'connecting'}
              >
                새 방 만들기
              </button>
            </div>

            <div className="divider" />

            <div className="field">
              <label>방 코드</label>
              <input
                value={roomCodeInput}
                onChange={(e) => setRoomCodeInput(e.target.value.toUpperCase())}
                placeholder="예: ABC12"
              />
            </div>

            <div className="row">
              <button
                className="secondary"
                onClick={() => connectToRoom(roomCodeInput)}
                disabled={status === 'connecting' || roomCodeInput.trim().length < 4}
              >
                참가하기
              </button>
            </div>

            <p className="hint">
              같은 Wi-Fi가 아니어도 됩니다. 링크를 공유하거나 방 코드를 가족에게 알려주세요.
            </p>
          </section>
        ) : null}

        {screen === 'lobby' && state ? (
          <section className="grid">
            <div className="card">
              <h2>
                방 코드: <span className="code">{state.roomCode}</span>
              </h2>
              <p className="hint">가족이 이 코드를 입력하면 같은 방으로 들어와요.</p>

              <div className="field">
                <label>내 이름</label>
                <input
                  value={my?.name ?? name}
                  onChange={(e) => {
                    const v = e.target.value;
                    setName(v);
                    send({ type: 'set_name', name: v });
                  }}
                />
              </div>

              <div className="row">
                <button
                  className={myTeamId === 'A' ? 'chip chipOn teamA' : 'chip teamA'}
                  onClick={() => send({ type: 'set_team', teamId: 'A' })}
                >
                  파란팀
                </button>
                <button
                  className={myTeamId === 'B' ? 'chip chipOn teamB' : 'chip teamB'}
                  onClick={() => send({ type: 'set_team', teamId: 'B' })}
                >
                  빨간팀
                </button>
                <button
                  className={myTeamId === null ? 'chip chipOn' : 'chip'}
                  onClick={() => send({ type: 'set_team', teamId: null })}
                >
                  관전
                </button>
              </div>

              <div className="divider" />

              <h3>옵션</h3>
              <div className="miniRow">
                <span className="miniLabel">뒷도</span>
                <span className="miniValue">{state.settings.enableBackdo ? '사용' : '미사용'}</span>
              </div>
              <div className="miniRow">
                <span className="miniLabel">앞면 확률</span>
                <span className="miniValue">{Math.round(state.settings.stickFlatProb * 100)}%</span>
              </div>

              {my?.isHost ? (
                <div className="row" style={{ marginTop: 12 }}>
                  <button className="primary" onClick={() => send({ type: 'start_game' })}>
                    게임 시작
                  </button>
                </div>
              ) : (
                <p className="hint">호스트가 게임을 시작할 수 있어요.</p>
              )}
            </div>

            <div className="card">
              <h3>참가자</h3>
              <div className="playerList">
                {Object.values(state.players)
                  .sort((a, b) => a.joinedAt - b.joinedAt)
                  .map((p) => (
                    <div key={p.id} className="playerRow">
                      <div className="playerName">
                        {p.name}
                        {p.isHost ? <span className="host">호스트</span> : null}
                      </div>
                      <div className="playerTeam">
                        {p.teamId ? <TeamBadge teamId={p.teamId} /> : <span className="muted">관전</span>}
                      </div>
                    </div>
                  ))}
              </div>

              <div className="divider" />
              <h3>간단 규칙</h3>
              <ul className="rules">
                <li>도/개/걸/윷/모 만큼 전진합니다.</li>
                <li>윷/모는 한번 더 던집니다.</li>
                <li>내 말 위에 도착하면 업기(함께 이동)됩니다.</li>
                <li>상대 말 위에 도착하면 잡기(상대는 대기로) + 한번 더 던집니다.</li>
                <li>지름길: 큰 점(모서리/가운데)에서 대각선을 선택할 수 있습니다.</li>
              </ul>
            </div>
          </section>
        ) : null}

        {screen === 'game' && state ? (
          <section className="game">
            <div className="boardWrap">
              <Board
                state={state}
                selectedGroupId={selectedGroupId}
                highlightedDests={highlightedDests}
                onSelectGroup={(gid) => setSelectedGroupId(gid)}
                onSelectDest={(dest) => {
                  if (!selectedGroupId || !selectedResultId || !myTeamId) return;
                  send({ type: 'move', resultId: selectedResultId, groupId: selectedGroupId, dest });
                }}
              />
            </div>

            <div className="panel">
              <div className="turnRow">
                <div className="turnTitle">
                  현재 턴: <TeamBadge teamId={state.turn.teamId} />
                </div>
                <div className="turnMeta">던질 수 있는 횟수: {state.turn.throwCredits}</div>
              </div>

              {state.winnerTeamId ? (
                <div className="winner">승리: {state.winnerTeamId === 'A' ? '파란팀' : '빨간팀'}</div>
              ) : null}

              <div className="actions">
                <button
                  className={canThrow ? 'throwBtn' : 'throwBtn disabled'}
                  disabled={!canThrow}
                  onClick={() => {
                    if (!myTeamId) return;
                    send({ type: 'throw' });
                  }}
                >
                  윷 던지기
                </button>

                <div className="pending">
                  <div className="pendingTitle">남은 결과</div>
                  <div className="pendingChips">
                    {state.turn.pending.length === 0 ? (
                      <span className="muted">없음</span>
                    ) : (
                      state.turn.pending.map((r) => {
                        const on = selectedResultId === r.id;
                        return (
                          <button
                            key={r.id}
                            className={on ? 'resChip on' : 'resChip'}
                            onClick={() => setSelectedResultId(r.id)}
                          >
                            {summarizeKind(r.kind)}
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>

                <div className="hint">
                  {isMyTurn
                    ? selectedResultId
                      ? selectedGroupId
                        ? '이동할 칸이 빛나요. 목적지를 눌러 이동하세요.'
                        : '이동할 말을 눌러 선택하세요.'
                      : '결과(칩)를 먼저 선택하세요.'
                    : '내 팀 턴이 오면 던지기/이동을 할 수 있어요.'}
                </div>
              </div>

              <div className="log">
                {state.log
                  .slice()
                  .reverse()
                  .map((l) => (
                    <div key={l.id} className="logRow">
                      {l.text}
                    </div>
                  ))}
              </div>
            </div>
          </section>
        ) : null}
      </main>

      <footer className="footer">
        <span className="muted">
          HTTP: {httpBase()} | WS: {wsBase()}
        </span>
      </footer>
    </div>
  );
}

function Board({
  state,
  selectedGroupId,
  highlightedDests,
  onSelectGroup,
  onSelectDest
}: {
  state: GameState;
  selectedGroupId: string | null;
  highlightedDests: Set<Pos>;
  onSelectGroup: (groupId: string) => void;
  onSelectDest: (dest: Pos) => void;
}) {
  const vb = 1100;
  const pad = 40;

  const nodes = Object.values(BOARD.nodes).filter((n) => n.id !== 'OFF' && n.id !== 'FIN');

  const groups = Object.values(state.groups);
  const offGroups = groups.filter((g) => g.pos === 'OFF');
  const finGroups = groups.filter((g) => g.pos === 'FIN');
  const onBoardGroups = groups.filter((g) => g.pos !== 'OFF' && g.pos !== 'FIN');

  // Render board lines.
  const lines: Array<[Pos, Pos]> = [];
  for (const n of nodes) {
    for (const nxt of n.next) {
      if (nxt === 'FIN') continue;
      if (nxt === 'OFF') continue;
      if (n.id === 'OFF' || n.id === 'FIN') continue;
      lines.push([n.id, nxt]);
    }
  }

  const uniqLines = new Map<string, [Pos, Pos]>();
  for (const [a, b] of lines) {
    const key = `${a}->${b}`;
    uniqLines.set(key, [a, b]);
  }

  return (
    <svg className="board" viewBox={`0 0 ${vb} ${vb}`} role="img" aria-label="윷놀이 판">
      <defs>
        <filter id="soft" x="-20%" y="-20%" width="140%" height="140%">
          <feDropShadow dx="0" dy="8" stdDeviation="10" floodColor="rgba(0,0,0,0.18)" />
        </filter>
      </defs>

      <rect x={pad} y={pad} width={vb - pad * 2} height={vb - pad * 2} rx={36} className="boardBg" />

      {/* edges */}
      {Array.from(uniqLines.values()).map(([a, b]) => {
        const A = BOARD.nodes[a];
        const B = BOARD.nodes[b];
        if (!A || !B) return null;
        return (
          <line
            key={`${a}-${b}`}
            x1={A.x}
            y1={A.y}
            x2={B.x}
            y2={B.y}
            className="edge"
          />
        );
      })}

      {/* nodes */}
      {nodes.map((n) => {
        const isHot = highlightedDests.has(n.id);
        const r = n.big ? 26 : 18;
        const clickable = isHot;
        return (
          <g
            key={n.id}
            onClick={clickable ? () => onSelectDest(n.id) : undefined}
            style={clickable ? { cursor: 'pointer' } : undefined}
          >
            <circle cx={n.x} cy={n.y} r={r} className={isHot ? 'node hot' : n.big ? 'node big' : 'node'} />
            {n.label ? (
              <text x={n.x} y={n.y + (n.big ? 46 : 40)} className="nodeLabel">
                {n.label}
              </text>
            ) : null}
          </g>
        );
      })}

      {/* groups on board */}
      {onBoardGroups.map((g) => {
          const n = BOARD.nodes[g.pos];
          if (!n) return null;

          const teamColor = state.teams[g.teamId].color;
          const isSel = selectedGroupId === g.id;
          const count = g.pieces.length;

          // Slight offset for stacks.
          const ox = clamp(count - 1, 0, 3) * 10;
          const oy = clamp(count - 1, 0, 3) * -10;

          return (
            <g
              key={g.id}
              onClick={() => onSelectGroup(g.id)}
              style={{ cursor: 'pointer' }}
              filter={isSel ? 'url(#soft)' : undefined}
            >
              <circle
                cx={n.x + ox}
                cy={n.y + oy}
                r={22}
                fill={teamColor}
                stroke="rgba(0,0,0,0.25)"
                strokeWidth={3}
              />
              <text x={n.x + ox} y={n.y + oy + 6} textAnchor="middle" className="pieceText">
                {count}
              </text>
            </g>
          );
        })}

      {/* OFF area hint */}
      <StartFinish
        state={state}
        selectedGroupId={selectedGroupId}
        highlightedDests={highlightedDests}
        offGroups={offGroups}
        finGroups={finGroups}
        onSelectGroup={onSelectGroup}
        onSelectDest={onSelectDest}
      />
    </svg>
  );
}

function StartFinish({
  state,
  selectedGroupId,
  highlightedDests,
  offGroups,
  finGroups,
  onSelectGroup,
  onSelectDest
}: {
  state: GameState;
  selectedGroupId: string | null;
  highlightedDests: Set<Pos>;
  offGroups: Array<{ id: string; teamId: TeamId; pieces: string[] }>;
  finGroups: Array<{ id: string; teamId: TeamId; pieces: string[] }>;
  onSelectGroup: (groupId: string) => void;
  onSelectDest: (dest: Pos) => void;
}) {
  const off = BOARD.nodes.OFF;
  const fin = BOARD.nodes.FIN;
  const finHot = highlightedDests.has('FIN');

  const offA = offGroups.filter((g) => g.teamId === 'A');
  const offB = offGroups.filter((g) => g.teamId === 'B');
  const finA = finGroups.filter((g) => g.teamId === 'A');
  const finB = finGroups.filter((g) => g.teamId === 'B');

  const renderTray = (
    list: Array<{ id: string; teamId: TeamId; pieces: string[] }>,
    origin: { x: number; y: number },
    dir: 1 | -1
  ) => {
    return list.map((g, i) => {
      const teamColor = state.teams[g.teamId].color;
      const isSel = selectedGroupId === g.id;
      const x = origin.x + (i % 2) * 26;
      const y = origin.y + Math.floor(i / 2) * 26 * dir;
      return (
        <g
          key={g.id}
          onClick={() => onSelectGroup(g.id)}
          style={{ cursor: 'pointer' }}
          filter={isSel ? 'url(#soft)' : undefined}
        >
          <circle cx={x} cy={y} r={16} fill={teamColor} stroke="rgba(0,0,0,0.25)" strokeWidth={3} />
          <text x={x} y={y + 6} textAnchor="middle" className="pieceText" style={{ fontSize: 16 }}>
            {g.pieces.length}
          </text>
        </g>
      );
    });
  };

  return (
    <g>
      {/* OFF: waiting pieces */}
      <g>
        <circle cx={off.x} cy={off.y} r={22} className="node off" />
        <text x={off.x} y={off.y + 44} className="nodeLabel">
          시작
        </text>
        {renderTray(offA, { x: off.x - 56, y: off.y - 10 }, -1)}
        {renderTray(offB, { x: off.x - 56, y: off.y + 10 }, 1)}
      </g>

      {/* FIN: home */}
      <g onClick={finHot ? () => onSelectDest('FIN') : undefined} style={finHot ? { cursor: 'pointer' } : undefined}>
        <circle cx={fin.x} cy={fin.y} r={22} className={finHot ? 'node hot' : 'node'} />
        <text x={fin.x} y={fin.y + 44} className="nodeLabel">
          완주
        </text>
        {renderTray(finA, { x: fin.x - 56, y: fin.y - 10 }, -1)}
        {renderTray(finB, { x: fin.x - 56, y: fin.y + 10 }, 1)}
      </g>
    </g>
  );
}
