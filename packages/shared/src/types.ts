export type RoomCode = string;
export type PlayerId = string;

export type TeamId = 'A' | 'B';

export type YutResultKind = 'DO' | 'GAE' | 'GEOL' | 'YUT' | 'MO' | 'BACKDO';

export type Pos = 'OFF' | 'FIN' | `N${number}`;

export interface Player {
  id: PlayerId;
  name: string;
  teamId: TeamId | null;
  isHost: boolean;
  joinedAt: number;
}

export interface Team {
  id: TeamId;
  name: string;
  color: string;
}

export interface YutResult {
  id: string;
  kind: YutResultKind;
  createdAt: number;
}

export interface GroupState {
  id: string;
  teamId: TeamId;
  pieces: string[];
  pos: Pos;
  // For BACKDO: the previous position along the last path this group took.
  prevPos: Pos | null;
}

export type GamePhase = 'lobby' | 'playing' | 'ended';

export interface GameSettings {
  enableBackdo: boolean;
  // Probability that a stick's flat side is up. 0.5 = idealized.
  stickFlatProb: number;
  // If BACKDO is rolled but the team has no piece on board, how to handle.
  backdoWhenNoPiece: 'skip' | 'treat_as_do';
}

export interface TurnState {
  teamId: TeamId;
  // Remaining throw credits. Start of turn = 1.
  throwCredits: number;
  pending: YutResult[];
}

export interface LogEntry {
  id: string;
  at: number;
  text: string;
}

export interface GameState {
  version: number;
  phase: GamePhase;
  roomCode: RoomCode;

  settings: GameSettings;

  players: Record<PlayerId, Player>;
  teams: Record<TeamId, Team>;

  turn: TurnState;

  // A group is a stack of one or more pieces that always move together.
  groups: Record<string, GroupState>;

  winnerTeamId: TeamId | null;
  log: LogEntry[];
}

export type ClientToServerMessage =
  | { type: 'create_room'; playerId: PlayerId; name: string; settings?: Partial<GameSettings> }
  | { type: 'join_room'; roomCode: RoomCode; playerId: PlayerId; name: string }
  | { type: 'set_name'; name: string }
  | { type: 'set_team'; teamId: TeamId | null }
  | { type: 'start_game' }
  | { type: 'throw' }
  | { type: 'move'; resultId: string; groupId: string; dest: Pos }
  | { type: 'ping'; t: number };

export type ServerToClientMessage =
  | { type: 'state'; state: GameState }
  | { type: 'error'; message: string }
  | { type: 'pong'; t: number };
