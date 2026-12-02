// 비교 견적(2026-12-02) — 같은 상품의 수량별 비교뿐 아니라 서로 다른 상품끼리 비교할 수도 있다.
// 비교안(구간)마다 대표 품목(첫 품목 줄, 없으면 첫 줄)의 이름이 다르면 "상품별 비교"로 본다.
// 별도 저장 값 없이 입력 내용에서 판단한다.
type TierLike = { items: { lineType: string; name: string }[] };

function tierHeadName(tier: TierLike): string {
  const named = tier.items.filter((it) => it.name.trim() !== "");
  return (named.find((it) => it.lineType === "product") ?? named[0])?.name.trim() ?? "";
}

export function isProductComparison(tiers: TierLike[]): boolean {
  return new Set(tiers.map(tierHeadName).filter((n) => n !== "")).size > 1;
}

// 목록·파일명에 쓸 짧은 이름 — "A / B 외 1".
export function summarizeProductNames(names: string[]): string {
  const distinct = [...new Set(names.map((n) => n.trim()).filter((n) => n !== ""))];
  if (distinct.length <= 2) return distinct.join(" / ");
  return `${distinct.slice(0, 2).join(" / ")} 외 ${distinct.length - 2}`;
}

export function compareTierProductNames(tiers: TierLike[]): string {
  return summarizeProductNames(tiers.map(tierHeadName));
}
