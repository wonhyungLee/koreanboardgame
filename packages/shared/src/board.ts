import type { Pos } from './types.js';

export interface Node {
  id: Pos;
  label?: string;
  x: number;
  y: number;
  big?: boolean;
  next: Pos[];
}

export interface Board {
  nodes: Record<Pos, Node>;
  start: Pos; // OFF
  finish: Pos; // FIN
}

const M = 100;
const S = 160;
const TL = { x: M, y: M };
const TR = { x: M + S * 5, y: M };
const BL = { x: M, y: M + S * 5 };
const BR = { x: M + S * 5, y: M + S * 5 };

function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t;
}

function diag(a: { x: number; y: number }, b: { x: number; y: number }, t: number) {
  return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) };
}

// Node ids: outer N0..N19, inner N20..N28.
export const BOARD: Board = (() => {
  const nodes: Record<Pos, Node> = {
    OFF: { id: 'OFF', x: BR.x + 120, y: BR.y - 120, label: 'START', next: ['N0'] },
    FIN: { id: 'FIN', x: BR.x + 120, y: BR.y + 40, label: 'HOME', next: [] }
  };

  // Outer path (counter-clockwise), starting at DO near bottom-right.
  const outer: Array<{ id: Pos; x: number; y: number; label?: string; big?: boolean }> = [
    { id: 'N0', x: BR.x, y: BR.y - S, label: '도' },
    { id: 'N1', x: BR.x, y: BR.y - S * 2, label: '개' },
    { id: 'N2', x: BR.x, y: BR.y - S * 3, label: '걸' },
    { id: 'N3', x: BR.x, y: BR.y - S * 4, label: '윷' },
    { id: 'N4', x: TR.x, y: TR.y, label: '모', big: true },

    { id: 'N5', x: TR.x - S, y: TR.y },
    { id: 'N6', x: TR.x - S * 2, y: TR.y },
    { id: 'N7', x: TR.x - S * 3, y: TR.y },
    { id: 'N8', x: TR.x - S * 4, y: TR.y },
    { id: 'N9', x: TL.x, y: TL.y, big: true },

    { id: 'N10', x: TL.x, y: TL.y + S },
    { id: 'N11', x: TL.x, y: TL.y + S * 2 },
    { id: 'N12', x: TL.x, y: TL.y + S * 3 },
    { id: 'N13', x: TL.x, y: TL.y + S * 4 },
    { id: 'N14', x: BL.x, y: BL.y, big: true },

    { id: 'N15', x: BL.x + S, y: BL.y },
    { id: 'N16', x: BL.x + S * 2, y: BL.y },
    { id: 'N17', x: BL.x + S * 3, y: BL.y },
    { id: 'N18', x: BL.x + S * 4, y: BL.y },
    { id: 'N19', x: BR.x, y: BR.y, label: '참먹이', big: true }
  ];

  for (let i = 0; i < outer.length; i++) {
    const cur = outer[i]!;
    const next = outer[i + 1]?.id ?? 'FIN';
    nodes[cur.id] = {
      id: cur.id,
      x: cur.x,
      y: cur.y,
      label: cur.label,
      big: cur.big,
      next: [next]
    };
  }

  // Inner nodes: two diagonals share center N22.
  const center = { x: (TL.x + BR.x) / 2, y: (TL.y + BR.y) / 2 };

  // Diagonal 1: N4 (TR) -> N20 -> N21 -> N22 -> N23 -> N24 -> N14 (BL)
  const d1a = diag(TR, center, 1 / 3);
  const d1b = diag(TR, center, 2 / 3);
  const d1c = diag(center, BL, 1 / 3);
  const d1d = diag(center, BL, 2 / 3);

  nodes.N20 = { id: 'N20', x: d1a.x, y: d1a.y, next: ['N21'] };
  nodes.N21 = { id: 'N21', x: d1b.x, y: d1b.y, next: ['N22'] };
  // Center: branching to both diagonals.
  nodes.N22 = { id: 'N22', x: center.x, y: center.y, big: true, next: ['N23', 'N27'] };
  nodes.N23 = { id: 'N23', x: d1c.x, y: d1c.y, next: ['N24'] };
  nodes.N24 = { id: 'N24', x: d1d.x, y: d1d.y, next: ['N14'] };

  // Diagonal 2: N9 (TL) -> N25 -> N26 -> N22 -> N27 -> N28 -> N19 (BR)
  const d2a = diag(TL, center, 1 / 3);
  const d2b = diag(TL, center, 2 / 3);
  const d2c = diag(center, BR, 1 / 3);
  const d2d = diag(center, BR, 2 / 3);

  nodes.N25 = { id: 'N25', x: d2a.x, y: d2a.y, next: ['N26'] };
  nodes.N26 = { id: 'N26', x: d2b.x, y: d2b.y, next: ['N22'] };
  nodes.N27 = { id: 'N27', x: d2c.x, y: d2c.y, next: ['N28'] };
  nodes.N28 = { id: 'N28', x: d2d.x, y: d2d.y, next: ['N19'] };

  // Add shortcut entries on corners (in addition to default next along outer).
  // TR corner N4 can go to N5 (outer) or enter diagonal via N20.
  nodes.N4.next = ['N5', 'N20'];
  // TL corner N9 can go to N10 (outer) or enter diagonal via N25.
  nodes.N9.next = ['N10', 'N25'];

  return { nodes, start: 'OFF', finish: 'FIN' };
})();

export function isBoardPos(pos: Pos): pos is Exclude<Pos, 'OFF' | 'FIN'> {
  return pos.startsWith('N');
}
