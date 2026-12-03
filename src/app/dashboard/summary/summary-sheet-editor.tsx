"use client";

import { useState, useSyncExternalStore, type CSSProperties } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { SummaryRow } from "@/lib/dashboard/summary-sheet";
import { recordSupplierPayment } from "@/app/projects/[id]/purchase-orders/actions";
import { recordCustomerPayment, markCashReceiptIssued } from "@/app/projects/[id]/transaction-statements/actions";
import { addProjectRequest } from "@/app/projects/[id]/requests-actions";
import { updateSummaryOverride, updateCustomerReqDate } from "./actions";
import { downloadSummaryXlsx } from "./export-xlsx";
import { groupSharedRows } from "@/lib/dashboard/group-shared-rows";

function won(v: number | null): string {
  if (v == null) return "-";
  return `${Math.round(v).toLocaleString("ko-KR")}원`;
}

// 매출이익금은 공급가 기준(SummaryRow.profit, 부가세 미포함)으로 계산되어 저장돼 있다 —
// 대시보드 실적 카드와 같은 원칙으로(2026-09-10), 화면에 "보여줄 때"만 부가세 10%를
// 더한다. summary-sheet.ts의 원본 데이터(정정값 시스템, 대시보드 집계)는 그대로 공급가
// 기준을 유지해야 해서 여기서만 표시용으로 변환한다.
function wonWithVat(v: number | null): string {
  if (v == null) return "-";
  return won(Math.round(v * 1.1));
}

// 금액 입력칸(출금/고객 입금 현금·카드) 표시 규칙(2026-10-23) — DB의 "770000.00"을 소수점 없이 1,000 단위
// 콤마로 보여준다. 입력값(draft)은 콤마 없는 정수 문자열로 들고 있다가 저장 때 그대로 넘긴다
// (type=number는 콤마를 못 보여줘서 text + 숫자만 허용으로 바꿈).
function amountDraft(v: string | null | undefined): string {
  if (!v) return "";
  const n = Number(String(v).replace(/,/g, ""));
  return Number.isFinite(n) ? String(Math.round(n)) : "";
}

function AmountInput({
  value,
  onChange,
  className,
  placeholder,
  title,
}: {
  value: string;
  onChange: (raw: string) => void;
  className: string;
  placeholder?: string;
  title?: string;
}) {
  const n = Number(value);
  const shown = value === "" || value === "-" || !Number.isFinite(n) ? value : n.toLocaleString("ko-KR");
  return (
    <input
      type="text"
      inputMode="numeric"
      className={`${className} text-right`}
      value={shown}
      placeholder={placeholder}
      title={title}
      onChange={(e) => onChange(e.target.value.replace(/[^\d-]/g, "").replace(/(?!^)-/g, ""))}
    />
  );
}

// 미수/미지급/영수증 미발행 표시(2026-11-26).
// unpaid: 한 푼도 안 들어옴/안 나감(빨강), partial: 금액이 모자람(주황), none: 표시 없음(완료 또는 대상 아님).
type PayState = "unpaid" | "partial" | "none";
const PAY_TOLERANCE = 1000; // 1,000원 미만 차이(원 단위 절사 등)는 완납으로 본다.
function payState(paid: number, due: number | null): PayState {
  if (due != null && due <= 0) return "none";
  if (paid <= 0) return "unpaid";
  return due != null && due - paid >= PAY_TOLERANCE ? "partial" : "none";
}
function num(v: string): number {
  return Number(String(v || "").replace(/,/g, "")) || 0;
}
// 발주한 건(견적 품목 + 발주서) 또는 거래명세서가 있는 건만 고객 입금/영수증을 따진다. 구성품 발주 줄·과거 이력은 제외.
function isBillable(r: SummaryRow): boolean {
  return !r.isHistorical && (!!r.statementId || (!!r.quoteItemId && !!r.poId));
}
function customerPayState(r: SummaryRow): PayState {
  return isBillable(r) ? payState(num(r.paidCash) + num(r.paidCard), r.receivableAmount) : "none";
}
// 공급처는 "출금 안 함"만 표시한다 — 실제 지급액이 발주금액과 다른 경우(할인·절사 등)가 흔해 부분 지급 판정은 하지 않는다.
function supplierPayState(r: SummaryRow): PayState {
  if (r.isHistorical || !r.poId || r.poAmount === 0) return "none";
  return num(r.outAmount) > 0 ? "none" : "unpaid";
}
function receiptMissing(r: SummaryRow): boolean {
  return isBillable(r) && !r.taxInvoiceIssuedAt && !r.cashReceiptIssuedAt && num(r.paidCard) === 0;
}
const RECEIVABLE_BOX = "border-red-400 bg-red-50 placeholder:font-semibold placeholder:text-red-600";
const PARTIAL_BOX = "border-orange-400 bg-orange-100";
const PAYABLE_BOX = "border-violet-400 bg-violet-50 placeholder:font-semibold placeholder:text-violet-700";
const NO_RECEIPT_BOX = "border-sky-500 bg-sky-100";
function amountText(v: number | null): string {
  return v == null ? "" : Math.round(v).toLocaleString("ko-KR");
}

function pct(v: number | null): string {
  if (v == null) return "-";
  return `${(v * 100).toFixed(1)}%`;
}

