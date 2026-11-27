// Fast drop-in for makefun-diff 1.0.0: run(input) returns the exact same
// patch string as the reference for every { old, new } pair of texts.
//
// Lines are cut after every "\n" (a "\r" belongs to its line); a final line
// without "\n" is a line too; the empty text has no lines. Two lines match
// only when identical code units, newline included.
//
// Edit script: longest common prefix of lines, then longest common suffix of
// the rest, then Myers's greedy furthest-reaching search between them. On
// each diagonal the path reaching furthest into the old text wins; when a
// deletion and an insertion reach the same point the deletion wins; moves
// past either text's end are not candidates; every run of equal lines is
// followed as far as it goes; the first path reaching both ends is the
// script.
//
// Speed: lines are interned to integer ids once per case, so the search
// compares ints, not strings. The search keeps its furthest-reaching table
// in Int32Arrays (one row per edit count) and rebuilds the script by
// backtracking that table with the same tie-break, instead of allocating a
// path object per step.

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;
const CONTEXT = 3;

/**
 * Cut a text into line contents (no "\n" attached): parts[0..count) are the
 * lines; every line ends with "\n" except, when bare is set, the last one.
 * The empty text has count 0; "\n" has count 1 (one empty line).
 */
function tokenize(text) {
  const parts = text.split('\n');
  if (parts[parts.length - 1] === '') return { parts, count: parts.length - 1, bare: false };
  return { parts, count: parts.length, bare: true };
}

/**
 * Intern every line to a small integer id (shared map across both texts).
 * A line with its "\n" keys on its content; the bare last line keys on
 * content + "\n", which no content key can equal (contents hold no "\n"),
 * so ids match exactly when the full lines (newline included) match.
 */
function intern(tok, map) {
  const { parts, count, bare } = tok;
  const ids = new Int32Array(count);
  const lastIdx = count - 1;
  for (let i = 0; i < count; i++) {
    const s = bare && i === lastIdx ? parts[i] + '\n' : parts[i];
    let id = map.get(s);
    if (id === undefined) {
      id = map.size;
      map.set(s, id);
    }
    ids[i] = id;
  }
  return ids;
}

/**
 * The edit runs for As[0..N) into Bs[0..M) as parallel arrays
 * [kinds, counts], kinds in {KEEP, DELETE, INSERT}, merged so no two
 * neighbours share a kind. Greedy Myers furthest-reaching search with the
 * deletion-wins tie-break, backtracked from the stored table. As and Bs
 * carry distinct sentinels at [N] and [M] that never compare equal (nor to
 * any real id), so a snake stops at either end with no bounds checks.
 */
function editRuns(As, N, Bs, M) {
  // Row d of the table (at offset d(d+1)/2 in buf) holds, for diagonals
  // k = -d, -d+2, ..., d (index j = (k + d) / 2), the furthest x (old lines
  // consumed) reachable with d edits, after following the snake. An
  // unreachable diagonal holds INF, larger than any bound a candidate is
  // tested against, so the candidate checks need no separate reachability
  // test.
  const INF = 0x3fffffff;
  // Sized for an edit count around 4,000 (the cases' band); grows if needed.
  let buf = new Int32Array(1 << 23);
  let x = 0;
  let y = 0;
  while (As[x] === Bs[y]) {
    x++;
    y++;
  }
  buf[0] = x;
  let D = 0;
  if (x < N || y < M) {
    const maxEdit = N + M;
    outer: for (let d = 1; d <= maxEdit; d++) {
      const prevOff = (d * (d - 1)) / 2;
      const curOff = (d * (d + 1)) / 2;
      const need = curOff + d + 1;
      if (need > buf.length) {
        const nb = new Int32Array(Math.max(need, buf.length * 2));
        nb.set(buf);
        buf = nb;
      }
      // Insertion from diagonal k+1 is allowed while its y < M, i.e. its
      // x < M + k + 1; lim tracks that bound as k steps by 2.
      let lim = M - d + 1;
      for (let j = 0, k = -d; j <= d; j++, k += 2, lim += 2) {
        // Deletion comes from diagonal k-1 (prev index j-1), insertion from
        // diagonal k+1 (prev index j).
        let xDel = -1;
        let xIns = -1;
        if (j > 0) {
          const px = buf[prevOff + j - 1];
          if (px < N) xDel = px + 1;
        }
        if (j < d) {
          const px = buf[prevOff + j];
          if (px < lim) xIns = px;
        }
        if (xDel < 0 && xIns < 0) {
          buf[curOff + j] = INF;
          continue;
        }
        let cx = xDel >= xIns ? xDel : xIns;
        let cy = cx - k;
        while (As[cx] === Bs[cy]) {
          cx++;
          cy++;
        }
        buf[curOff + j] = cx;
      }
      // Only diagonal k = N - M can reach both ends; check it once per row.
      const jT = (N - M + d) / 2;
      if (Number.isInteger(jT) && jT >= 0 && jT <= d && buf[curOff + jT] === N) {
        D = d;
        break outer;
      }
    }
  }

  // Backtrack from (D, k = N - M, x = N) to (0, 0), reapplying the same
  // candidate rule at each step. steps collects [snakeAfterEdit, editKind]
  // backwards; the final entry is the opening snake with kind -1.
  const steps = [];
  let k = N - M;
  x = N;
  for (let d = D; d > 0; d--) {
    const prevOff = (d * (d - 1)) / 2;
    const j = (k + d) / 2;
    let xDel = -1;
    let xIns = -1;
    if (j > 0) {
      const px = buf[prevOff + j - 1];
      if (px < N) xDel = px + 1;
    }
    if (j < d) {
      const px = buf[prevOff + j];
      if (px - (k + 1) < M) xIns = px;
    }
    if (xDel >= xIns) {
      steps.push(x - xDel, DELETE);
      x = buf[prevOff + j - 1];
      k -= 1;
    } else {
      steps.push(x - xIns, INSERT);
      x = buf[prevOff + j];
      k += 1;
    }
  }
  steps.push(x, -1);

  // Replay forward: opening snake, then each edit followed by its snake,
  // merging neighbours of the same kind.
  const kinds = [];
  const counts = [];
  const push = (kind, count) => {
    if (count <= 0) return;
    const last = kinds.length - 1;
    if (last >= 0 && kinds[last] === kind) counts[last] += count;
    else {
      kinds.push(kind);
      counts.push(count);
    }
  };
  for (let i = steps.length - 2; i >= 0; i -= 2) {
    const snake = steps[i];
    const kind = steps[i + 1];
    if (kind >= 0) push(kind, 1);
    push(KEEP, snake);
  }
  return [kinds, counts];
}

