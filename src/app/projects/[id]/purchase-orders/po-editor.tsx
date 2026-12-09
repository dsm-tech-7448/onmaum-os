"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { PoDraft, PoRevisionSummary, PoSearchResult, ShippingInfo } from "@/lib/purchase-orders/types";
import { ShippingSearchInput } from "./shipping-search-input";
import type { QuoteReferenceSummary, QuoteSearchResult } from "@/lib/quotes/types";
import { PoPreview } from "@/components/po/po-preview";
import type { CompanyFooterInfo } from "@/components/quote/quote-preview";
import { SupplierSearch } from "@/components/po/supplier-search";
import { ItemRowsEditor, blankItem, newUid } from "@/components/quote/item-rows-editor";
import { exportNodeAsA4Png } from "@/lib/documents/export-a4-png";
import { blankPoDraft } from "@/lib/purchase-orders/blank-draft";
import { ONLINE_PAY_TERM, isOnlinePurchase } from "@/lib/purchase-orders/online";
import { OnlinePurchaseForm } from "./online-purchase-form";
import {
  deleteCustomerShippingInfo,
  generateNewPoNumber,
  getOrderedQuoteItemIds,
  getPoRevisions,
  getQuoteReferenceById,
  getQuoteReferenceByNumber,
  listCustomerShippingInfos,
  loadPoRevision,
  recordSupplierPayment,
  savePO,
  searchProjectPOs,
  searchQuotesForPoLink,
  updatePO,
  updateReqDate,
} from "./actions";

function useDebounced<T>(value: T, delayMs: number) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(t);
  }, [value, delayMs]);
  return debounced;
}

