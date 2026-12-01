"use client";

import { useState, type Dispatch, type SetStateAction } from "react";
import { newUid } from "@/components/quote/item-rows-editor";
import { splitSupply } from "@/lib/purchase-orders/online";
import type { PoDraft } from "@/lib/purchase-orders/types";
import type { QuoteReferenceSummary } from "@/lib/quotes/types";
import { savePO, updatePO } from "./actions";

const SITE_SUGGESTIONS = ["쿠팡", "네이버쇼핑", "11번가", "G마켓", "옥션", "알리익스프레스", "테무", "다이소몰"];

const inputCls = "w-full rounded-md border border-neutral-300 px-3 py-2 text-sm";

function localToday(): string {
  return new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" });
}

export function OnlinePurchaseForm({
  projectId,
  draft,
  setDraft,
  quote,
  orderedItemIds,
  onSaved,
}: {
  projectId: string;
  draft: PoDraft;
  setDraft: Dispatch<SetStateAction<PoDraft>>;
  quote: QuoteReferenceSummary | null;
  orderedItemIds: Set<string>;
  onSaved: (result: { revision: number }) => Promise<void>;
}) {
  const [isSaving, setIsSaving] = useState(false);
  const [hint, setHint] = useState("");
  const [error, setError] = useState("");

  const lines = draft.items.filter((it) => it.name.trim() !== "");
  const paid = Math.round(Number(draft.paidAmount || 0));
  const paidDate = draft.paidDate || localToday();
  const canSave = !!draft.quoteId && !!draft.supplierName.trim() && paid > 0 && lines.length > 0;

  function toggleItem(item: QuoteReferenceSummary["items"][number], checked: boolean) {
    setHint("");
    setDraft((d) => {
      const rest = d.items.filter((it) => it.name.trim() !== "" && it.quoteItemId !== item.id);
      const items = checked
        ? [
            ...rest,
            {
              uid: newUid(),
              lineType: (item.lineType === "option" ? "option" : "product") as "product" | "option",
              code: "",
              name: item.name,
              spec: item.spec,
              unit: item.unit || "개",
              qty: item.qty,
              price: "",
              quoteItemId: item.id,
            },
          ]
        : rest;
      return { ...d, items, quoteItemId: items[0]?.quoteItemId ?? null };
    });
  }

  async function handleSave() {
    setIsSaving(true);
    setHint("");
    setError("");
    try {
      // 품목별 비중: 견적 금액(수량×단가) → 이미 저장된 배분액 순으로 쓴다.
      const weights = lines.map((line) => {
        const q = quote?.items.find((it) => it.id === line.quoteItemId);
        const quoted = q ? Number(q.qty || 0) * Number(q.price || 0) : 0;
        return quoted || Number(line.supplyOverride || 0);
      });
      const shares = splitSupply(paid, weights);
      const toSave: PoDraft = {
        ...draft,
        supplierId: null,
        poDate: paidDate,
        paidDate,
        paidAmount: String(paid),
        items: lines.map((line, i) => ({ ...line, price: "", supplyOverride: String(shares[i]) })),
      };
      let revision: number;
      if (draft.id) {
        revision = (await updatePO(projectId, draft.id, toSave)).revision;
      } else {
        const result = await savePO(projectId, toSave, false);
        revision = result.revision;
        setDraft((d) => ({ ...d, id: result.id }));
      }
      await onSaved({ revision });
      setHint("저장했습니다. Summary에 공급업체(사이트명)와 출금액으로 반영됩니다.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "저장에 실패했습니다.");
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <div>
      <label className="mb-1 block text-xs font-medium text-neutral-700">인터넷에서 구매한 품목</label>
      {quote ? (
        <div className="mb-3 flex max-h-48 flex-col gap-1 overflow-y-auto rounded-md border border-neutral-200 bg-neutral-50 p-2">
          {quote.items.map((item) => {
            const checked = lines.some((it) => it.quoteItemId === item.id);
            return (
              <label key={item.id} className="flex cursor-pointer items-center gap-1.5 rounded bg-white px-2 py-1.5 text-[11px]">
                <input type="checkbox" checked={checked} onChange={(e) => toggleItem(item, e.target.checked)} />
                <span>
                  {item.name} · {Number(item.qty || 0).toLocaleString()}
                  {item.unit || "개"}
                </span>
                {!checked && orderedItemIds.has(item.id) && (
                  <span className="ml-auto shrink-0 rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] text-emerald-700">
                    ✅ 발주됨
                  </span>
                )}
              </label>
            );
          })}
        </div>
      ) : (
        <p className="mb-3 text-[11px] text-red-600">먼저 위에서 견적서를 불러와 주세요.</p>
      )}

      <label className="mb-1 block text-xs font-medium text-neutral-700">사이트명</label>
      <input
        className={`${inputCls} mb-3`}
        list="online-site-suggestions"
        placeholder="예: 쿠팡"
        value={draft.supplierName}
        onChange={(e) => setDraft((d) => ({ ...d, supplierName: e.target.value }))}
      />
      <datalist id="online-site-suggestions">
        {SITE_SUGGESTIONS.map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>

      <div className="mb-3 flex gap-2">
        <div className="flex-1">
          <label className="mb-1 block text-xs font-medium text-neutral-700">결제 금액 (배송비·부가세 포함)</label>
          <input
            type="text"
            inputMode="numeric"
            className={`${inputCls} text-right`}
            placeholder="실제 결제한 총액"
            value={paid ? paid.toLocaleString("ko-KR") : ""}
            onChange={(e) => setDraft((d) => ({ ...d, paidAmount: e.target.value.replace(/\D/g, "") }))}
          />
        </div>
        <div className="flex-1">
          <label className="mb-1 block text-xs font-medium text-neutral-700">결제일</label>
          <input
            type="date"
            className={inputCls}
            value={paidDate}
            onChange={(e) => setDraft((d) => ({ ...d, paidDate: e.target.value }))}
          />
        </div>
      </div>

      <label className="mb-1 block text-xs font-medium text-neutral-700">메모 (주문번호 등, 선택)</label>
      <textarea
        rows={2}
        className="mb-3 w-full rounded-md border border-neutral-300 px-3 py-2 text-xs"
        value={draft.note}
        onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value }))}
      />

      <button
        type="button"
        onClick={handleSave}
        disabled={isSaving || !canSave}
        className="w-full rounded-md bg-[#2f7a4a] px-3 py-2 text-sm font-bold text-white disabled:opacity-50"
      >
        {isSaving ? "저장 중..." : draft.id ? "✏️ 인터넷 구매 수정 저장" : "💾 인터넷 구매 저장"}
      </button>
      {!canSave && (
        <p className="mt-1 text-[11px] text-neutral-500">품목 선택, 사이트명, 결제 금액을 입력하면 저장할 수 있습니다.</p>
      )}
      {hint && <p className="mt-1 text-[11px] text-emerald-700">{hint}</p>}
      {error && <p className="mt-1 rounded-md bg-red-50 px-2 py-1.5 text-[11px] text-red-600">{error}</p>}
    </div>
  );
}