/**
 * One patch line: op + the line's content + "\n", plus "%" on its own line
 * when the line is its text's bare last line (no "\n" of its own).
 */
function written(op, tok, i) {
  const s = tok.parts[i];
  return tok.bare && i === tok.count - 1 ? op + s + '\n%\n' : op + s + '\n';
}

/** makefun-diff 1.0.0's answer for one case's input { old, new }. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const a = tokenize(input.old);
  const b = tokenize(input.new);
  const n = a.count;
  const m = b.count;
  const map = new Map();
  const A = intern(a, map);
  const B = intern(b, map);

  let prefix = 0;
  const minLen = n < m ? n : m;
  while (prefix < minLen && A[prefix] === B[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && A[n - 1 - suffix] === B[m - 1 - suffix]) suffix++;

  const N = n - prefix - suffix;
  const M = m - prefix - suffix;
  const As = new Int32Array(N + 1);
  As.set(A.subarray(prefix, prefix + N));
  As[N] = -2;
  const Bs = new Int32Array(M + 1);
  Bs.set(B.subarray(prefix, prefix + M));
  Bs[M] = -3;
  const [midKinds, midCounts] = editRuns(As, N, Bs, M);
  const kinds = [];
  const counts = [];
  const push = (kind, count) => {
    if (count <= 0) return;
    const last = kinds.length - 1;
    if (last >= 0 && kinds[last] === kind) counts[last] += count;
    else {
      kinds.push(kind);
      counts.push(count);
    }
  };
  push(KEEP, prefix);
  for (let i = 0; i < midKinds.length; i++) push(midKinds[i], midCounts[i]);
  push(KEEP, suffix);

  // Change stretches between kept lines: [oldAt, newAt, dels, ins].
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (let i = 0; i < kinds.length; i++) {
    const kind = kinds[i];
    const count = counts[i];
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c[0] + c[2] !== o || c[1] + c[3] !== p) {
      c = [o, p, 0, 0];
      changes.push(c);
    }
    if (kind === DELETE) {
      c[2] += count;
      o += count;
      deleted += count;
    } else {
      c[3] += count;
      p += count;
      inserted += count;
    }
  }

  // Hunks: change stretches at most 2*CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h === undefined ? undefined : h[h.length - 1];
    if (prev !== undefined && c[0] - (prev[0] + prev[2]) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first[0] - CONTEXT);
    const newStart = first[1] - (first[0] - oldStart);
    const after = Math.min(CONTEXT, n - (last[0] + last[2]));
    const oldEnd = last[0] + last[2] + after;
    const newEnd = last[1] + last[3] + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c[0]; at++) out.push(written('=', a, at));
      for (let i = 0; i < c[2]; i++) out.push(written('-', a, c[0] + i));
      for (let i = 0; i < c[3]; i++) out.push(written('+', b, c[1] + i));
      at = c[0] + c[2];
    }
    for (; at < oldEnd; at++) out.push(written('=', a, at));
  }
  return out.join('');
}
