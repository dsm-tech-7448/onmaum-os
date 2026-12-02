"use client";

import type { QuoteItemDraft, QuoteTierDraft } from "@/lib/quotes/types";
import { blankItem, newUid } from "./item-rows-editor";
import { QuoteItemRowsEditor } from "./quote-item-rows-editor";

export function newTier(preset?: Partial<QuoteItemDraft>[]): QuoteTierDraft {
  const items = (preset ?? [blankItem("product")]).map((p) => ({ ...blankItem(p.lineType ?? "product"), ...p }));
  return { uid: newUid(), items };
}

// 비교안(구간) 편집기 — 같은 상품의 수량별 비교뿐 아니라 서로 다른 상품끼리의 비교도 된다(2026-12-02).
// 비교안마다 일반 견적서와 같은 줄 편집기(코드·품명·규격·단위·수량·단가·이미지·통합비용)를 쓴다.
export function TierEditor({
  tiers,
  onChange,
  productNames,
  optionNames,
  listId,
}: {
  tiers: QuoteTierDraft[];
  onChange: (tiers: QuoteTierDraft[]) => void;
  productNames: string[];
  optionNames: string[];
  listId: string;
}) {
  function updateTierItems(tuid: string, items: QuoteItemDraft[]) {
    onChange(tiers.map((t) => (t.uid === tuid ? { ...t, items } : t)));
  }
  function removeTier(tuid: string) {
    onChange(tiers.filter((t) => t.uid !== tuid));
  }
  function moveTier(tuid: string, dir: -1 | 1) {
    const idx = tiers.findIndex((t) => t.uid === tuid);
    const swapIdx = idx + dir;
    if (swapIdx < 0 || swapIdx >= tiers.length) return;
    const next = [...tiers];
    [next[idx], next[swapIdx]] = [next[swapIdx], next[idx]];
    onChange(next);
  }
  function addTier() {
    onChange([...tiers, newTier()]);
  }

  return (
    <div>
      {tiers.map((tier, ti) => (
        <div key={tier.uid} className="mb-2.5 rounded-md border border-[#e2c5cf] bg-[#fdf7f9] p-2.5">
          <div className="mb-1.5 flex items-center justify-between text-xs font-bold text-[#8E1F3B]">
            <span>비교안 {ti + 1}</span>
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => moveTier(tier.uid, -1)} className="text-[11px]">
                ▲
              </button>
              <button type="button" onClick={() => moveTier(tier.uid, 1)} className="text-[11px]">
                ▼
              </button>
              <button type="button" onClick={() => removeTier(tier.uid)} className="text-[11px] text-red-600">
                비교안 삭제 ×
              </button>
            </div>
          </div>
          <QuoteItemRowsEditor
            items={tier.items}
            onChange={(items) => updateTierItems(tier.uid, items)}
            productNames={productNames}
            optionNames={optionNames}
            listId={`${listId}-${tier.uid}`}
          />
        </div>
      ))}

      <button type="button" onClick={addTier} className="rounded-md bg-[#8E1F3B] px-3 py-1.5 text-xs text-white">
        + 비교안 추가
      </button>
    </div>
  );
}