export function PoEditor({
  projectId,
  initialDraft,
  initialPoList,
  initialQuoteReference,
  initialShippingInfos,
  productNames,
  optionNames,
  logo,
  company,
}: {
  projectId: string;
  initialDraft: PoDraft;
  initialPoList: PoSearchResult[];
  initialQuoteReference: QuoteReferenceSummary | null;
  initialShippingInfos: ShippingInfo[];
  productNames: string[];
  optionNames: string[];
  logo: string;
  company: CompanyFooterInfo;
}) {
  const router = useRouter();
  const [draft, setDraft] = useState<PoDraft>(initialDraft);
  const [revision, setRevision] = useState(0);
  const [revisions, setRevisions] = useState<PoRevisionSummary[]>([]);
  const [saveHint, setSaveHint] = useState("");
  const [saveError, setSaveError] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [isUpdating, setIsUpdating] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [isSavingPayment, setIsSavingPayment] = useState(false);
  const [paymentHint, setPaymentHint] = useState("");
  const [isSavingReqDate, setIsSavingReqDate] = useState(false);
  const [reqDateHint, setReqDateHint] = useState("");

  const [searchQuery, setSearchQuery] = useState("");
  const [poList, setPoList] = useState<PoSearchResult[]>(initialPoList);
  const debouncedSearch = useDebounced(searchQuery, 250);
  const debouncedPoNumber = useDebounced(draft.poNumber, 300);
  const nameListId = "po-name-suggestions";
  const previewRef = useRef<HTMLDivElement>(null);

  const [selectedQuote, setSelectedQuote] = useState<QuoteReferenceSummary | null>(initialQuoteReference);
  const [showQuotePicker, setShowQuotePicker] = useState(!initialQuoteReference);
  const [quoteSearchQuery, setQuoteSearchQuery] = useState("");
  const [quoteSearchResults, setQuoteSearchResults] = useState<QuoteSearchResult[]>([]);
  const [isLoadingQuote, setIsLoadingQuote] = useState(false);
  const debouncedQuoteSearch = useDebounced(quoteSearchQuery, 250);
  const [showItemPicker, setShowItemPicker] = useState(!initialDraft.quoteItemId);
  const [checkedItemIds, setCheckedItemIds] = useState<Set<string>>(new Set());
  // 품목마다 공급업체가 달라 발주서를 여러 건으로 나눠 작성할 때(2026-10-02), 체크박스
  // 목록에서 "이미 다른 발주서에 들어간 품목"을 표시해주기 위한 집합.
  const [orderedItemIds, setOrderedItemIds] = useState<Set<string>>(new Set());

  // 고객별 배송지 기준정보 — 목록에서 고르면 배송 주소/수령자가 채워지고, 직접 입력도 그대로 가능.
  const [shippingInfos, setShippingInfos] = useState<ShippingInfo[]>(initialShippingInfos);
  const [saveShippingInfo, setSaveShippingInfo] = useState(true);

  const pickedItemRows = draft.items.filter((it) => it.name.trim() !== "");
  const isOnline = isOnlinePurchase(draft.payTerm);

  async function refreshOrderedItemIds(quoteId: string) {
    const ids = await getOrderedQuoteItemIds(projectId, quoteId);
    setOrderedItemIds(new Set(ids));
  }

  useEffect(() => {
    if (!initialQuoteReference) return;
    let cancelled = false;
    getOrderedQuoteItemIds(projectId, initialQuoteReference.id).then((ids) => {
      if (!cancelled) setOrderedItemIds(new Set(ids));
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function toggleCheckedItem(id: string) {
    setCheckedItemIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toPoItemRows(items: NonNullable<typeof selectedQuote>["items"]) {
    return items.map((item) => ({
      uid: newUid(),
      lineType: (item.lineType === "option" ? "option" : "product") as "product" | "option",
      code: "",
      name: item.name,
      spec: item.spec,
      unit: item.unit || "개",
      qty: item.qty,
      price: "",
      quoteItemId: item.id,
    }));
  }

  // 지금 작성 중인 발주서에 품목을 덧붙인다(한 공급업체가 여러 품목을 함께 공급하는 경우).
  function handleAddQuoteItems(items: NonNullable<typeof selectedQuote>["items"]) {
    if (items.length === 0) return;
    setDraft((d) => {
      const existing = d.items.filter((it) => it.name.trim() !== "");
      return {
        ...d,
        quoteItemId: d.quoteItemId ?? items[0].id,
        items: [...existing, ...toPoItemRows(items)],
      };
    });
    setCheckedItemIds(new Set());
    setShowItemPicker(false);
  }

  // 견적서의 품목마다 공급업체가 다를 때(2026-11-02) — 품목을 고르면 그 품목만 담긴 새 발주서를
  // 시작한다. 이미 저장된 발주서를 보고 있었다면 새 발주번호를 받고(그 발주서의 새 리비전이 되지
  // 않게), 공급업체·배송지 등은 비워서 다른 업체 발주로 넘어간다. 아직 저장 전인 초안은 번호를
  // 그대로 쓴다.
  async function handleCreatePoFromItems(items: NonNullable<typeof selectedQuote>["items"]) {
    if (items.length === 0) return;
    const hasUnsavedItems = !draft.id && draft.items.some((it) => it.name.trim() !== "");
    if (hasUnsavedItems && !window.confirm("아직 저장하지 않은 발주서 내용이 사라집니다. 새 발주서로 시작할까요?")) {
      return;
    }
    const poNumber = draft.id ? await generateNewPoNumber() : draft.poNumber;
    setDraft((d) => ({
      poNumber,
      quoteId: d.quoteId,
      quoteItemId: items[0].id,
      supplierId: null,
      supplierName: "",
      supplierPhone: "",
      receiver: "",
      poDate: new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" }),
      reqDate: "",
      payTerm: "현금",
      printNote: "없음",
      shipAddr: "",
      shipReceiver: "",
      note: "",
      requestNote: d.requestNote,
      paidAmount: "",
      paidDate: "",
      items: toPoItemRows(items),
    }));
    setRevision(0);
    setSaveHint("");
    setSaveError("");
    setPaymentHint("");
    setReqDateHint("");
    setCheckedItemIds(new Set());
    setShowItemPicker(false);
  }

  useEffect(() => {
    let cancelled = false;
    searchQuotesForPoLink(projectId, debouncedQuoteSearch).then((r) => {
      if (!cancelled) setQuoteSearchResults(r);
    });
    return () => {
      cancelled = true;
    };
  }, [projectId, debouncedQuoteSearch]);

  async function handleSelectQuote(quoteNumber: string) {
    setIsLoadingQuote(true);
    try {
      const quote = await getQuoteReferenceByNumber(projectId, quoteNumber);
      if (quote) {
        setSelectedQuote(quote);
        setDraft((d) => ({ ...d, quoteId: quote.id, quoteItemId: null }));
        setShowQuotePicker(false);
        setShowItemPicker(true);
        refreshOrderedItemIds(quote.id);
      }
    } finally {
      setIsLoadingQuote(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    getPoRevisions(projectId, debouncedPoNumber).then((r) => {
      if (!cancelled) setRevisions(r);
    });
    return () => {
      cancelled = true;
    };
  }, [projectId, debouncedPoNumber]);

  useEffect(() => {
    let cancelled = false;
    searchProjectPOs(projectId, debouncedSearch).then((r) => {
      if (!cancelled) setPoList(r);
    });
    return () => {
      cancelled = true;
    };
  }, [projectId, debouncedSearch]);

  function set<K extends keyof PoDraft>(key: K, value: PoDraft[K]) {
    setDraft((d) => ({ ...d, [key]: value }));
  }

  async function handleSaveReqDate() {
    if (!draft.id) return;
    setIsSavingReqDate(true);
    setReqDateHint("");
    try {
      await updateReqDate(projectId, draft.id, draft.reqDate);
      setReqDateHint("발송요청일이 수정되었습니다.");
      router.refresh();
    } finally {
      setIsSavingReqDate(false);
    }
  }

  async function handleSavePayment() {
    if (!draft.id) return;
    setIsSavingPayment(true);
    setPaymentHint("");
    try {
      await recordSupplierPayment(projectId, draft.id, draft.paidAmount, draft.paidDate);
      setPaymentHint("입금 기록이 저장되었습니다.");
      router.refresh();
    } finally {
      setIsSavingPayment(false);
    }
  }

  function applyShippingInfo(info: ShippingInfo) {
    setDraft((d) => ({ ...d, shipAddr: info.address, shipReceiver: info.receiver }));
  }

  async function handleDeleteShippingInfo(info: ShippingInfo) {
    if (!window.confirm(`이 배송지를 기준정보에서 삭제할까요?\n${info.address}`)) return;
    await deleteCustomerShippingInfo(projectId, info.id);
    setShippingInfos((list) => list.filter((x) => x.id !== info.id));
  }

  async function handleSave() {
    setIsSaving(true);
    setSaveError("");
    try {
      const result = await savePO(projectId, draft, saveShippingInfo);
      setRevision(result.revision);
      setDraft((d) => ({ ...d, id: result.id, poDate: result.poDate }));
      setSaveHint(
        `저장됨: ${draft.poNumber} Rev.${String(result.revision).padStart(2, "0")} (${draft.supplierName}) — 총 ${draft.items.length}개 품목. 아래에서 바로 공급업체 입금을 기록할 수 있습니다.`
      );
      const [revs, list] = await Promise.all([
        getPoRevisions(projectId, draft.poNumber),
        searchProjectPOs(projectId, searchQuery),
      ]);
      setRevisions(revs);
      setPoList(list);
      // 품목별로 공급업체를 나눠 발주서를 여러 건 작성할 때(2026-10-02), 방금 저장한
      // 발주서에 들어간 품목이 체크박스 목록에 바로 "✅ 발주됨"으로 반영되게 한다.
      if (draft.quoteId) refreshOrderedItemIds(draft.quoteId);
      listCustomerShippingInfos(projectId).then(setShippingInfos);
      router.refresh();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "저장에 실패했습니다.");
    } finally {
      setIsSaving(false);
    }
  }

  // 오타·빠진 내용 정정용 — 새 리비전 없이 지금 불러온 리비전을 그대로 고친다(2026-10-15).
  // 새로 추가된 품목 줄이 DB id를 받도록 저장 후 다시 불러온다(안 그러면 다음 수정에서 중복 생성).
  async function handleUpdate() {
    if (!draft.id) return;
    setIsUpdating(true);
    setSaveError("");
    setSaveHint("");
    try {
      const result = await updatePO(projectId, draft.id, draft);
      const reloaded = await loadPoRevision(projectId, draft.poNumber, result.revision);
      if (reloaded) setDraft(reloaded);
      setRevision(result.revision);
      setSaveHint(
        `수정 저장됨: ${draft.poNumber} Rev.${String(result.revision).padStart(2, "0")} (새 리비전 생성 없음)`
      );
      const [revs, list] = await Promise.all([
        getPoRevisions(projectId, draft.poNumber),
        searchProjectPOs(projectId, searchQuery),
      ]);
      setRevisions(revs);
      setPoList(list);
      if (draft.quoteId) refreshOrderedItemIds(draft.quoteId);
      listCustomerShippingInfos(projectId).then(setShippingInfos);
      router.refresh();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "수정 저장에 실패했습니다.");
    } finally {
      setIsUpdating(false);
    }
  }

  async function handleLoadRevision(poNumber: string, rev: number) {
    const result = await loadPoRevision(projectId, poNumber, rev);
    if (!result) return;
    setDraft(result);
    setRevision(rev);
    setSaveHint("");
    setSaveError("");
    setPaymentHint("");
    setReqDateHint("");

    if (result.quoteId) {
      const quote = await getQuoteReferenceById(result.quoteId);
      setSelectedQuote(quote);
      setShowQuotePicker(!quote);
      setShowItemPicker(!result.quoteItemId);
      refreshOrderedItemIds(result.quoteId);
    } else {
      setSelectedQuote(null);
      setShowQuotePicker(true);
      setShowItemPicker(true);
    }
  }

  // 공급업체 발주 ↔ 인터넷 구매 전환. 저장된 기록을 보고 있었다면 새 번호로 시작해
  // 기존 발주서가 다른 방식으로 덮어써지지 않게 한다.
  async function handleSwitchMode(online: boolean) {
    if (online === isOnline) return;
    const hasUnsaved = !draft.id && (draft.supplierName.trim() !== "" || pickedItemRows.length > 0);
    if (hasUnsaved && !window.confirm("아직 저장하지 않은 내용이 사라집니다. 전환할까요?")) return;
    const poNumber = draft.id ? await generateNewPoNumber() : draft.poNumber;
    setDraft((d) => ({
      ...blankPoDraft(poNumber),
      quoteId: d.quoteId,
      ...(online ? { payTerm: ONLINE_PAY_TERM, printNote: "", requestNote: "" } : { items: [blankItem("product")] }),
    }));
    setRevision(0);
    setSaveHint("");
    setSaveError("");
    setPaymentHint("");
    setReqDateHint("");
    setCheckedItemIds(new Set());
    setShowItemPicker(true);
  }

  async function handleOnlineSaved({ revision: savedRevision }: { revision: number }) {
    setRevision(savedRevision);
    const [revs, list] = await Promise.all([
      getPoRevisions(projectId, draft.poNumber),
      searchProjectPOs(projectId, searchQuery),
    ]);
    setRevisions(revs);
    setPoList(list);
    // 수정 저장을 이어서 해도 품목 줄이 중복 생성되지 않게 저장된 id로 다시 불러온다.
    const reloaded = await loadPoRevision(projectId, draft.poNumber, savedRevision);
    if (reloaded) setDraft(reloaded);
    if (draft.quoteId) refreshOrderedItemIds(draft.quoteId);
    router.refresh();
  }

  async function handleNewPo() {
    const poNumber = await generateNewPoNumber();
    setDraft((d) => ({
      poNumber,
      quoteId: d.quoteId,
      quoteItemId: null,
      supplierId: null,
      supplierName: "",
      supplierPhone: "",
      receiver: "",
      poDate: new Date().toISOString().slice(0, 10),
      reqDate: "",
      payTerm: isOnline ? ONLINE_PAY_TERM : "현금",
      printNote: isOnline ? "" : "없음",
      shipAddr: "",
      shipReceiver: "",
      note: "",
      requestNote: d.requestNote,
      paidAmount: "",
      paidDate: "",
      items: [blankItem("product")],
    }));
    setRevision(0);
    setSaveHint("");
    setSaveError("");
    setPaymentHint("");
    setReqDateHint("");
    setShowItemPicker(true);
  }

  async function handleExportPng() {
    const node = previewRef.current;
    if (!node) return;
    setIsExporting(true);
    try {
      const blob = await exportNodeAsA4Png(node);
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const safe = (s: string) => s.replace(/[\\/:*?"<>|]/g, "").trim();
      const productName = safe(draft.items[0]?.name || "품목");
      // 리비전 번호를 파일명 끝에 붙인다(2026-09-18) — 같은 발주서를 리비전으로 여러 번
      // 다시 저장하면 파일명이 같아서 어느 버전인지 구분이 안 됐다.
      const revLabel = `Rev${String(revision || 1).padStart(2, "0")}`;
      a.href = url;
      a.download = `발주서-${safe(draft.supplierName || "공급업체")}_${productName}_${revLabel}.png`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 8000);
    } finally {
      setIsExporting(false);
    }
  }

  return (
    <div className="flex items-start gap-6">
      <div className="w-[440px] shrink-0 rounded-xl border border-neutral-200 bg-white p-5">
        <h2 className="mb-1 text-sm font-semibold text-neutral-900">발주서 작성</h2>
        <p className="mb-4 text-xs text-neutral-500">
          품목마다 공급업체가 대부분 다르므로, 발주서는 품목 하나 단위로 작성하세요(한
          업체가 2~3개 품목을 함께 공급하면 아래 품목 줄을 추가하면 됩니다). 저장하면 같은
          발주번호에 새 리비전으로 쌓입니다.
        </p>

        <div className="mb-4 flex gap-1 rounded-md bg-neutral-100 p-1">
          {[
            { online: false, label: "공급업체 발주" },
            { online: true, label: "🛒 인터넷 구매" },
          ].map((m) => (
            <button
              key={m.label}
              type="button"
              onClick={() => handleSwitchMode(m.online)}
              className={`flex-1 rounded px-2 py-1.5 text-xs ${
                isOnline === m.online ? "bg-[#8E1F3B] font-bold text-white" : "text-neutral-600"
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        <div className="mb-4 rounded-md border border-dashed border-neutral-300 bg-neutral-50 p-3">
          <label className="mb-1 block text-xs font-medium text-neutral-700">어느 견적서에 대한 발주인가요?</label>
          {selectedQuote && !showQuotePicker ? (
            <div className="rounded-md bg-white px-2.5 py-2 text-xs">
              <div className="flex items-center justify-between">
                <span>
                  <span className="mr-1 font-bold text-[#8E1F3B]">{selectedQuote.quoteNumber}</span>
                  {selectedQuote.customerName || "고객사 미입력"}
                </span>
                <button
                  type="button"
                  onClick={() => setShowQuotePicker(true)}
                  className="text-[11px] text-neutral-500 underline"
                >
                  변경
                </button>
              </div>
              <p className="mt-1 text-[11px] text-neutral-500">
                견적 합계 {selectedQuote.total.toLocaleString()}원 · 품목 {selectedQuote.items.length}개
              </p>
            </div>
          ) : (
            <>
              <input
                className="mb-2 w-full rounded-md border border-neutral-300 px-3 py-2 text-xs"
                placeholder="고객사명 또는 견적번호로 검색"
                value={quoteSearchQuery}
                onChange={(e) => setQuoteSearchQuery(e.target.value)}
              />
              <div className="flex max-h-40 flex-col gap-1 overflow-y-auto">
                {quoteSearchResults.map((q) => (
                  <div
                    key={q.quoteNumber}
                    className="flex items-center justify-between rounded-md bg-white px-2.5 py-1.5 text-[11px]"
                  >
                    <span>
                      <span className="mr-1.5 font-bold text-[#8E1F3B]">{q.quoteNumber}</span>
                      {q.customerName || "고객사 미입력"} · {q.productName || "품명 미입력"} · 품목 {q.itemCount}개
                    </span>
                    <button
                      type="button"
                      onClick={() => handleSelectQuote(q.quoteNumber)}
                      disabled={isLoadingQuote}
                      className="rounded bg-[#8E1F3B] px-2 py-0.5 text-white disabled:opacity-50"
                    >
                      불러오기
                    </button>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

        {isOnline ? (
          <>
            <div className="mb-3 flex items-center justify-between text-xs text-neutral-500">
              <span>관리번호 {draft.poNumber}</span>
              <button type="button" onClick={handleNewPo} className="text-[11px] underline">
                새 구매 입력
              </button>
            </div>
            <OnlinePurchaseForm
              key={draft.poNumber}
              projectId={projectId}
              draft={draft}
              setDraft={setDraft}
              quote={showQuotePicker ? null : selectedQuote}
              orderedItemIds={orderedItemIds}
              onSaved={handleOnlineSaved}
            />
          </>
        ) : (
          <>
        {selectedQuote && !showQuotePicker && selectedQuote.items.length > 0 && (
          <div className="mb-4 rounded-md border border-dashed border-neutral-300 bg-neutral-50 p-3">
            <div className="mb-1 flex items-center justify-between">
              <label className="block text-xs font-medium text-neutral-700">이 발주는 어느 품목에 대한 건가요?</label>
              {pickedItemRows.length > 0 && !showItemPicker && (
                <button
                  type="button"
                  onClick={() => setShowItemPicker(true)}
                  className="text-[11px] text-neutral-500 underline"
                >
                  품목 추가/변경
                </button>
              )}
            </div>
            {pickedItemRows.length > 0 && !showItemPicker ? (
              <div className="flex flex-col gap-1 rounded-md bg-white px-2.5 py-2 text-xs">
                {pickedItemRows.map((it) => (
                  <div key={it.uid}>
                    <span className="mr-1.5 font-bold text-[#8E1F3B]">{it.name}</span>
                    {it.spec} · {it.qty}
                    {it.unit || "개"}
                  </div>
                ))}
              </div>
            ) : (
              <>
                <p className="mb-1 text-[11px] text-neutral-500">
                  발주할 품목을 선택하면 그 품목으로 새 발주서가 시작됩니다. 한 공급업체로 여러 품목을
                  같이 보낼 때는 체크박스로 여러 개를 선택하세요.
                </p>
                <div className="flex max-h-40 flex-col gap-1 overflow-y-auto">
                  {selectedQuote.items.map((it) => {
                    const alreadyOrdered = orderedItemIds.has(it.id);
                    return (
                      <label
                        key={it.id}
                        className={`flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[11px] ${
                          alreadyOrdered ? "bg-neutral-100" : "bg-white"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checkedItemIds.has(it.id)}
                          onChange={() => toggleCheckedItem(it.id)}
                        />
                        <span
                          className={`rounded px-1 text-[10px] text-white ${
                            it.lineType === "product" ? "bg-[#8E1F3B]" : "bg-neutral-400"
                          }`}
                        >
                          {it.lineType === "product" ? "품목" : "옵션"}
                        </span>
                        <span className={alreadyOrdered ? "text-neutral-400" : ""}>
                          {it.name} · {it.qty}
                          {it.unit || "개"} · {Number(it.price || 0).toLocaleString()}원
                        </span>
                        {alreadyOrdered && (
                          <span className="ml-auto shrink-0 rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] text-emerald-700">
                            ✅ 발주됨
                          </span>
                        )}
                      </label>
                    );
                  })}
                </div>
                <p className="mt-1 text-[10px] text-neutral-400">
                  &ldquo;✅ 발주됨&rdquo; 품목은 이미 다른 발주서에 들어가 있습니다 — 상품은 A사, 인쇄는
                  B사처럼 공급업체가 다르면 체크박스를 나눠서 선택해 발주서를 여러 건으로 작성하세요.
                  견적에 세트로 묶인 한 줄(예: &ldquo;A+B&rdquo;)을 업체별로 나눠 발주하려면, 같은 줄을
                  다시 선택해 새 발주서를 시작한 뒤 품명을 &ldquo;A&rdquo;/&ldquo;B&rdquo;로 고쳐 쓰고 단가를 입력하세요.
                  Summary에는 발주서마다 한 줄씩 나옵니다.
                </p>
                <button
                  type="button"
                  onClick={() =>
                    handleCreatePoFromItems(selectedQuote.items.filter((it) => checkedItemIds.has(it.id)))
                  }
                  disabled={checkedItemIds.size === 0}
                  className="mt-2 w-full rounded-md bg-[#8E1F3B] px-2 py-1.5 text-[11px] font-medium text-white disabled:opacity-50"
                >
                  선택한 품목으로 새 발주서 작성 ({checkedItemIds.size}개)
                </button>
                {pickedItemRows.length > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      handleAddQuoteItems(selectedQuote.items.filter((it) => checkedItemIds.has(it.id)))
                    }
                    disabled={checkedItemIds.size === 0}
                    className="mt-1 w-full rounded-md border border-neutral-300 bg-white px-2 py-1.5 text-[11px] text-neutral-700 disabled:opacity-50"
                  >
                    지금 작성 중인 발주서({draft.poNumber})에 품목 추가
                  </button>
                )}
              </>
            )}
          </div>
        )}

        <label className="mb-1 block text-xs font-medium text-neutral-700">공급자 (협력업체)</label>
        <SupplierSearch
          supplierId={draft.supplierId}
          supplierName={draft.supplierName}
          onChange={(v) =>
            setDraft((d) => ({
              ...d,
              supplierId: v.supplierId,
              supplierName: v.supplierName,
              ...(v.supplierPhone !== undefined ? { supplierPhone: v.supplierPhone } : {}),
            }))
          }
        />

        <div className="mb-3 mt-3 flex gap-2">
          <div className="flex-1">
            <label className="mb-1 block text-xs font-medium text-neutral-700">협력업체 전화</label>
            <input
              className="w-full rounded-md border border-neutral-300 px-3 py-2 text-sm"
              value={draft.supplierPhone}
              onChange={(e) => set("supplierPhone", e.target.value)}
            />
          </div>
          <div className="flex-1">
            <label className="mb-1 block text-xs font-medium text-neutral-700">수신자</label>
            <input
              className="w-full rounded-md border border-neutral-300 px-3 py-2 text-sm"
              value={draft.receiver}
              onChange={(e) => set("receiver", e.target.value)}
            />
          </div>
        </div>

        <div className="mb-1 flex items-center justify-between">
          <label className="block text-xs font-medium text-neutral-700">발주번호</label>
          <button type="button" onClick={handleNewPo} className="text-[11px] text-neutral-500 underline">
            새 발주번호로 시작
          </button>
        </div>
        <input
          className="mb-3 w-full rounded-md border border-neutral-300 px-3 py-2 text-sm"
          value={draft.poNumber}
          onChange={(e) => set("poNumber", e.target.value)}
        />

        <div className="mb-3 flex gap-2">
          <div className="flex-1">
            <label className="mb-1 block text-xs font-medium text-neutral-700">발주일자</label>
            <input
              type="date"
              className="w-full rounded-md border border-neutral-300 px-3 py-2 text-sm"
              value={draft.poDate}
              onChange={(e) => set("poDate", e.target.value)}
            />
            <p className="mt-1 text-[10px] text-neutral-400">
              새 리비전으로 저장하면 저장한 날짜로 자동 변경됩니다(날짜를 직접 정하려면 &quot;수정 저장&quot;).
            </p>
          </div>
          <div className="flex-1">
            <label className="mb-1 block text-xs font-medium text-neutral-700">발송요청일</label>
            <input
              type="date"
              className="w-full rounded-md border border-neutral-300 px-3 py-2 text-sm"
              value={draft.reqDate}
              onChange={(e) => set("reqDate", e.target.value)}
            />
          </div>
        </div>
        {draft.id && (
          <div className="mb-3 -mt-1">
            <button
              type="button"
              onClick={handleSaveReqDate}
              disabled={isSavingReqDate}
              className="text-[11px] text-[#8E1F3B] underline disabled:opacity-50"
            >
              {isSavingReqDate ? "저장 중..." : "발송요청일만 수정 저장 (리비전 생성 없음)"}
            </button>
            {reqDateHint && <p className="mt-1 text-[11px] text-neutral-500">{reqDateHint}</p>}
          </div>
        )}

        <label className="mb-1 block text-xs font-medium text-neutral-700">지불조건</label>
        <input
          className="mb-3 w-full rounded-md border border-neutral-300 px-3 py-2 text-sm"
          value={draft.payTerm}
          onChange={(e) => set("payTerm", e.target.value)}
        />

        <label className="mb-1 block text-xs font-medium text-neutral-700">인쇄 확인</label>
        <input
          className="mb-3 w-full rounded-md border border-neutral-300 px-3 py-2 text-sm"
          placeholder="예: 없음 / 첨부 확인 / 최종본"
          value={draft.printNote}
          onChange={(e) => set("printNote", e.target.value)}
        />

        <label className="mb-1 block text-xs font-medium text-neutral-700">
          배송 주소{" "}
          <span className="font-normal text-neutral-400">— 저장된 배송지에서 고르거나, 수령자 이름·기관명을 입력해 찾기</span>
        </label>
        {shippingInfos.length > 0 ? (
          <ul className="mb-2 max-h-40 overflow-y-auto rounded-md border border-neutral-200 bg-neutral-50">
            {shippingInfos.map((info) => {
              const selected = draft.shipAddr === info.address && draft.shipReceiver === info.receiver;
              return (
                <li
                  key={info.id}
                  className={`flex items-start gap-1 border-b border-neutral-200 last:border-b-0 ${selected ? "bg-[#e6f2ea]" : ""}`}
                >
                  <button
                    type="button"
                    onClick={() => applyShippingInfo(info)}
                    className="min-w-0 flex-1 px-2 py-1.5 text-left text-xs hover:bg-[#e6f2ea]"
                  >
                    <span className="block break-words text-neutral-800">{info.address}</span>
                    <span className="block text-[11px] text-neutral-500">
                      {info.receiver || "(수령자 없음)"} · {info.useCount}회 사용
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteShippingInfo(info)}
                    title="기준정보에서 삭제"
                    className="px-2 py-1.5 text-xs text-neutral-400 hover:text-red-600"
                  >
                    ×
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="mb-2 text-[11px] text-neutral-400">
            이 고객으로 저장된 배송지가 아직 없습니다. 아래에 입력하고 저장하면 다음부터 선택할 수 있습니다.
          </p>
        )}
        <ShippingSearchInput
          value={draft.shipAddr}
          placeholder="배송 주소 (기관명·주소를 입력하면 기존 정보 검색)"
          onChange={(v) => set("shipAddr", v)}
          onSelect={(info) => setDraft((d) => ({ ...d, shipAddr: info.address, shipReceiver: info.receiver }))}
        />

        <label className="mb-1 block text-xs font-medium text-neutral-700">수령자</label>
        <ShippingSearchInput
          value={draft.shipReceiver}
          placeholder="수령자 / 전화번호 (이름·기관명을 입력하면 기존 정보 검색)"
          onChange={(v) => set("shipReceiver", v)}
          onSelect={(info) => setDraft((d) => ({ ...d, shipAddr: info.address, shipReceiver: info.receiver }))}
        />
        <label className="mb-3 flex items-center gap-1.5 text-[11px] text-neutral-600">
          <input
            type="checkbox"
            checked={saveShippingInfo}
            onChange={(e) => setSaveShippingInfo(e.target.checked)}
          />
          저장할 때 이 배송 주소/수령자를 고객 기준정보에 등록
        </label>

        <button
          type="button"
          onClick={handleSave}
          disabled={isSaving || !draft.supplierName.trim() || !draft.poNumber.trim() || !draft.quoteId}
          className="mb-1 w-full rounded-md bg-[#2f7a4a] px-3 py-2 text-sm font-bold text-white disabled:opacity-50"
        >
          {isSaving ? "저장 중..." : "💾 이 발주 저장 (새 리비전으로 기록)"}
        </button>
        {draft.id && revision > 0 && (
          <button
            type="button"
            onClick={handleUpdate}
            disabled={isUpdating || isSaving || !draft.supplierName.trim() || !draft.quoteId}
            className="mb-1 w-full rounded-md border border-[#2f7a4a] bg-white px-3 py-2 text-sm font-bold text-[#2f7a4a] disabled:opacity-50"
            title="오타·빠진 내용 정정용 — 리비전 번호는 그대로 두고 이 리비전을 덮어씁니다"
          >
            {isUpdating ? "수정 저장 중..." : `✏️ 수정 저장 (Rev.${String(revision).padStart(2, "0")} 유지, 새 리비전 없음)`}
          </button>
        )}
        {!draft.quoteId && (
          <p className="mt-1 text-[11px] text-red-600">먼저 위에서 견적서를 불러와야 저장할 수 있습니다.</p>
        )}
        {saveHint && <p className="text-[11px] text-neutral-500">{saveHint}</p>}
        {saveError && <p className="rounded-md bg-red-50 px-2 py-1.5 text-[11px] text-red-600">{saveError}</p>}

        {revisions.length > 0 && (
          <div className="mt-2.5 flex flex-col gap-1">
            <label className="text-xs font-medium text-neutral-700">리비전 이력 (같은 발주번호)</label>
            {revisions.map((r) => (
              <div
                key={r.revision}
                className={`flex items-center justify-between rounded-md px-2.5 py-1.5 text-[11px] ${
                  r.revision === revision ? "bg-[#f6dee4]" : "bg-neutral-100"
                }`}
              >
                <span>
                  <span className="mr-1.5 font-bold text-[#8E1F3B]">
                    Rev.{String(r.revision).padStart(2, "0")}
                  </span>
                  {new Date(r.createdAt).toLocaleString("ko-KR", {
                    month: "2-digit",
                    day: "2-digit",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}{" "}
                  · 품목 {r.itemCount}개
                  {r.quoteNumber && <span className="text-neutral-400"> · {r.quoteNumber}</span>}
                </span>
                <button
                  type="button"
                  onClick={() => handleLoadRevision(draft.poNumber, r.revision)}
                  className="rounded bg-[#8E1F3B] px-2 py-0.5 text-white"
                >
                  불러오기
                </button>
              </div>
            ))}
          </div>
        )}

        {draft.id && (
          <div className="mt-5 rounded-md border border-dashed border-neutral-300 bg-neutral-50 p-3">
            <label className="mb-1 block text-xs font-medium text-neutral-700">
              공급업체 입금 (참고용)
            </label>
            <div className="mb-2 flex gap-2">
              <input
                type="number"
                className="w-full rounded-md border border-neutral-300 px-3 py-2 text-sm"
                placeholder="입금액"
                value={draft.paidAmount}
                onChange={(e) => set("paidAmount", e.target.value)}
              />
              <input
                type="date"
                className="w-full rounded-md border border-neutral-300 px-3 py-2 text-sm"
                value={draft.paidDate}
                onChange={(e) => set("paidDate", e.target.value)}
              />
            </div>
            <button
              type="button"
              onClick={handleSavePayment}
              disabled={isSavingPayment}
              className="w-full rounded-md bg-neutral-700 px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
            >
              {isSavingPayment ? "저장 중..." : "입금 기록 저장"}
            </button>
            {paymentHint && <p className="mt-1 text-[11px] text-neutral-500">{paymentHint}</p>}
          </div>
        )}

          </>
        )}

        <h3 className="mb-2 mt-5 border-b border-neutral-100 pb-1 text-[13px] font-semibold text-[#8E1F3B]">
          저장된 발주서 · 인터넷 구매 찾기 (이 프로젝트)
        </h3>
        <input
          className="mb-2 w-full rounded-md border border-neutral-300 px-3 py-2 text-sm"
          placeholder="공급업체명 또는 발주번호로 검색"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
        />
        <div className="flex max-h-40 flex-col gap-1 overflow-y-auto">
          {poList.length === 0 && <p className="text-[11px] text-neutral-400">저장된 발주서가 없습니다.</p>}
          {poList.map((p) => (
            <div
              key={p.poNumber}
              className="flex items-center justify-between rounded-md bg-neutral-100 px-2.5 py-1.5 text-[11px]"
            >
              <span>
                <span className="mr-1.5 font-bold text-[#8E1F3B]">{p.poNumber}</span>
                {p.supplierName} · Rev.{String(p.latestRevision).padStart(2, "0")} · 품목 {p.itemCount}개
              </span>
              <button
                type="button"
                onClick={() => handleLoadRevision(p.poNumber, p.latestRevision)}
                className="rounded bg-[#8E1F3B] px-2 py-0.5 text-white"
              >
                불러오기
              </button>
            </div>
          ))}
        </div>

        {!isOnline && (
          <>
        <h3 className="mb-2 mt-5 border-b border-neutral-100 pb-1 text-[13px] font-semibold text-[#8E1F3B]">
          품목
        </h3>
        <ItemRowsEditor
          items={draft.items}
          onChange={(items) => set("items", items)}
          productNames={productNames}
          optionNames={optionNames}
          listId={nameListId}
          allowLump
        />

        <h3 className="mb-2 mt-4 border-b border-neutral-100 pb-1 text-[13px] font-semibold text-[#8E1F3B]">
          특기사항 (이 발주 건에만 해당하는 메모)
        </h3>
        <textarea
          rows={3}
          className="mb-3 w-full rounded-md border border-neutral-300 px-3 py-2 text-xs"
          placeholder="예: 원단 컬러 재확인 필요"
          value={draft.note}
          onChange={(e) => set("note", e.target.value)}
        />

        <h3 className="mb-2 mt-4 border-b border-neutral-100 pb-1 text-[13px] font-semibold text-[#8E1F3B]">
          요청사항
        </h3>
        <textarea
          rows={3}
          className="w-full rounded-md border border-neutral-300 px-3 py-2 text-xs"
          value={draft.requestNote}
          onChange={(e) => set("requestNote", e.target.value)}
        />

        <button
          type="button"
          onClick={handleExportPng}
          disabled={isExporting}
          className="mt-4 w-full rounded-md bg-[#8E1F3B] px-3 py-3 text-sm font-bold text-white disabled:opacity-50"
        >
          {isExporting ? "이미지 생성 중..." : "이미지로 저장 (PNG, A4)"}
        </button>
          </>
        )}
      </div>

      <div className="flex flex-1 justify-center">
        {isOnline ? (
          <div className="h-fit w-full max-w-md rounded-xl border border-neutral-200 bg-white p-6 text-sm">
            <h2 className="mb-3 font-bold text-[#8E1F3B]">🛒 인터넷 구매 내역</h2>
            <p className="mb-1">사이트: {draft.supplierName || "-"}</p>
            <p className="mb-1">
              결제 금액: {draft.paidAmount ? `${Math.round(Number(draft.paidAmount)).toLocaleString("ko-KR")}원` : "-"}
            </p>
            <p className="mb-3">견적: {selectedQuote?.quoteNumber ?? "-"}</p>
            <ul className="list-disc pl-5 text-neutral-700">
              {pickedItemRows.map((it) => (
                <li key={it.uid}>
                  {it.name} · {Number(it.qty || 0).toLocaleString()}
                  {it.unit || "개"}
                </li>
              ))}
            </ul>
            <p className="mt-4 text-xs text-neutral-500">
              업체에 보내는 발주서가 아니라 내부 기록입니다. 결제 금액은 Summary의 출금과 매입에 반영됩니다.
            </p>
          </div>
        ) : (
          <div ref={previewRef}>
            <PoPreview draft={draft} revision={revision || 1} logo={logo} company={company} />
          </div>
        )}
      </div>
    </div>
  );
}