// 브라우저(한국) 기준 오늘 날짜 — today()는 UTC라 한국 시간 새벽(0~9시)엔 어제로 나온다.
function localToday(): string {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

type EditableRow = SummaryRow & {
  _outAmountDraft: string;
  _paidCashDraft: string;
  _paidCardDraft: string;
  _cashReceiptDraft: string;
  _requestDraft: string;
  _orderDateDraft: string;
  _contactNameDraft: string;
  _customerNameDraft: string;
  _contactPhoneDraft: string;
  _productCodeDraft: string;
  _productNameDraft: string;
  _qtyDraft: string;
  _reqDateDraft: string;
  _poReqDateDraft: string;
  _supplierNameDraft: string;
  _supplierPhoneDraft: string;
  _shipDateDraft: string;
};

// 정정된 필드는 원본 문서(견적서/발주서/배송기록)가 아니라 summary_overrides에만 반영된다
// (2026-09-03 — 원본은 고객·공급업체에 실제로 보낸 문서라 그대로 남아야 한다는 피드백).
// overriddenFields는 그 사실을 화면에 표시(노란 배경)하기 위한 UI 전용 마커.
function markOverridden(r: EditableRow, fields: string[]): EditableRow {
  const set = new Set(r.overriddenFields);
  for (const f of fields) set.add(f);
  return { ...r, overriddenFields: Array.from(set) };
}

function toEditable(r: SummaryRow): EditableRow {
  return {
    ...r,
    _outAmountDraft: amountDraft(r.outAmount),
    _paidCashDraft: amountDraft(r.paidCash),
    _paidCardDraft: amountDraft(r.paidCard),
    _cashReceiptDraft: r.cashReceiptIssuedAt,
    _requestDraft: "",
    _orderDateDraft: r.orderDate,
    _contactNameDraft: r.contactName,
    _customerNameDraft: r.customerName,
    _contactPhoneDraft: r.contactPhone,
    _productCodeDraft: r.productCode,
    _productNameDraft: r.productName,
    _qtyDraft: r.qty,
    _reqDateDraft: r.reqDate,
    _poReqDateDraft: r.poReqDate,
    _supplierNameDraft: r.supplierName,
    _supplierPhoneDraft: r.supplierPhone,
    _shipDateDraft: r.shipDate,
  };
}

export function SummarySheetEditor({
  initialRows,
}: {
  initialRows: SummaryRow[];
}) {
  const router = useRouter();
  const [rows, setRows] = useState<EditableRow[]>(initialRows.map(toEditable));
  const [hideUnconverted, setHideUnconverted] = useState(false);
  // 과거 이력(엑셀 이관, 3천여 건)은 기본적으로 숨겨둔다 — 그대로 다 보여주면 오늘 처리해야
  // 할 최근 건들이 이력 속에 파묻힌다. 필요할 때만 체크해서 본다.
  const [showHistorical, setShowHistorical] = useState(false);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  // 찾기(2026-10-23) — 표의 값이 전부 입력칸(input) 안에 있어 브라우저 Ctrl+F로는 안 찾아진다. 입력한 단어(공백으로
  // 여러 개 = 모두 포함)가 들어 있는 행만 보여준다.
  const [findQuery, setFindQuery] = useState("");
  const [isExporting, setIsExporting] = useState(false);
  const historicalCount = rows.filter((r) => r.isHistorical).length;

  // 오늘 날짜는 브라우저에서만 안다(서버는 UTC) — 서버 렌더에서는 빈 값으로 두고 화면에 붙은 뒤 채워
  // 하이드레이션 불일치 없이 "오늘 발송요청일" 알림을 칠한다.
  const todayStr = useSyncExternalStore(
    () => () => {},
    localToday,
    () => ""
  );
  // 발송요청일이 오늘이고 아직 출고날짜(발송일)가 없는 실입력 건.
  function isReqToday(r: EditableRow): boolean {
    return !!todayStr && !r.isHistorical && r.poReqDate === todayStr && !r.shipDate;
  }

  function updateDraft(rowKey: string, field: keyof EditableRow, value: string) {
    setRows((rs) => rs.map((r) => (r.rowKey === rowKey ? { ...r, [field]: value } : r)));
  }

  async function saveOutAmount(row: EditableRow) {
    if (!row.poId) return;
    setSavingKey(`out-${row.rowKey}`);
    try {
      await recordSupplierPayment(row.projectId, row.poId, row._outAmountDraft, row._outAmountDraft ? localToday() : "");
      // 출금은 발주서 단위 — 같은 발주서를 쓰는 행을 모두 갱신해야 색 표시가 어긋나지 않는다.
      setRows((rs) =>
        rs.map((r) =>
          r.poId === row.poId ? { ...r, outAmount: row._outAmountDraft, _outAmountDraft: row._outAmountDraft } : r
        )
      );
      router.refresh();
    } finally {
      setSavingKey(null);
    }
  }

  async function savePayment(row: EditableRow) {
    if (!row.statementId) return;
    setSavingKey(`pay-${row.rowKey}`);
    try {
      const paidOn = row._paidCashDraft || row._paidCardDraft ? localToday() : "";
      await recordCustomerPayment(row.projectId, row.statementId, row._paidCashDraft, row._paidCardDraft, paidOn);
      setRows((rs) =>
        rs.map((r) =>
          r.statementId === row.statementId
            ? {
                ...r,
                paidCash: row._paidCashDraft,
                paidCard: row._paidCardDraft,
                _paidCashDraft: row._paidCashDraft,
                _paidCardDraft: row._paidCardDraft,
              }
            : r
        )
      );
      router.refresh();
    } finally {
      setSavingKey(null);
    }
  }

  async function saveCashReceipt(row: EditableRow) {
    if (!row.statementId) return;
    setSavingKey(`receipt-${row.rowKey}`);
    try {
      await markCashReceiptIssued(row.projectId, row.statementId, row._cashReceiptDraft);
      setRows((rs) =>
        rs.map((r) =>
          r.statementId === row.statementId
            ? { ...r, cashReceiptIssuedAt: row._cashReceiptDraft, _cashReceiptDraft: row._cashReceiptDraft }
            : r
        )
      );
      router.refresh();
    } finally {
      setSavingKey(null);
    }
  }

  async function addRequest(row: EditableRow) {
    if (!row._requestDraft.trim()) return;
    setSavingKey(`req-${row.rowKey}`);
    try {
      await addProjectRequest(row.projectId, "customer", row._requestDraft, row.quoteId);
      updateDraft(row.rowKey, "_requestDraft", "");
      router.refresh();
    } finally {
      setSavingKey(null);
    }
  }

  // 아래부터는 "기본은 견적서/발주서에서 끌어오지만 공급업체 사정 등으로 바뀌면 이 표에서
  // 바로 고칠 수 있어야 한다"는 요청(2026-09-03)에 따라 추가한 저장 함수들 — 전부 새
  // 리비전을 만들지 않고 견적/발주 원본 행을 그대로 UPDATE한다(발송요청일 수정과 같은 패턴).
  async function saveQuoteHeader(row: EditableRow) {
    if (!row.quoteId) return;
    setSavingKey(`qhead-${row.rowKey}`);
    try {
      await updateSummaryOverride(row.rowKey, {
        orderDate: row._orderDateDraft,
        contactName: row._contactNameDraft,
        customerName: row._customerNameDraft,
        contactPhone: row._contactPhoneDraft,
      });
      setRows((rs) =>
        rs.map((r) =>
          r.rowKey === row.rowKey
            ? markOverridden(
                {
                  ...r,
                  orderDate: row._orderDateDraft,
                  contactName: row._contactNameDraft,
                  customerName: row._customerNameDraft,
                  contactPhone: row._contactPhoneDraft,
                },
                ["orderDate", "contactName", "customerName", "contactPhone"]
              )
            : r
        )
      );
      router.refresh();
    } finally {
      setSavingKey(null);
    }
  }

  async function saveQuoteItem(row: EditableRow) {
    if (!row.quoteItemId) return;
    setSavingKey(`qitem-${row.rowKey}`);
    try {
      await updateSummaryOverride(row.rowKey, {
        productCode: row._productCodeDraft,
        productName: row._productNameDraft,
        qty: row._qtyDraft,
      });
      setRows((rs) =>
        rs.map((r) =>
          r.rowKey === row.rowKey
            ? markOverridden(
                { ...r, productCode: row._productCodeDraft, productName: row._productNameDraft, qty: row._qtyDraft },
                ["productCode", "productName", "qty"]
              )
            : r
        )
      );
      router.refresh();
    } finally {
      setSavingKey(null);
    }
  }

  async function saveReqDate(row: EditableRow) {
    if (!row.quoteId) return;
    setSavingKey(`reqdate-${row.rowKey}`);
    try {
      await updateCustomerReqDate(row.quoteId, row._reqDateDraft);
      setRows((rs) =>
        rs.map((r) => (r.rowKey === row.rowKey ? markOverridden({ ...r, reqDate: row._reqDateDraft }, ["reqDate"]) : r))
      );
      router.refresh();
    } finally {
      setSavingKey(null);
    }
  }

  // 발송요청일(발주서, 공급업체용) — 납기(고객 희망 납품일)와는 별개로, "공급업체
  // 사정으로 발송요청일이 바뀌면 Summary에서 바로 고칠 수 있어야 한다"(2026-09-03)는
  // 기존 요건을 그대로 따른다.
  async function savePoReqDate(row: EditableRow) {
    if (!row.poId) return;
    setSavingKey(`poreqdate-${row.rowKey}`);
    try {
      await updateSummaryOverride(row.rowKey, { reqDate: row._poReqDateDraft });
      setRows((rs) =>
        rs.map((r) =>
          r.rowKey === row.rowKey ? markOverridden({ ...r, poReqDate: row._poReqDateDraft }, ["poReqDate"]) : r
        )
      );
      router.refresh();
    } finally {
      setSavingKey(null);
    }
  }

  async function saveSupplierInfo(row: EditableRow) {
    if (!row.poId) return;
    setSavingKey(`supplier-${row.rowKey}`);
    try {
      await updateSummaryOverride(row.rowKey, {
        supplierName: row._supplierNameDraft,
        supplierPhone: row._supplierPhoneDraft,
      });
      setRows((rs) =>
        rs.map((r) =>
          r.rowKey === row.rowKey
            ? markOverridden(
                { ...r, supplierName: row._supplierNameDraft, supplierPhone: row._supplierPhoneDraft },
                ["supplierName", "supplierPhone"]
              )
            : r
        )
      );
      router.refresh();
    } finally {
      setSavingKey(null);
    }
  }

  async function saveShipDate(row: EditableRow) {
    if (!row.poId) return;
    setSavingKey(`ship-${row.rowKey}`);
    try {
      await updateSummaryOverride(row.rowKey, { shipDate: row._shipDateDraft });
      setRows((rs) =>
        rs.map((r) => (r.rowKey === row.rowKey ? markOverridden({ ...r, shipDate: row._shipDateDraft }, ["shipDate"]) : r))
      );
      router.refresh();
    } finally {
      setSavingKey(null);
    }
  }

  // 최신 날짜가 맨 위(2026-10-21) — 날짜 같은 건 서버가 준 순서를 유지한다(Array.sort는 안정 정렬).
  // 날짜가 아예 없는 행(발주서/명세서 날짜도 없음)은 맨 아래로 간다. 표의 날짜 칸을 고쳐 저장해도
  // 줄 위치는 새로고침하기 전까지 그대로 둔다(편집 중 줄이 튀어 다니지 않게).
  const findTerms = findQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
  function matchesFind(r: EditableRow): boolean {
    if (findTerms.length === 0) return true;
    const hay = [
      r.projectNumber,
      r.orderDate,
      r._orderDateDraft,
      r.contactName,
      r._contactNameDraft,
      r.customerName,
      r._customerNameDraft,
      r.contactPhone,
      r._contactPhoneDraft,
      r.productCode,
      r._productCodeDraft,
      r.productName,
      r._productNameDraft,
      r.customerRequests,
      r.supplierName,
      r._supplierNameDraft,
      r.supplierPhone,
      r._supplierPhoneDraft,
      r.reqDate,
      r.poReqDate,
      r.shipDate,
    ]
      .join(" ")
      .toLowerCase();
    return findTerms.every((t) => hay.includes(t));
  }

  const baseRows = rows
    .filter((r) => !hideUnconverted || r.statementId)
    .filter((r) => showHistorical || !r.isHistorical);
  const visibleRows = groupSharedRows(
    baseRows.filter(matchesFind).sort((a, b) => (b.sortDate || "").localeCompare(a.sortDate || ""))
  );

  // 거래명세서 한 장에 여러 줄이 묶이면 입금은 명세서 단위 금액 하나다 — 화면에 보이는 첫 줄에서만
  // 입력·표시하고 나머지 줄은 "합산"으로 둔다(2026-11-30, 두 줄에 같은 금액이 보여 각각 받아야 하는 것처럼 보였음).
  const paymentLeadKey = new Map<string, string>();
  for (const r of visibleRows) {
    if (r.statementId && !paymentLeadKey.has(r.statementId)) paymentLeadKey.set(r.statementId, r.rowKey);
  }
  const statementRowCount = new Map<string, number>();
  for (const r of rows) {
    if (r.statementId) statementRowCount.set(r.statementId, (statementRowCount.get(r.statementId) ?? 0) + 1);
  }
  const isPaymentFollower = (r: EditableRow) => !!r.statementId && paymentLeadKey.get(r.statementId) !== r.rowKey;
  // 공급처 출금도 발주서 단위 금액 하나라 같은 방식으로 첫 줄에서만 입력한다.
  const outLeadKey = new Map<string, string>();
  for (const r of visibleRows) {
    if (r.poId && !outLeadKey.has(r.poId)) outLeadKey.set(r.poId, r.rowKey);
  }
  const poRowCount = new Map<string, number>();
  for (const r of rows) {
    if (r.poId) poRowCount.set(r.poId, (poRowCount.get(r.poId) ?? 0) + 1);
  }
  const isOutFollower = (r: EditableRow) => !!r.poId && outLeadKey.get(r.poId) !== r.rowKey;

  // 화면에 지금 보이는 행(찾기/숨기기/과거 이력 설정 반영)을 그대로 엑셀로 내려받는다.
  async function handleExportXlsx() {
    setIsExporting(true);
    try {
      // 엑셀에서 열 합계를 내도 두 번 더해지지 않게, 합산 줄의 입금·출금액은 비운다.
      await downloadSummaryXlsx(
        visibleRows.map((r) => ({
          ...r,
          ...(isPaymentFollower(r) ? { paidCash: "", paidCard: "" } : {}),
          ...(isOutFollower(r) ? { outAmount: "" } : {}),
        })),
        localToday()
      );
    } finally {
      setIsExporting(false);
    }
  }

  // 엑셀 틀고정처럼 헤더 2줄(위쪽 top-0 / 아래쪽 top-8, 32px = 위쪽 줄 높이)과 앞쪽
  // 컬럼들(날짜~상품명, "수량" 전까지)을 스크롤해도 고정해서 보이게 한다(2026-09-03에
  // 날짜 한 칸만 고정했다가, 2026-09-18 "한눈에 들어오지 않는다"는 피드백으로 상품명
  // 칸까지 엑셀 틀고정처럼 확장). 표 컨테이너 자체를 max-h로 감싸서 그 안에서
  // 스크롤하게 하고(overflow-auto), 헤더/고정 컬럼은 그 스크롤 컨테이너 기준으로
  // sticky 처리한다. 고정 컬럼마다 폭을 픽셀로 못 박아야 누적 left 오프셋이 어긋나지
  // 않는다 — 내용은 입력창 폭(w-16 등)보다 넉넉해서 겹치지 않고, 넘치면 말줄임(truncate).
  const FROZEN_COLS = [
    { key: "orderDate", width: 128 },
    { key: "contactName", width: 88 },
    { key: "customerName", width: 140 },
    { key: "contactPhone", width: 150 },
    { key: "productCode", width: 90 },
    { key: "productName", width: 150 },
  ] as const;
  function frozenLeft(index: number): number {
    return FROZEN_COLS.slice(0, index).reduce((sum, c) => sum + c.width, 0);
  }
  // width만으로는 table-layout:auto에서 입력창 등 내용이 넓으면 실제 렌더 폭이 어긋나
  // sticky left 계산과 안 맞아 스크롤 시 옆 컬럼 글자가 비집고 보인다 — min/max로 고정폭을
  // 강제한다.
  function frozenStyle(index: number): CSSProperties {
    const width = FROZEN_COLS[index].width;
    return { left: frozenLeft(index), width, minWidth: width, maxWidth: width };
  }
  const th = "h-8 border-b border-neutral-200 bg-neutral-50 px-2 py-1.5 text-neutral-500 sticky top-0 z-20";
  const thGroup = "h-7 border-b border-neutral-100 bg-neutral-50 px-2 py-1 text-neutral-400 sticky top-8 z-20";
  const thFrozen = "h-8 border-b border-neutral-200 bg-neutral-50 px-2 py-1.5 text-neutral-500 sticky top-0 z-30 truncate";
  function frozenColCls(r: EditableRow): string {
    return `sticky z-10 px-2 py-1.5 truncate ${r.isHistorical ? "bg-neutral-50" : "bg-white"}`;
  }
  const inputCls = "rounded border border-neutral-300 px-1.5 py-1";
  // 색을 입힐 땐 inputCls(회색 테두리)를 섞지 않는다 — Tailwind는 클래스 순서로 우선순위가 정해지지 않는다.
  function payBoxCls(state: PayState, unpaidColor: string): string {
    if (state === "none") return inputCls;
    return `rounded border px-1.5 py-1 ${state === "partial" ? PARTIAL_BOX : unpaidColor}`;
  }
  function payTitle(label: string, state: PayState, due: number | null): string | undefined {
    if (due == null) return undefined;
    const suffix = state === "unpaid" ? " · 아직 기록 없음" : state === "partial" ? " · 일부만 입금됨" : "";
    return `${label} ${amountText(due)}원(부가세 포함)${suffix}`;
  }
  const saveBtnCls = "shrink-0 rounded bg-neutral-700 px-1.5 py-1 text-white disabled:opacity-50";
  // 정정된(원본과 다른) 값은 노란 배경으로 표시 — 어떤 칸이 견적서/발주서 원본과 달라졌는지
  // 한눈에 구분하기 위함.
  function fieldCls(r: EditableRow, field: string, width: string): string {
    const overridden = r.overriddenFields.includes(field);
    return `${inputCls} ${width} ${overridden ? "border-amber-400 bg-amber-50" : ""}`;
  }
  function fieldTitle(r: EditableRow, field: string): string | undefined {
    return r.overriddenFields.includes(field) ? "Summary에서 직접 고친 값 — 원본 문서와 다릅니다." : undefined;
  }

  return (
    // 표 영역이 화면 높이에 딱 맞게 들어가도록 main을 (화면 - 상단 바 34px) 높이로 고정하고 표 칸이 남은 높이를
    // 채우게 한다(2026-11-04) — 표가 화면보다 길어도 아래쪽 가로 스크롤바가 맨 끝까지 내려가지 않아도 항상
    // 보인다. 화면이 너무 낮으면 표 최소 높이(min-h)를 지키고 페이지가 스크롤된다.
    <main className="flex h-[calc(100dvh-2.125rem)] flex-col bg-neutral-50 px-6 py-4">
      <div className="mx-auto flex min-h-0 w-full max-w-[1600px] flex-1 flex-col">
        <div className="mb-3 shrink-0">
          <Link href="/dashboard" className="text-sm text-neutral-500 hover:underline">
            ← 대시보드
          </Link>
          <h1 className="mt-1 text-xl font-semibold text-neutral-900">Summary</h1>
          <p className="mt-1 text-sm text-neutral-500">
            견적 품목 하나가 한 행입니다 — 발주·거래명세서가 아직 없어도 견적만으로 행이 생깁니다. 기본은
            견적서/발주서 내용을 그대로 보여주지만, 공급업체 사정 등으로 바뀌면 이 표의 각 칸을 직접 고쳐
            저장할 수 있습니다. 이렇게 고친 값은 <span className="rounded bg-amber-50 px-1 text-amber-700">노란 배경</span>으로
            표시되고, 실제 견적서·발주서 원본(고객·공급업체에 보낸 문서)은 바뀌지 않습니다 — Summary 화면에
            보이는 값만 정정됩니다. 발송요청일이 <span className="rounded bg-red-100 px-1 text-red-700">오늘</span>인데
            아직 출고날짜가 없는 건은 발송요청일 칸이 붉게 표시됩니다.
          </p>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-neutral-500">
            <span className={`rounded border px-1.5 py-0.5 ${RECEIVABLE_BOX} text-red-700`}>고객 미수</span>
            <span className={`rounded border px-1.5 py-0.5 ${PAYABLE_BOX} text-violet-800`}>공급처 미지급</span>
            <span className={`rounded border px-1.5 py-0.5 ${PARTIAL_BOX} text-orange-800`}>고객 일부 입금</span>
            <span className={`rounded border px-1.5 py-0.5 ${NO_RECEIPT_BOX} text-sky-800`}>영수증 미발행</span>
            <span>— 빈 칸의 흐린 숫자는 받을·줄 금액(부가세 포함) 안내이며, 직접 입력하고 저장해야 입금으로 기록됩니다.</span>
          </p>
        </div>

        <div className="mb-3 flex shrink-0 items-center justify-between">
          <div className="flex items-center gap-3">
            <h2 className="text-sm font-semibold text-neutral-900">상품별 상세</h2>
            <div className="relative">
              <input
                type="search"
                placeholder="🔍 찾기 — 기관명·상품명·담당자·연락처·공급업체·상품코드"
                className="w-80 rounded-md border border-neutral-300 px-3 py-1.5 text-xs outline-none focus:border-neutral-900"
                value={findQuery}
                onChange={(e) => setFindQuery(e.target.value)}
              />
            </div>
            {findTerms.length > 0 && (
              <span className="text-xs text-neutral-500">
                {visibleRows.length}건 / {baseRows.length}건
                <button type="button" onClick={() => setFindQuery("")} className="ml-2 underline">
                  지우기
                </button>
              </span>
            )}
          </div>
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={handleExportXlsx}
              disabled={isExporting || visibleRows.length === 0}
              title="지금 화면에 보이는 행을 엑셀 파일로 내려받습니다(찾기·숨기기·과거 이력 설정 반영)"
              className="rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-100 disabled:opacity-50"
            >
              {isExporting ? "만드는 중..." : `📥 엑셀로 받기 (${visibleRows.length}건)`}
            </button>
            <label className="flex items-center gap-1.5 text-xs text-neutral-600">
              <input type="checkbox" checked={hideUnconverted} onChange={(e) => setHideUnconverted(e.target.checked)} />
              매출로 이어지지 않은 건(거래명세서 없음) 숨기기
            </label>
            <label className="flex items-center gap-1.5 text-xs text-neutral-600">
              <input type="checkbox" checked={showHistorical} onChange={(e) => setShowHistorical(e.target.checked)} />
              과거 이력(엑셀 이관, {historicalCount}건) 표시 — 읽기 전용, 최근 실입력분과 일부 겹칠 수 있음
            </label>
          </div>
        </div>

        <div className="min-h-[320px] flex-1 overflow-auto rounded-xl border border-neutral-200 bg-white">
          <table className="w-full whitespace-nowrap text-xs">
            <thead>
              <tr className="text-left">
                <th rowSpan={2} className={thFrozen} style={frozenStyle(0)}>날짜</th>
                <th rowSpan={2} className={thFrozen} style={frozenStyle(1)}>담당자</th>
                <th rowSpan={2} className={thFrozen} style={frozenStyle(2)}>기관명</th>
                <th rowSpan={2} className={thFrozen} style={frozenStyle(3)}>연락처</th>
                <th rowSpan={2} className={thFrozen} style={frozenStyle(4)}>상품코드</th>
                <th rowSpan={2} className={thFrozen} style={frozenStyle(5)}>상품명</th>
                <th rowSpan={2} className={`${th} text-right`}>수량</th>
                <th rowSpan={2} className={th}>프로젝트</th>
                <th rowSpan={2} className={th}>납기</th>
                <th rowSpan={2} className={th}>발송요청일</th>
                <th rowSpan={2} className={th}>고객 요청사항</th>
                <th colSpan={2} className={`${th} text-center`}>고객 입금</th>
                <th colSpan={3} className={`${th} text-center`}>영수증</th>
                <th rowSpan={2} className={th}>공급업체</th>
                <th rowSpan={2} className={th}>공급업체 연락처</th>
                <th rowSpan={2} className={th}>출고날짜(발송일)</th>
                <th rowSpan={2} className={th}>출금</th>
                <th rowSpan={2} className={`${th} text-right`}>매출이익금</th>
                <th rowSpan={2} className={`${th} text-right`}>매출이익률</th>
              </tr>
              <tr className="text-left">
                <th className={thGroup}>현금</th>
                <th className={thGroup}>카드</th>
                <th className={thGroup}>세금계산서</th>
                <th className={thGroup}>현금영수증</th>
                <th className={thGroup}>카드영수증</th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.length === 0 ? (
                <tr>
                  <td colSpan={22} className="px-3 py-6 text-center text-neutral-400">
                    {findTerms.length > 0 ? "찾는 내용과 일치하는 행이 없습니다." : "표시할 행이 없습니다."}
                  </td>
                </tr>
              ) : (
                visibleRows.map((r) => (
                  <tr
                    key={r.rowKey}
                    className={`border-b border-neutral-100 last:border-0 hover:bg-neutral-50 ${r.isHistorical ? "bg-neutral-50/70" : ""}`}
                  >
                    {/* 날짜~상품명 — 견적 헤더/품목. quoteId(quoteItemId)가 있을 때만 편집 가능,
                        연락처/수량 칸에 저장 버튼. 엑셀 틀고정처럼 스크롤해도 항상 보인다. */}
                    <td className={frozenColCls(r)} style={frozenStyle(0)}>
                      {r.quoteId ? (
                        <input
                          type="date"
                          className={fieldCls(r, "orderDate", "w-28")}
                          title={fieldTitle(r, "orderDate")}
                          value={r._orderDateDraft}
                          onChange={(e) => updateDraft(r.rowKey, "_orderDateDraft", e.target.value)}
                        />
                      ) : (
                        <span>
                          {r.orderDate || "-"}
                          {r.isHistorical && (
                            <span className="ml-1 rounded bg-neutral-200 px-1 py-0.5 text-[10px] text-neutral-500">
                              이력
                            </span>
                          )}
                        </span>
                      )}
                    </td>
                    <td className={frozenColCls(r)} style={frozenStyle(1)}>
                      {r.quoteId ? (
                        <input
                          type="text"
                          className={fieldCls(r, "contactName", "w-16")}
                          title={fieldTitle(r, "contactName")}
                          value={r._contactNameDraft}
                          onChange={(e) => updateDraft(r.rowKey, "_contactNameDraft", e.target.value)}
                        />
                      ) : (
                        r.contactName || "-"
                      )}
                    </td>
                    <td className={frozenColCls(r)} style={frozenStyle(2)}>
                      {r.quoteId ? (
                        <input
                          type="text"
                          className={fieldCls(r, "customerName", "w-24")}
                          title={fieldTitle(r, "customerName")}
                          value={r._customerNameDraft}
                          onChange={(e) => updateDraft(r.rowKey, "_customerNameDraft", e.target.value)}
                        />
                      ) : r.projectId ? (
                        <Link href={`/projects/${r.projectId}`} className="hover:underline">
                          {r.customerName}
                        </Link>
                      ) : (
                        r.customerName
                      )}
                    </td>
                    <td className={frozenColCls(r)} style={frozenStyle(3)}>
                      {r.quoteId ? (
                        <div className="flex items-center gap-1">
                          <input
                            type="text"
                            className={fieldCls(r, "contactPhone", "w-24")}
                            title={fieldTitle(r, "contactPhone")}
                            value={r._contactPhoneDraft}
                            onChange={(e) => updateDraft(r.rowKey, "_contactPhoneDraft", e.target.value)}
                          />
                          <button
                            type="button"
                            onClick={() => saveQuoteHeader(r)}
                            disabled={savingKey === `qhead-${r.rowKey}`}
                            className={saveBtnCls}
                          >
                            저장
                          </button>
                        </div>
                      ) : (
                        r.contactPhone || "-"
                      )}
                    </td>

                    {/* 상품코드/상품명/수량 — 견적 품목. quoteItemId가 있을 때만 편집 가능, 수량 칸에 저장 버튼. */}
                    <td className={frozenColCls(r)} style={frozenStyle(4)}>
                      {r.quoteItemId ? (
                        <input
                          type="text"
                          className={fieldCls(r, "productCode", "w-16")}
                          title={fieldTitle(r, "productCode")}
                          value={r._productCodeDraft}
                          onChange={(e) => updateDraft(r.rowKey, "_productCodeDraft", e.target.value)}
                        />
                      ) : (
                        r.productCode || "-"
                      )}
                    </td>
                    <td className={frozenColCls(r)} style={frozenStyle(5)}>
                      {r.quoteItemId ? (
                        <input
                          type="text"
                          className={fieldCls(r, "productName", "w-28")}
                          title={fieldTitle(r, "productName")}
                          value={r._productNameDraft}
                          onChange={(e) => updateDraft(r.rowKey, "_productNameDraft", e.target.value)}
                        />
                      ) : (
                        r.productName
                      )}
                    </td>
                    <td className="px-2 py-1.5 text-right">
                      {r.quoteItemId ? (
                        <div className="flex items-center gap-1">
                          <input
                            type="number"
                            className={fieldCls(r, "qty", "w-14")}
                            title={fieldTitle(r, "qty")}
                            value={r._qtyDraft}
                            onChange={(e) => updateDraft(r.rowKey, "_qtyDraft", e.target.value)}
                          />
                          <button
                            type="button"
                            onClick={() => saveQuoteItem(r)}
                            disabled={savingKey === `qitem-${r.rowKey}`}
                            className={saveBtnCls}
                          >
                            저장
                          </button>
                        </div>
                      ) : (
                        r.qty || "-"
                      )}
                    </td>
                    {/* 프로젝트 — 행을 확인하려고 프로젝트 화면으로 바로 들어가는 링크(2026-11-24).
                        고객사명 칸은 편집 가능한 행에서 입력칸이라 링크를 달 수 없어 별도 열로 둔다. */}
                    <td className="whitespace-nowrap px-2 py-1.5">
                      {r.projectId ? (
                        <Link
                          href={`/projects/${r.projectId}`}
                          className="font-mono text-xs text-blue-700 hover:underline"
                          title="이 프로젝트 열기"
                        >
                          {r.projectNumber || "열기"} ↗
                        </Link>
                      ) : (
                        "-"
                      )}
                    </td>
                    {/* 납기 — 발주서 발송요청일(공급업체용)과 무관한, 고객이 특별히 요청한 납품
                        희망일. quoteId가 있을 때만 수기 입력 가능하고(2026-09-15), 값은 같은
                        견적의 모든 품목 행에 함께 적용된다. */}
                    <td className="px-2 py-1.5">
                      {r.quoteId ? (
                        <div className="flex items-center gap-1">
                          <input
                            type="date"
                            className={`${inputCls} w-28`}
                            value={r._reqDateDraft}
                            onChange={(e) => updateDraft(r.rowKey, "_reqDateDraft", e.target.value)}
                          />
                          <button
                            type="button"
                            onClick={() => saveReqDate(r)}
                            disabled={savingKey === `reqdate-${r.rowKey}`}
                            className={saveBtnCls}
                          >
                            저장
                          </button>
                        </div>
                      ) : (
                        r.reqDate || "-"
                      )}
                    </td>

                    {/* 발송요청일 — 발주서(공급업체용). 납기(고객 희망 납품일)와는 별개.
                        poId가 있을 때만 편집 가능(공급업체 사정으로 바뀌는 실무 사례).
                        납기 바로 뒤에 둔다(2026-10-21). 발송요청일이 오늘인데 아직 출고날짜가 없으면
                        붉은 배경으로 알린다. */}
                    <td className={`px-2 py-1.5 ${isReqToday(r) ? "bg-red-100" : ""}`}>
                      {r.poId ? (
                        <div className="flex items-center gap-1">
                          <input
                            type="date"
                            className={`${fieldCls(r, "poReqDate", "w-28")} ${
                              isReqToday(r) ? "border-red-400 bg-red-50 font-semibold text-red-700" : ""
                            }`}
                            title={isReqToday(r) ? "오늘이 발송요청일입니다 — 아직 출고날짜가 없습니다." : fieldTitle(r, "poReqDate")}
                            value={r._poReqDateDraft}
                            onChange={(e) => updateDraft(r.rowKey, "_poReqDateDraft", e.target.value)}
                          />
                          <button
                            type="button"
                            onClick={() => savePoReqDate(r)}
                            disabled={savingKey === `poreqdate-${r.rowKey}`}
                            className={saveBtnCls}
                          >
                            저장
                          </button>
                          {isReqToday(r) && (
                            <span className="rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-bold text-white">오늘</span>
                          )}
                        </div>
                      ) : (
                        r.poReqDate || "-"
                      )}
                    </td>

                    <td className="px-2 py-1.5">
                      <div className="flex max-w-[220px] items-center gap-1">
                        {r.customerRequests && (
                          <span className="truncate text-neutral-700" title={r.customerRequests}>
                            {r.customerRequests}
                          </span>
                        )}
                        {r.projectId && (
                          <>
                            <input
                              type="text"
                              placeholder="추가..."
                              className="w-20 shrink-0 rounded border border-neutral-300 px-1.5 py-1"
                              value={r._requestDraft}
                              onChange={(e) => updateDraft(r.rowKey, "_requestDraft", e.target.value)}
                            />
                            <button
                              type="button"
                              onClick={() => addRequest(r)}
                              disabled={savingKey === `req-${r.rowKey}` || !r._requestDraft.trim()}
                              className={saveBtnCls}
                            >
                              추가
                            </button>
                          </>
                        )}
                      </div>
                    </td>

                    <td className="px-2 py-1.5">
                      {isPaymentFollower(r) ? (
                        <div
                          className={`${payBoxCls(customerPayState(r), RECEIVABLE_BOX)} w-28 text-center text-neutral-500`}
                          title="같은 거래명세서 — 위쪽 첫 줄에 합계 금액을 한 번만 입력합니다."
                        >
                          ↑ 위에 합산
                        </div>
                      ) : r.statementId ? (
                        <>
                          <AmountInput
                            className={`${payBoxCls(customerPayState(r), RECEIVABLE_BOX)} w-28`}
                            value={r._paidCashDraft}
                            onChange={(v) => updateDraft(r.rowKey, "_paidCashDraft", v)}
                            placeholder={
                              customerPayState(r) === "unpaid" ? `미수 ${amountText(r.receivableAmount)}` : undefined
                            }
                            title={payTitle("받을 금액", customerPayState(r), r.receivableAmount)}
                          />
                          {(statementRowCount.get(r.statementId) ?? 0) > 1 && (
                            <div className="mt-0.5 text-[10px] text-neutral-500">
                              {statementRowCount.get(r.statementId)}줄 합계
                            </div>
                          )}
                        </>
                      ) : customerPayState(r) !== "none" ? (
                        <div
                          className={`rounded border px-1.5 py-1 text-right font-semibold text-red-600 ${RECEIVABLE_BOX} w-24`}
                          title="미수 — 거래명세서를 만들면 이 칸에서 입금을 입력할 수 있습니다."
                        >
                          {amountText(r.receivableAmount) || "미수"}
                        </div>
                      ) : (
                        "-"
                      )}
                    </td>
                    <td className="px-2 py-1.5">
                      {isPaymentFollower(r) ? (
                        <span className="text-neutral-400">↑</span>
                      ) : r.statementId ? (
                        <div className="flex items-center gap-1">
                          <AmountInput
                            className={`${payBoxCls(customerPayState(r), RECEIVABLE_BOX)} w-24`}
                            value={r._paidCardDraft}
                            onChange={(v) => updateDraft(r.rowKey, "_paidCardDraft", v)}
                            title={payTitle("받을 금액", customerPayState(r), r.receivableAmount)}
                          />
                          <button
                            type="button"
                            onClick={() => savePayment(r)}
                            disabled={savingKey === `pay-${r.rowKey}`}
                            className={saveBtnCls}
                          >
                            저장
                          </button>
                        </div>
                      ) : (
                        "-"
                      )}
                    </td>

                    <td className="px-2 py-1.5 text-neutral-600">
                      {r.taxInvoiceIssuedAt ? (
                        r.taxInvoiceIssuedAt
                      ) : receiptMissing(r) ? (
                        <Link
                          href={`/projects/${r.projectId}/tax-invoices`}
                          className={`inline-block rounded border px-1.5 py-1 text-sky-800 hover:underline ${NO_RECEIPT_BOX}`}
                          title="영수증 미발행 — 세금계산서 화면 열기"
                        >
                          미발행
                        </Link>
                      ) : (
                        "-"
                      )}
                    </td>
                    <td className="px-2 py-1.5">
                      {r.statementId ? (
                        <div className="flex items-center gap-1">
                          <input
                            type="date"
                            className={`${receiptMissing(r) ? `rounded border px-1.5 py-1 ${NO_RECEIPT_BOX}` : inputCls} w-28`}
                            title={receiptMissing(r) ? "영수증 미발행(세금계산서·현금영수증·카드 모두 없음)" : undefined}
                            value={r._cashReceiptDraft}
                            onChange={(e) => updateDraft(r.rowKey, "_cashReceiptDraft", e.target.value)}
                          />
                          <button
                            type="button"
                            onClick={() => saveCashReceipt(r)}
                            disabled={savingKey === `receipt-${r.rowKey}`}
                            className={saveBtnCls}
                          >
                            저장
                          </button>
                        </div>
                      ) : (
                        "-"
                      )}
                    </td>
                    <td className="px-2 py-1.5 text-neutral-600">{r.cardReceiptIssuedAt || "-"}</td>

                    {/* 공급업체/공급업체 연락처 — 발주서. poId가 있을 때만 편집 가능, 연락처 칸에 저장 버튼. */}
                    <td className="px-2 py-1.5">
                      {r.poId ? (
                        <input
                          type="text"
                          className={fieldCls(r, "supplierName", "w-24")}
                          title={fieldTitle(r, "supplierName")}
                          value={r._supplierNameDraft}
                          onChange={(e) => updateDraft(r.rowKey, "_supplierNameDraft", e.target.value)}
                        />
                      ) : (
                        r.supplierName || "-"
                      )}
                    </td>
                    <td className="px-2 py-1.5">
                      {r.poId ? (
                        <div className="flex items-center gap-1">
                          <input
                            type="text"
                            className={fieldCls(r, "supplierPhone", "w-24")}
                            title={fieldTitle(r, "supplierPhone")}
                            value={r._supplierPhoneDraft}
                            onChange={(e) => updateDraft(r.rowKey, "_supplierPhoneDraft", e.target.value)}
                          />
                          <button
                            type="button"
                            onClick={() => saveSupplierInfo(r)}
                            disabled={savingKey === `supplier-${r.rowKey}`}
                            className={saveBtnCls}
                          >
                            저장
                          </button>
                        </div>
                      ) : (
                        r.supplierPhone || "-"
                      )}
                    </td>

                    {/* 출고날짜(발송일) — production.actual_ship_date. poId가 있을 때만 편집 가능. */}
                    <td className="px-2 py-1.5">
                      {r.poId ? (
                        <div className="flex items-center gap-1">
                          <input
                            type="date"
                            className={fieldCls(r, "shipDate", "w-28")}
                            title={fieldTitle(r, "shipDate")}
                            value={r._shipDateDraft}
                            onChange={(e) => updateDraft(r.rowKey, "_shipDateDraft", e.target.value)}
                          />
                          <button
                            type="button"
                            onClick={() => saveShipDate(r)}
                            disabled={savingKey === `ship-${r.rowKey}`}
                            className={saveBtnCls}
                          >
                            저장
                          </button>
                        </div>
                      ) : (
                        r.shipDate || "-"
                      )}
                    </td>

                    <td className="px-2 py-1.5">
                      {isOutFollower(r) ? (
                        <div
                          className={`${payBoxCls(supplierPayState(r), PAYABLE_BOX)} w-28 text-center text-neutral-500`}
                          title="같은 발주서 — 위쪽 첫 줄에 합계 금액을 한 번만 입력합니다."
                        >
                          ↑ 위에 합산
                        </div>
                      ) : r.poId ? (
                        <>
                          <div className="flex items-center gap-1">
                            <AmountInput
                              className={`${payBoxCls(supplierPayState(r), PAYABLE_BOX)} w-28`}
                              value={r._outAmountDraft}
                              onChange={(v) => updateDraft(r.rowKey, "_outAmountDraft", v)}
                              placeholder={
                                supplierPayState(r) === "unpaid" ? `미지급 ${amountText(r.poAmount)}` : undefined
                              }
                              title={payTitle("발주금액", supplierPayState(r), r.poAmount)}
                            />
                            <button
                              type="button"
                              onClick={() => saveOutAmount(r)}
                              disabled={savingKey === `out-${r.rowKey}`}
                              className={saveBtnCls}
                            >
                              저장
                            </button>
                          </div>
                          {(poRowCount.get(r.poId) ?? 0) > 1 && (
                            <div className="mt-0.5 text-[10px] text-neutral-500">{poRowCount.get(r.poId)}줄 합계</div>
                          )}
                        </>
                      ) : (
                        r.outAmount ? `${Number(r.outAmount).toLocaleString("ko-KR")}원` : "-"
                      )}
                    </td>
                    <td className="px-2 py-1.5 text-right font-medium">
                      {wonWithVat(r.profit)}
                      {r.statementCount && r.statementCount > 1 && (
                        <span
                          className="ml-1 rounded bg-amber-100 px-1 py-0.5 align-middle text-[10px] font-medium text-amber-800"
                          title={`이 품목에 거래명세서 ${r.statementCount}장이 걸려 매출이 합쳐졌습니다. 같은 내용을 중복 저장한 것이라면 매출·이익이 실제보다 크게 나옵니다. 분할 출고라면 정상입니다.`}
                        >
                          명세서 {r.statementCount}건 합산
                        </span>
                      )}
                    </td>
                    <td className="px-2 py-1.5 text-right text-neutral-500">{pct(r.marginRate)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </main>
  );
}
