// Summary 줄 묶기(2026-12-03) — 거래명세서나 발주서를 함께 쓰는 줄은 입금/출금을 첫 줄에서만
// 입력하고 나머지는 "↑ 위에 합산"으로 보여준다. 그 줄들이 다른 건 사이에 흩어지면 어느 줄에
// 합산된 건지 알 수 없으므로, 정렬한 뒤에 첫 줄 바로 아래로 모은다.
type Shareable = { statementId: string | null; poId: string | null };

export function groupSharedRows<T extends Shareable>(sorted: T[]): T[] {
  const indexesByDoc = new Map<string, number[]>();
  const docKeys = (r: T) => [r.statementId && `s:${r.statementId}`, r.poId && `p:${r.poId}`].filter(Boolean) as string[];
  sorted.forEach((r, i) => {
    for (const key of docKeys(r)) indexesByDoc.set(key, [...(indexesByDoc.get(key) ?? []), i]);
  });

  const placed = new Set<number>();
  const result: T[] = [];
  sorted.forEach((_, start) => {
    if (placed.has(start)) return;
    // 명세서 → 발주서 → 명세서 식으로 이어지는 줄까지 한 덩어리로 모으고, 덩어리 안 순서는 원래대로 둔다.
    const group = new Set([start]);
    for (const i of group) {
      for (const key of docKeys(sorted[i])) {
        for (const j of indexesByDoc.get(key) ?? []) if (!placed.has(j)) group.add(j);
      }
    }
    for (const i of [...group].sort((a, b) => a - b)) {
      placed.add(i);
      result.push(sorted[i]);
    }
  });
  return result;
}
