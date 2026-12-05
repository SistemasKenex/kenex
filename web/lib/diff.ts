export type DiffLine = { t: 'same' | 'add' | 'del'; s: string };

/** Line diff (LCS). Fine for KB sections (hundreds of lines); bails out to a plain replace for huge inputs. */
export function diffLines(a: string, b: string): DiffLine[] {
  const A = (a ?? '').replace(/\r\n/g, '\n').split('\n');
  const B = (b ?? '').replace(/\r\n/g, '\n').split('\n');
  if (A.length * B.length > 4_000_000) return [...A.map((s) => ({ t: 'del' as const, s })), ...B.map((s) => ({ t: 'add' as const, s }))];
  const n = A.length,
    m = B.length;
  const L: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out: DiffLine[] = [];
  let i = 0,
    j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) {
      out.push({ t: 'same', s: A[i] });
      i++;
      j++;
    } else if (L[i + 1][j] >= L[i][j + 1]) out.push({ t: 'del', s: A[i++] });
    else out.push({ t: 'add', s: B[j++] });
  }
  while (i < n) out.push({ t: 'del', s: A[i++] });
  while (j < m) out.push({ t: 'add', s: B[j++] });
  return out;
}
