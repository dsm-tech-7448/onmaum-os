import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/db";
import {
  quotes,
  quoteItems,
  purchaseOrders,
  poItems,
  statementItems,
  transactionStatements,
  taxInvoices,
  production,
  projects,
  customers,
  projectRequests,
  summaryOverrides,
  historicalOrders,
} from "@/db/schema";

// Summary 장표 — 견적 품목(quote_item) 하나가 한 행이다("발주서 anchor" 방식이던 예전
// ledger.ts와 다른 점). 발주/거래명세서가 아직 없어도 견적만으로 행이 생긴다 — 견적으로
// 끝난 건도 기록에 남아야 한다는 요건 때문(2026-09-03). 발주/거래명세서는 quote_item_id로
// LEFT JOIN해서 있으면 채우고 없으면 빈칸으로 둔다.
export type SummaryRow = {
  rowKey: string; // React key — quoteItemId가 없는 orphan 발주서 행도 있어 별도로 둔다.
  quoteId: string | null; // 견적 헤더(날짜/담당자/기관명/연락처) 수정용 — orphan 행은 null.
  quoteItemId: string | null; // orphan 발주서 행(견적 품목 매칭 안 됨)은 null.
  projectId: string;
  projectNumber: string;
  orderDate: string; // 날짜 (견적일자)
  // 정렬 전용 날짜(YYYY-MM-DD) — 최신순 정렬에 쓴다(2026-10-21). 견적일자를 숨긴 견적은 orderDate가
  // 비어 있어서 견적 작성일/발주일/명세서일로 대신한다. 화면엔 표시하지 않는다.
  sortDate: string;
  contactName: string; // 담당자
  customerName: string; // 기관명
  contactPhone: string; // 연락처
  productCode: string;
  productName: string;
  qty: string;
  poId: string | null;
  reqDate: string; // 납기 — 고객이 요청한 납품 희망일(수기입력, summary_overrides.cust_req_date). 발송요청일과 무관.
  poReqDate: string; // 발송요청일 — 발주서(공급업체용). 공급업체 사정으로 바뀌면 summary_overrides.req_date로 정정 가능.
  customerRequests: string; // 고객 요청사항 — project_requests(source=customer, 미해결) 합친 텍스트
  statementId: string | null;
  // 이 행에 매출이 합산된 거래명세서 수 — 2 이상이면 같은 품목에 명세서가 여러 장 걸려 매출이 합쳐진 것(중복
  // 저장 의심 또는 분할 출고)이라 화면에 표시한다(2026-11-16). 명세서가 없거나 1장이면 비어 있다.
  statementCount?: number;
  paidCash: string; // 고객 입금 - 현금
  paidCard: string; // 고객 입금 - 카드
  taxInvoiceIssuedAt: string; // 영수증 - 세금계산서 (읽기 전용)
  cashReceiptIssuedAt: string; // 영수증 - 현금영수증
  cardReceiptIssuedAt: string; // 영수증 - 카드영수증 (paidCard가 있을 때의 paidDate, 읽기 전용)
  supplierName: string;
  supplierPhone: string; // 공급업체 연락처
  shipDate: string; // 출고날짜(발송일) (production.actualShipDate)
  outAmount: string; // 출금 (공급업체에 입금)
  // 받을 돈/줄 돈(부가세 포함, 문서 합계와 같은 계산) — 화면에서 미수·미지급 표시에 쓴다(2026-11-26).
  // receivableAmount: 거래명세서가 있으면 그 명세서 합계(입금은 명세서 단위), 없으면 이 행 몫의 견적금액.
  receivableAmount: number | null;
  poAmount: number | null; // 이 행 발주서(poId)의 발주금액 합계(출금은 발주서 단위)
  revenue: number | null; // 매출 (매칭된 statement_items 공급가 합)
  cost: number | null; // 매입 (매칭된 po_items 합) — 발주 없으면 null(0 아님, "모른다"는 뜻)
  profit: number | null; // 매출이익금
  marginRate: number | null; // 매출이익률
  overriddenFields: string[]; // summary_overrides로 원본 값을 덮어쓴 필드 이름들 (UI 표시용)
  isHistorical: boolean; // historical_orders(과거 Daily Summary 엑셀 이관) 출처 행 — 연결된 프로젝트/문서가 없어 읽기 전용.
};

type AmountLine = { qty: string | null; price: string | null; supplyOverride: string | null };
function lineSupply(l: AmountLine): number {
  return l.supplyOverride != null ? Number(l.supplyOverride) : Number(l.qty ?? 0) * Number(l.price ?? 0);
}
// 견적서·거래명세서 미리보기와 같은 합계 규칙: 줄마다 공급가 + 줄마다 반올림한 부가세, 마지막에 절삭/조정.
function documentTotal(lines: AmountLine[], adjustment: string | null): number {
  const sum = lines.reduce((s, l) => s + lineSupply(l) + Math.round(lineSupply(l) * 0.1), 0);
  return Math.round(sum + (Number(adjustment ?? 0) || 0));
}

// includeHistorical: historical_orders(과거 Daily Summary 엑셀 이관, 3천여 건)를 포함할지 —
// 대시보드 요약/주간·월간 실적(getDashboardSummary)은 매 페이지 로드마다 호출되고, 과거
// 이력을 매번 다 훑으면 느려질 뿐 아니라 "이번 주/이번 달"에 섞일 일도 없어 기본은 제외.
// Summary 화면 자체에서만 명시적으로 true로 요청한다(2026-09-03).
export async function getSummaryRows(options?: { includeHistorical?: boolean }): Promise<SummaryRow[]> {
  // 1. 프로젝트당 견적번호별 최신 리비전만.
  const quoteRows = await db
    .select({
      id: quotes.id,
      projectId: quotes.projectId,
      quoteNumber: quotes.quoteNumber,
      revision: quotes.revision,
      quoteDate: quotes.quoteDate,
      createdAt: quotes.createdAt,
      customerName: quotes.customerName,
      contactName: quotes.contactName,
      contactPhone: quotes.contactPhone,
      adjustmentAmount: quotes.adjustmentAmount,
    })
    .from(quotes);

  const latestQuoteByKey = new Map<string, (typeof quoteRows)[number]>();
  for (const q of quoteRows) {
    const key = `${q.projectId}:${q.quoteNumber}`;
    const existing = latestQuoteByKey.get(key);
    if (!existing || q.revision > existing.revision) latestQuoteByKey.set(key, q);
  }
  const latestQuotes = Array.from(latestQuoteByKey.values());
  if (latestQuotes.length === 0) return [];

  const quoteIds = latestQuotes.map((q) => q.id);
  const quoteById = new Map(latestQuotes.map((q) => [q.id, q]));

  // 2. 견적 품목 (product 줄만 — 옵션 줄은 발주/명세서 매칭 대상이 아니다).
  const itemRows = await db
    .select({
      id: quoteItems.id,
      quoteId: quoteItems.quoteId,
      code: quoteItems.code,
      name: quoteItems.name,
      qty: quoteItems.qty,
      lineType: quoteItems.lineType,
      price: quoteItems.price,
      supplyOverride: quoteItems.supplyOverride,
      tierId: quoteItems.tierId,
    })
    .from(quoteItems)
    .where(inArray(quoteItems.quoteId, quoteIds))
    // 같은 견적의 줄이 견적서에 적힌 순서로 나오게(2026-12-03).
    .orderBy(quoteItems.quoteId, quoteItems.sortOrder);
  const items = itemRows.filter((it) => it.lineType === "product" && quoteById.has(it.quoteId));
  if (items.length === 0) return [];

  const quoteItemIds = items.map((it) => it.id);

  // 품목 행별 견적금액(부가세 포함) — 견적서 합계(옵션·절삭 포함)를 품목 줄 금액 비중대로 나눈다.
  // 비교견적(수량 구간, tierId 있음)은 어느 구간이 확정인지 알 수 없어 계산하지 않는다.
  const quoteAmountByItemId = new Map<string, number>();
  for (const q of latestQuotes) {
    const lines = itemRows.filter((r) => r.quoteId === q.id);
    if (lines.some((l) => l.tierId)) continue;
    const total = documentTotal(lines, q.adjustmentAmount);
    const productLines = lines.filter((l) => l.lineType === "product");
    const productSum = productLines.reduce((sum, l) => sum + lineSupply(l), 0);
    if (productSum <= 0) continue;
    for (const l of productLines) quoteAmountByItemId.set(l.id, Math.round((lineSupply(l) / productSum) * total));
  }

  // 3. 발주서 — po_items.quote_item_id(품목 줄 단위)로 매칭한다. 한 발주서에 같은
  // 공급업체로 보내는 여러 견적 품목을 함께 담을 수 있어서(2026-09-15, "동일 공급업체인
  // 경우 상품별로 입금을 하지 않고 합쳐서 관리해") purchase_orders.quote_item_id 하나로는
  // 그중 첫 품목만 가리킬 수 있다 — 실제 매칭은 아래에서 품목 줄 단위로 한다. 같은
  // 발주번호는 최신 리비전만.
  const allPoRows = await db
    .select({
      id: purchaseOrders.id,
      projectId: purchaseOrders.projectId,
      poNumber: purchaseOrders.poNumber,
      revision: purchaseOrders.revision,
      quoteId: purchaseOrders.quoteId,
      quoteItemId: purchaseOrders.quoteItemId,
      supplierName: purchaseOrders.supplierName,
      supplierPhone: purchaseOrders.supplierPhone,
      reqDate: purchaseOrders.reqDate,
      poDate: purchaseOrders.poDate,
      note: purchaseOrders.note,
      paidAmount: purchaseOrders.paidAmount,
    })
    .from(purchaseOrders);

  const latestPoByKey = new Map<string, (typeof allPoRows)[number]>();
  for (const po of allPoRows) {
    const key = `${po.projectId}:${po.poNumber}`;
    const existing = latestPoByKey.get(key);
    if (!existing || po.revision > existing.revision) latestPoByKey.set(key, po);
  }
  // 같은 견적 품목에 발주서가 여러 건 붙을 때(아래 matchByPoQuoteItemId) 어느 발주서가 "대표"인지가 매번 같도록
  // 발주번호 순으로 고정한다 — 먼저 만든 발주서가 대표 행, 나머지는 별도 행.
  const latestPos = Array.from(latestPoByKey.values()).sort((a, b) => a.poNumber.localeCompare(b.poNumber));
  const poById = new Map(latestPos.map((po) => [po.id, po]));
  const quoteItemIdSet = new Set(quoteItemIds);
  const poIds = latestPos.map((po) => po.id);

  // 4. 발주 품목(매입 계산용, orphan 행의 품목명 소스) + 배송 정보.
  const poItemRows = poIds.length
    ? await db
        .select({
          poId: poItems.poId,
          quoteItemId: poItems.quoteItemId,
          lineType: poItems.lineType,
          name: poItems.name,
          qty: poItems.qty,
          price: poItems.price,
          supplyOverride: poItems.supplyOverride,
        })
        .from(poItems)
        .where(inArray(poItems.poId, poIds))
    : [];
  function poLineAmount(l: { qty: string | null; price: string | null; supplyOverride: string | null }): number {
    // 통합비용 줄은 수량×단가 대신 직접 입력한 금액이 공급가다.
    return l.supplyOverride != null ? Number(l.supplyOverride) : Number(l.qty ?? 0) * Number(l.price ?? 0);
  }
  const costByPoId = new Map<string, number>();
  const poTotalByPoId = new Map<string, number>(); // 부가세 포함(발주서 합계)
  const namesByPoId = new Map<string, string[]>();
  const poItemsByPoId = new Map<string, (typeof poItemRows)[number][]>();
  for (const it of poItemRows) {
    costByPoId.set(it.poId, (costByPoId.get(it.poId) ?? 0) + poLineAmount(it));
    poTotalByPoId.set(it.poId, (poTotalByPoId.get(it.poId) ?? 0) + poLineAmount(it) + Math.round(poLineAmount(it) * 0.1));
    const names = namesByPoId.get(it.poId) ?? [];
    names.push(it.name);
    namesByPoId.set(it.poId, names);
    const arr = poItemsByPoId.get(it.poId) ?? [];
    arr.push(it);
    poItemsByPoId.set(it.poId, arr);
  }

  // 명세서 매출 배분(아래 5번)과 같은 원칙으로 품목별 매입을 배분한다 — 발주서 전체
  // 금액(품목+옵션 합)을 그 안의 품목(product) 줄들에 각자 금액 비중대로 나눈다. 품목
  // 줄 자체에 quote_item_id가 없는 기존 발주서(이 필드가 생기기 전 데이터)는 품목이
  // 1줄뿐일 때만 발주서 자체의 quote_item_id로 대신 매칭한다(예전 단일 품목 발주서와
  // 동일하게 동작) — 품목이 여러 줄인데 quote_item_id가 없으면 어느 품목인지 알 방법이
  // 없어 매칭하지 않는다(orphan 발주서로 남는다).
  //
  // 읽기 시점 보정(2026-10-23): 발주서 품목을 견적 불러오기 없이 직접 타이핑했거나, 그 뒤 견적서가 새
  // 리비전으로 저장돼 품목 id가 바뀌면 po_items.quote_item_id가 비거나 옛 리비전 품목을 가리켜 Summary에
  // 견적 정보(날짜/담당자/기관명 등)가 "-"인 별도 발주서 행으로 떠 버린다. 발주서가 연결한 견적(quote_id,
  // 어느 리비전이든)의 "최신 리비전" 품목 중 이름이 정확히 하나만 일치하면 그 품목으로 이어준다(발주서가
  // 품목 1줄이고 견적 품목도 1개면 이름이 달라도 이어준다). 애매하면 이어주지 않는다(orphan으로 남김).
  const latestQuoteIdByAnyQuoteId = new Map<string, string>();
  for (const q of quoteRows) {
    const latest = latestQuoteByKey.get(`${q.projectId}:${q.quoteNumber}`);
    if (latest) latestQuoteIdByAnyQuoteId.set(q.id, latest.id);
  }
  const productItemsByQuoteId = new Map<string, typeof items>();
  for (const it of items) {
    const arr = productItemsByQuoteId.get(it.quoteId) ?? [];
    arr.push(it);
    productItemsByQuoteId.set(it.quoteId, arr);
  }
  function resolveQuoteItemByName(
    po: (typeof latestPos)[number],
    lineName: string,
    productLineCount: number
  ): string | null {
    const latestQid = po.quoteId ? latestQuoteIdByAnyQuoteId.get(po.quoteId) : undefined;
    if (!latestQid) return null;
    const candidates = productItemsByQuoteId.get(latestQid) ?? [];
    const target = lineName.trim();
    const exact = candidates.filter((c) => c.name.trim() === target);
    if (exact.length === 1) return exact[0].id;
    if (productLineCount === 1 && candidates.length === 1) return candidates[0].id;
    return null;
  }

  type AllocatedPoLine = { poId: string; quoteItemId: string | null; cost: number };
  const allocatedPoLines: AllocatedPoLine[] = [];
  for (const po of latestPos) {
    const lines = poItemsByPoId.get(po.id) ?? [];
    const fullTotal = lines.reduce((sum, l) => sum + poLineAmount(l), 0);
    // 품목 줄 판정(2026-11-06): 견적에서 "옵션"으로 넣었던 물품을 나중에 "품목"으로 바꿔도, 이미 만들어진
    // 발주서의 줄 유형(line_type)은 옵션으로 남는다 — 그러면 어느 견적 품목 행에도 안 붙고 따로 떠 버린다.
    // 줄이 견적의 (최신 리비전) 품목 행에 직접 연결돼 있으면 유형과 관계없이 품목 줄로 본다.
    const productLines = lines.filter(
      (l) => l.lineType === "product" || (l.quoteItemId != null && quoteItemIdSet.has(l.quoteItemId))
    );
    const productLinesTotal = productLines.reduce((sum, l) => sum + poLineAmount(l), 0);
    const singleProduct = productLines.length === 1;
    for (const line of productLines) {
      const amt = poLineAmount(line);
      const cost = productLinesTotal > 0 ? (amt / productLinesTotal) * fullTotal : amt;
      const direct = line.quoteItemId && quoteItemIdSet.has(line.quoteItemId) ? line.quoteItemId : null;
      const qid =
        direct ??
        resolveQuoteItemByName(po, line.name, productLines.length) ??
        (line.quoteItemId ?? (singleProduct ? po.quoteItemId : null));
      allocatedPoLines.push({ poId: po.id, quoteItemId: qid, cost });
    }
  }

  const matchedPoLines = allocatedPoLines.filter((l) => l.quoteItemId && quoteItemIdSet.has(l.quoteItemId));
  // 한 견적 품목을 공급업체가 다른 여러 발주서로 나눠 발주할 수 있다(2026-11-06 — 세트 품목을 "신신파프"와
  // "핫팩"처럼 다른 업체에 따로 발주). 매입(cost)은 전부 합쳐 그 품목 행에 두고(이익 계산), 대표 발주서 하나만
  // 그 행에 붙이고 나머지(extraPoIds)는 아래에서 발주서별 별도 행(공급업체·출고·출금 입력용)으로 만든다.
  const matchByPoQuoteItemId = new Map<string, { poId: string; cost: number; extraPoIds: string[] }>();
  for (const l of matchedPoLines) {
    if (!l.quoteItemId) continue;
    const existing = matchByPoQuoteItemId.get(l.quoteItemId);
    if (!existing) {
      matchByPoQuoteItemId.set(l.quoteItemId, { poId: l.poId, cost: l.cost, extraPoIds: [] });
    } else {
      existing.cost += l.cost;
      if (l.poId !== existing.poId && !existing.extraPoIds.includes(l.poId)) existing.extraPoIds.push(l.poId);
    }
  }
  const poIdsWithMatch = new Set(matchedPoLines.map((l) => l.poId));
  const orphanPos = latestPos.filter((po) => !poIdsWithMatch.has(po.id));

  // 프로젝트+고객사 — 견적이 있는 프로젝트와 orphan 발주서가 속한 프로젝트를 합쳐서 한 번에.
  const allProjectIds = [...new Set([...latestQuotes.map((q) => q.projectId), ...orphanPos.map((po) => po.projectId)])];
  const projectRows = await db
    .select({ id: projects.id, projectNumber: projects.projectNumber, customerName: customers.companyName })
    .from(projects)
    .innerJoin(customers, eq(projects.customerId, customers.id))
    .where(inArray(projects.id, allProjectIds));
  const projectById = new Map(projectRows.map((p) => [p.id, p]));

  const productionRows = poIds.length
    ? await db
        .select({ poId: production.poId, actualShipDate: production.actualShipDate })
        .from(production)
        .where(inArray(production.poId, poIds))
    : [];
  const shipDateByPoId = new Map<string, string>();
  for (const r of productionRows) {
    if (r.poId && r.actualShipDate) shipDateByPoId.set(r.poId, r.actualShipDate);
  }

  // 5. 거래명세서 품목 — quote_item_id로 매칭. 실데이터는 statement_items.quote_item_id도
  // 전부 비어있다(발주서와 같은 이유 — 이 필드가 이번 세션에 나중에 추가됨). 매출이 조용히
  // 사라지지 않도록 전체를 가져와서 매칭/orphan으로 나눈다(발주서와 같은 패턴).
  const allStmtItemRows = await db
    .select({
      id: statementItems.id,
      quoteItemId: statementItems.quoteItemId,
      lineType: statementItems.lineType,
      name: statementItems.name,
      qty: statementItems.qty,
      price: statementItems.price,
      supplyOverride: statementItems.supplyOverride,
      statementId: statementItems.statementId,
    })
    .from(statementItems);

  function stmtLineAmount(r: { supplyOverride: string | null; qty: string | null; price: string | null }): number {
    return r.supplyOverride != null ? Number(r.supplyOverride) : Number(r.qty ?? 0) * Number(r.price ?? 0);
  }

  // 견적 총액 계산(buildQuoteReference)과 같은 원칙(2026-09-10 피드백: "summary에 저장될
  // 때는 견적서 전체 금액이 적용되어야 해, 옵션은 표현하지 말아줘") — 명세서 하나의 총액
  // (품목+옵션 전부 합)을, 그 안의 품목(product) 줄들에 각자 금액 비중대로 나눠서 매출로
  // 배정한다. 배송비·포장비 같은 옵션 줄은 그 자체로 Summary 행이 되지 않고 합계에만
  // 녹아 들어간다 — 품목이 1개뿐인 명세서(실제로 거의 전부)는 결국 전체 금액이 그대로
  // 그 품목의 매출이 된다. 품목이 여러 개면 각 품목 줄 금액 비중대로 옵션을 나눠 갖는다.
  const itemsByStatementId = new Map<string, (typeof allStmtItemRows)[number][]>();
  for (const r of allStmtItemRows) {
    const arr = itemsByStatementId.get(r.statementId) ?? [];
    arr.push(r);
    itemsByStatementId.set(r.statementId, arr);
  }

  // 읽기 시점 보정(2026-11-05) — 발주서(위)와 같은 이유로, 거래명세서를 견적서의 이전 리비전(거래명세서에서
  // "리비전 선택"으로 고른 경우 등)에서 만들면 statement_items.quote_item_id가 최신이 아닌 리비전의 품목을
  // 가리켜 Summary에서 견적 행과 이어지지 않고 따로 떠 버린다(발주서는 최신 리비전 품목에 붙어 있어 한 건이
  // 두 줄로 갈라짐). 옛 리비전 품목이 속한 견적의 "최신 리비전" 품목 중 이름이 정확히 하나만 일치하거나,
  // 그 견적에서 온 명세서 품목이 1줄이고 최신 리비전 품목도 1개면 이어준다. 애매하면 이어주지 않는다(orphan).
  const staleStmtQuoteItemIds = [
    ...new Set(
      allStmtItemRows
        .map((r) => r.quoteItemId)
        .filter((id): id is string => !!id && !quoteItemIdSet.has(id))
    ),
  ];
  const staleItemQuoteId = new Map<string, string>();
  if (staleStmtQuoteItemIds.length) {
    const staleRows = await db
      .select({ id: quoteItems.id, quoteId: quoteItems.quoteId })
      .from(quoteItems)
      .where(inArray(quoteItems.id, staleStmtQuoteItemIds));
    for (const r of staleRows) staleItemQuoteId.set(r.id, r.quoteId);
  }
  function resolveStmtLinesToLatestItems(
    productLines: { id: string; name: string; quoteItemId: string | null }[],
    exactNameOnly = false
  ): Map<string, string> {
    const resolved = new Map<string, string>(); // statement line id -> 최신 리비전 quote item id
    const staleByLatestQuote = new Map<string, typeof productLines>();
    for (const line of productLines) {
      if (!line.quoteItemId || quoteItemIdSet.has(line.quoteItemId)) continue;
      const oldQuoteId = staleItemQuoteId.get(line.quoteItemId);
      const latestQid = oldQuoteId ? latestQuoteIdByAnyQuoteId.get(oldQuoteId) : undefined;
      if (!latestQid) continue;
      const arr = staleByLatestQuote.get(latestQid) ?? [];
      arr.push(line);
      staleByLatestQuote.set(latestQid, arr);
    }
    for (const [latestQid, lines] of staleByLatestQuote) {
      const candidates = productItemsByQuoteId.get(latestQid) ?? [];
      for (const line of lines) {
        const exact = candidates.filter((c) => c.name.trim() === line.name.trim());
        if (exact.length === 1) resolved.set(line.id, exact[0].id);
        else if (!exactNameOnly && lines.length === 1 && candidates.length === 1) resolved.set(line.id, candidates[0].id);
      }
    }
    return resolved;
  }

  type AllocatedStmtLine = {
    id: string;
    statementId: string;
    quoteItemId: string | null;
    name: string;
    qty: string | null;
    revenue: number; // 명세서 전체 금액 중 이 품목 줄에 배분된 몫
  };
  const allocatedProductLines: AllocatedStmtLine[] = [];
  for (const [statementId, lines] of itemsByStatementId) {
    const fullTotal = lines.reduce((sum, l) => sum + stmtLineAmount(l), 0);
    // 품목 줄 판정(발주서와 같은 이유, 2026-11-06): 줄 유형이 옵션으로 남아 있어도 견적의 품목 행에 연결돼 있으면
    // (최신 리비전 품목에 직접 연결되었거나, 옛 리비전 품목이라도 최신 리비전 품목과 이름이 정확히 하나 일치)
    // 품목 줄로 본다.
    const typedProductLines = lines.filter((l) => l.lineType === "product");
    const optionLines = lines.filter((l) => l.lineType !== "product");
    const resolvedOptionLines = resolveStmtLinesToLatestItems(optionLines, true);
    const productLines = [
      ...typedProductLines,
      ...optionLines.filter(
        (l) => (l.quoteItemId != null && quoteItemIdSet.has(l.quoteItemId)) || resolvedOptionLines.has(l.id)
      ),
    ];
    const productLinesTotal = productLines.reduce((sum, l) => sum + stmtLineAmount(l), 0);
    const resolvedToLatest = new Map([...resolveStmtLinesToLatestItems(typedProductLines), ...resolvedOptionLines]);
    for (const line of productLines) {
      const amt = stmtLineAmount(line);
      // 품목 합계가 0이면(수기 입력 누락 등) 배분 비율을 못 구하니 안전하게 줄 자체
      // 금액만 쓴다.
      const revenue = productLinesTotal > 0 ? (amt / productLinesTotal) * fullTotal : amt;
      allocatedProductLines.push({
        id: line.id,
        statementId,
        quoteItemId: resolvedToLatest.get(line.id) ?? line.quoteItemId,
        name: line.name,
        qty: line.qty,
        revenue,
      });
    }
  }

  const matchedStmtItems = allocatedProductLines.filter((r) => r.quoteItemId && quoteItemIdSet.has(r.quoteItemId));
  const orphanStmtItems = allocatedProductLines.filter((r) => !r.quoteItemId || !quoteItemIdSet.has(r.quoteItemId));

  const allStatementIds = [...new Set(allStmtItemRows.map((r) => r.statementId))];
  const statementRows = allStatementIds.length
    ? await db
        .select({
          id: transactionStatements.id,
          projectId: transactionStatements.projectId,
          customerName: transactionStatements.customerName,
          statementDate: transactionStatements.statementDate,
          paidCash: transactionStatements.paidCash,
          paidCard: transactionStatements.paidCard,
          paidDate: transactionStatements.paidDate,
          cashReceiptIssuedAt: transactionStatements.cashReceiptIssuedAt,
          adjustmentAmount: transactionStatements.adjustmentAmount,
        })
        .from(transactionStatements)
        .where(inArray(transactionStatements.id, allStatementIds))
    : [];
  const statementById = new Map(statementRows.map((s) => [s.id, s]));
  const statementTotal = (statementId: string): number =>
    documentTotal(itemsByStatementId.get(statementId) ?? [], statementById.get(statementId)?.adjustmentAmount ?? null);

  // 거래명세서 → 세금계산서 연결은 transaction_statements.tax_invoice_id로 본다 — 같은 고객의 여러 프로젝트
  // 거래명세서를 세금계산서 한 장에 묶은 경우(2026-11-11) 대표 명세서(tax_invoices.statement_id)뿐 아니라 묶인
  // 모든 명세서에 같은 발행일이 나와야 한다.
  const taxInvoiceRows = allStatementIds.length
    ? await db
        .select({ statementId: transactionStatements.id, issuedAt: taxInvoices.issuedAt })
        .from(transactionStatements)
        .innerJoin(taxInvoices, eq(transactionStatements.taxInvoiceId, taxInvoices.id))
        .where(inArray(transactionStatements.id, allStatementIds))
    : [];
  const taxInvoiceByStatementId = new Map(taxInvoiceRows.map((r) => [r.statementId, r.issuedAt]));

  const matchByQuoteItemId = new Map<string, { statementId: string; revenue: number; statementIds: Set<string> }>();
  for (const r of matchedStmtItems) {
    if (!r.quoteItemId) continue;
    const existing = matchByQuoteItemId.get(r.quoteItemId);
    const statementIds = existing?.statementIds ?? new Set<string>();
    statementIds.add(r.statementId);
    matchByQuoteItemId.set(r.quoteItemId, {
      statementId: r.statementId,
      revenue: (existing?.revenue ?? 0) + r.revenue,
      statementIds,
    });
  }

  // orphan 거래명세서 품목이 속한 프로젝트가 아직 projectById에 없으면 보충해서 채운다.
  const missingProjectIds = [...new Set(orphanStmtItems.map((r) => statementById.get(r.statementId)?.projectId))]
    .filter((id): id is string => !!id && !projectById.has(id));
  if (missingProjectIds.length) {
    const extraProjectRows = await db
      .select({ id: projects.id, projectNumber: projects.projectNumber, customerName: customers.companyName })
      .from(projects)
      .innerJoin(customers, eq(projects.customerId, customers.id))
      .where(inArray(projects.id, missingProjectIds));
    for (const p of extraProjectRows) projectById.set(p.id, p);
  }

  // 고객 요청사항 — 프로젝트 단위 기록(project_requests, 체크리스트 대시보드용으로 이미
  // 만들어둔 테이블)을 그대로 재사용한다. 미해결(resolvedAt IS NULL) + source=customer만
  // 모은다. 한 프로젝트에 서로 다른 고객의 견적이 여러 건 걸릴 수 있어서(2026-09-15,
  // "박종현 건 요청사항이 다른 고객 행에도 같이 보인다"는 피드백), quote_id가 있는
  // 요청은 그 견적 행에만 보여주고, quote_id가 비어있는(프로젝트 상세 화면의 요청사항
  // 위젯에서 견적 구분 없이 적은) 진짜 프로젝트 전체 메모만 같은 프로젝트의 모든 행에
  // 반복해서 보여준다.
  const allKnownProjectIds = [...projectById.keys()];
  const requestRows = allKnownProjectIds.length
    ? await db
        .select({ projectId: projectRequests.projectId, quoteId: projectRequests.quoteId, content: projectRequests.content })
        .from(projectRequests)
        .where(
          and(
            eq(projectRequests.source, "customer"),
            isNull(projectRequests.resolvedAt),
            inArray(projectRequests.projectId, allKnownProjectIds)
          )
        )
    : [];
  const requestsByQuoteId = new Map<string, string[]>();
  const requestsByProjectWide = new Map<string, string[]>();
  for (const r of requestRows) {
    if (r.quoteId) {
      const arr = requestsByQuoteId.get(r.quoteId) ?? [];
      arr.push(r.content);
      requestsByQuoteId.set(r.quoteId, arr);
    } else {
      const arr = requestsByProjectWide.get(r.projectId) ?? [];
      arr.push(r.content);
      requestsByProjectWide.set(r.projectId, arr);
    }
  }
  function customerRequestsFor(projectId: string, quoteId: string | null): string {
    const scoped = quoteId ? (requestsByQuoteId.get(quoteId) ?? []) : [];
    const wide = requestsByProjectWide.get(projectId) ?? [];
    return [...scoped, ...wide].join("; ");
  }

  // 6. 조립 — 견적 품목 기준 행.
  const quoteItemRows: SummaryRow[] = items.flatMap((it): SummaryRow[] => {
      const quote = quoteById.get(it.quoteId);
      if (!quote) return [];
      const project = projectById.get(quote.projectId);
      const poMatch = matchByPoQuoteItemId.get(it.id);
      const po = poMatch ? poById.get(poMatch.poId) : undefined;
      const match = matchByQuoteItemId.get(it.id);
      const statement = match ? statementById.get(match.statementId) : undefined;

      const cost = poMatch ? poMatch.cost : null;
      const revenue = match ? match.revenue : null;
      const profit = revenue != null && cost != null ? revenue - cost : null;
      const marginRate = revenue ? (profit as number) / revenue : null;

      const main: SummaryRow = {
        rowKey: it.id,
        quoteId: quote.id,
        quoteItemId: it.id,
        projectId: quote.projectId,
        projectNumber: project?.projectNumber ?? "-",
        orderDate: quote.quoteDate ?? "",
        sortDate: quote.quoteDate || quote.createdAt.toISOString().slice(0, 10),
        contactName: quote.contactName ?? "",
        customerName: quote.customerName,
        contactPhone: quote.contactPhone ?? "",
        productCode: it.code ?? "",
        productName: it.name,
        qty: it.qty ?? "",
        poId: po?.id ?? null,
        // 납기 — 발주서의 발송요청일(공급업체용)과 무관하게, Summary에서 직접 입력하는
        // "고객 희망 납품일"이다(2026-09-15). 기본값은 항상 비어있고, summary_overrides의
        // cust_req_date가 있을 때만 applyOverride에서 채워진다.
        reqDate: "",
        poReqDate: po?.reqDate ?? "",
        customerRequests: customerRequestsFor(quote.projectId, quote.id),
        statementId: match?.statementId ?? null,
        statementCount: match && match.statementIds.size > 1 ? match.statementIds.size : undefined,
        paidCash: statement?.paidCash ?? "",
        paidCard: statement?.paidCard ?? "",
        taxInvoiceIssuedAt: match?.statementId
          ? (taxInvoiceByStatementId.get(match.statementId)?.toISOString().slice(0, 10) ?? "")
          : "",
        cashReceiptIssuedAt: statement?.cashReceiptIssuedAt ?? "",
        cardReceiptIssuedAt: statement?.paidCard ? (statement.paidDate ?? "") : "",
        supplierName: po?.supplierName ?? "",
        supplierPhone: po?.supplierPhone ?? "",
        shipDate: po ? (shipDateByPoId.get(po.id) ?? "") : "",
        outAmount: po?.paidAmount ?? "",
        receivableAmount: match ? statementTotal(match.statementId) : (quoteAmountByItemId.get(it.id) ?? null),
        poAmount: po ? (poTotalByPoId.get(po.id) ?? null) : null,
        revenue,
        cost,
        profit,
        marginRate,
        overriddenFields: [],
        isHistorical: false,
      };

      // 이 품목에 붙은 나머지 발주서(공급업체가 다른 분할 발주) — 대표 행 바로 아래에 발주서별 행으로. 견적 정보는
      // 읽기 전용으로만 채우고, 매출/매입/이익은 대표 행에 합쳐져 있으니 비운다(합계 중복 방지).
      const extraRows = (poMatch?.extraPoIds ?? []).flatMap((extraPoId): SummaryRow[] => {
        const xpo = poById.get(extraPoId);
        if (!xpo) return [];
        return [
          {
            rowKey: `${it.id}~${extraPoId}`,
            quoteId: null,
            quoteItemId: null,
            projectId: quote.projectId,
            projectNumber: project?.projectNumber ?? "-",
            orderDate: quote.quoteDate ?? "",
            sortDate: main.sortDate,
            contactName: quote.contactName ?? "",
            customerName: quote.customerName,
            contactPhone: quote.contactPhone ?? "",
            productCode: it.code ?? "",
            productName: namesByPoId.get(extraPoId)?.join(", ") || it.name,
            qty: poItemsByPoId.get(extraPoId)?.[0]?.qty ?? "",
            poId: extraPoId,
            reqDate: "",
            poReqDate: xpo.reqDate ?? "",
            customerRequests: "",
            statementId: null,
            paidCash: "",
            paidCard: "",
            taxInvoiceIssuedAt: "",
            cashReceiptIssuedAt: "",
            cardReceiptIssuedAt: "",
            supplierName: xpo.supplierName,
            supplierPhone: xpo.supplierPhone ?? "",
            shipDate: shipDateByPoId.get(extraPoId) ?? "",
            outAmount: xpo.paidAmount ?? "",
            receivableAmount: null,
            poAmount: poTotalByPoId.get(extraPoId) ?? null,
            revenue: null,
            cost: null,
            profit: null,
            marginRate: null,
            overriddenFields: [],
            isHistorical: false,
          },
        ];
      });
      return [main, ...extraRows];
    });

  // 7. orphan 발주서 행 — 견적 품목과 매칭이 안 된 발주서(quote_item_id 비어있거나 잘못됨).
  // 매입액이 조용히 사라지지 않도록 별도 행으로 넣는다. 매출/영수증은 매칭할 견적 품목이
  // 없어 항상 빈칸("이 발주서가 어느 매출과 짝인지 모른다"는 뜻).
  //
  // 견적 헤더 정보 보충(2026-11-06): 견적에서 "옵션" 줄로 넣은 물품(예: 세트 구성품)을 그대로 발주하면 발주 품목도
  // 옵션 줄이라 어느 견적 품목 행에도 안 붙는다. 이때 날짜/담당자/연락처가 "-"로 비어 보이던 것을, 발주서가
  // 연결한 견적(어느 리비전이든 → 최신 리비전)의 값으로 채운다. 행은 계속 따로 둔다 — 공급업체마다 발송요청일/
  // 출고날짜/출금을 발주서별로 입력해야 해서다. 견적 값은 읽기 전용(quoteId는 null 유지).
  const orphanRows: SummaryRow[] = orphanPos.map((po) => {
    const project = projectById.get(po.projectId);
    const cost = costByPoId.get(po.id) ?? 0;
    const latestQid = po.quoteId ? latestQuoteIdByAnyQuoteId.get(po.quoteId) : undefined;
    const quote = latestQid ? quoteById.get(latestQid) : undefined;
    const firstLine = poItemsByPoId.get(po.id)?.[0];
    return {
      rowKey: `po-${po.id}`,
      quoteId: null,
      quoteItemId: null,
      projectId: po.projectId,
      projectNumber: project?.projectNumber ?? "-",
      orderDate: quote?.quoteDate ?? "",
      sortDate: po.poDate ?? "",
      contactName: quote?.contactName ?? "",
      customerName: quote?.customerName || project?.customerName || "-",
      contactPhone: quote?.contactPhone ?? "",
      productCode: "",
      productName: namesByPoId.get(po.id)?.join(", ") || "-",
      qty: firstLine?.qty ?? "",
      poId: po.id,
      reqDate: "",
      poReqDate: po.reqDate ?? "",
      customerRequests: customerRequestsFor(po.projectId, null),
      statementId: null,
      paidCash: "",
      paidCard: "",
      taxInvoiceIssuedAt: "",
      cashReceiptIssuedAt: "",
      cardReceiptIssuedAt: "",
      supplierName: po.supplierName,
      supplierPhone: po.supplierPhone ?? "",
      shipDate: shipDateByPoId.get(po.id) ?? "",
      outAmount: po.paidAmount ?? "",
      receivableAmount: null,
      poAmount: poTotalByPoId.get(po.id) ?? null,
      revenue: null,
      cost,
      profit: null,
      marginRate: null,
      overriddenFields: [],
      isHistorical: false,
    };
  });

  // 8. orphan 거래명세서 품목 행 — 견적 품목과 매칭이 안 된 거래명세서 품목(quote_item_id
  // 비어있거나 잘못됨). 매출이 조용히 사라지지 않도록 별도 행으로 넣는다. statementId는
  // 알고 있으니 결제/현금영수증 인라인 입력은 그대로 가능하다 — 매입/매출이익만 모른다
  // (어느 발주서와 짝인지 알 방법이 없어서).
  const orphanStatementRows: SummaryRow[] = orphanStmtItems.map((r) => {
    const statement = statementById.get(r.statementId);
    const project = statement ? projectById.get(statement.projectId) : undefined;
    const revenue = r.revenue;
    return {
      rowKey: `stmt-${r.id}`,
      quoteId: null,
      quoteItemId: null,
      projectId: statement?.projectId ?? "",
      projectNumber: project?.projectNumber ?? "-",
      orderDate: "",
      sortDate: statement?.statementDate ?? "",
      contactName: "",
      customerName: statement?.customerName ?? project?.customerName ?? "-",
      contactPhone: "",
      productCode: "",
      productName: r.name,
      qty: r.qty ?? "",
      poId: null,
      reqDate: "",
      poReqDate: "",
      customerRequests: statement ? customerRequestsFor(statement.projectId, null) : "",
      statementId: r.statementId,
      paidCash: statement?.paidCash ?? "",
      paidCard: statement?.paidCard ?? "",
      taxInvoiceIssuedAt: taxInvoiceByStatementId.get(r.statementId)?.toISOString().slice(0, 10) ?? "",
      cashReceiptIssuedAt: statement?.cashReceiptIssuedAt ?? "",
      cardReceiptIssuedAt: statement?.paidCard ? (statement.paidDate ?? "") : "",
      supplierName: "",
      supplierPhone: "",
      shipDate: "",
      outAmount: "",
      receivableAmount: statement ? statementTotal(r.statementId) : null,
      poAmount: null,
      revenue,
      cost: null,
      profit: null,
      marginRate: null,
      overriddenFields: [],
      isHistorical: false,
    };
  });

  // 9. 과거 이력(historical_orders, Daily Summary 엑셀 이관) — 요청 시에만. 연결된
  // 프로젝트/견적/발주/명세서가 전혀 없어 quoteId/quoteItemId/poId/statementId 모두 null —
  // Summary/대시보드 편집 UI에서 이 값들로 편집 가능 여부를 판단하므로 이 행들은 자동으로
  // 읽기 전용이 된다. 앱 실사용 시작 시점(2026-08-20~)과 엑셀 마지막 기록 시점(~2026-08-31)이
  // 겹쳐 일부 행이 라이브 견적과 중복일 수 있다는 걸 사용자가 인지하고 있음(2026-09-03,
  // "전부 이관하고 제가 직접 확인/정리") — 그래서 필터링하지 않고 전부 넣는다.
  const historicalRows: SummaryRow[] = options?.includeHistorical
    ? (
        await db
          .select()
          .from(historicalOrders)
          .orderBy(historicalOrders.orderDate)
      ).map((h) => {
        const revenue = h.revenue != null ? Number(h.revenue) : null;
        const cost = h.cost != null ? Number(h.cost) : null;
        const profit = h.profit != null ? Number(h.profit) : revenue != null && cost != null ? revenue - cost : null;
        return {
          rowKey: `hist-${h.id}`,
          quoteId: null,
          quoteItemId: null,
          projectId: "",
          projectNumber: "-",
          orderDate: h.orderDate ?? "",
          sortDate: h.orderDate ?? "",
          contactName: h.contactName ?? "",
          customerName: h.customerName ?? "-",
          contactPhone: h.contactPhone ?? "",
          productCode: "",
          productName: h.productName ?? "-",
          qty: h.qty ?? "",
          poId: null,
          reqDate: "",
          poReqDate: "",
          customerRequests: "",
          statementId: null,
          paidCash: "",
          paidCard: "",
          taxInvoiceIssuedAt: "",
          cashReceiptIssuedAt: "",
          cardReceiptIssuedAt: "",
          supplierName: h.supplierName ?? "",
          supplierPhone: h.supplierPhone ?? "",
          shipDate: h.shipDate ?? "",
          outAmount: h.cost ?? "",
          receivableAmount: null,
          poAmount: null,
          revenue,
          cost,
          profit,
          marginRate: revenue ? (profit as number) / revenue : null,
          overriddenFields: [],
          isHistorical: true,
        };
      })
    : [];

  const allRows = [...quoteItemRows, ...orphanRows, ...orphanStatementRows, ...historicalRows];

  // 10. Summary 전용 정정값(summary_overrides) 적용 — 견적서/발주서/배송기록은 실제로
  // 고객·공급업체에 보낸 문서라 원본을 직접 고치지 않는다(2026-09-03). 값이 바뀌면 이
  // 테이블에 별도로 기록해두고, Summary/대시보드는 여기 값이 있으면 그걸로 덮어써서 보여준다.
  const overrideRows = allRows.length
    ? await db
        .select()
        .from(summaryOverrides)
        .where(
          inArray(
            summaryOverrides.rowKey,
            allRows.map((r) => r.rowKey)
          )
        )
    : [];
  const overrideByRowKey = new Map(overrideRows.map((o) => [o.rowKey, o]));

  return allRows.map((row) => applyOverride(row, overrideByRowKey.get(row.rowKey)));
}

function applyOverride(row: SummaryRow, o: typeof summaryOverrides.$inferSelect | undefined): SummaryRow {
  if (!o) return row;
  const overridden: string[] = [];
  const next = { ...row };
  if (o.orderDate) {
    next.orderDate = o.orderDate;
    next.sortDate = o.orderDate;
    overridden.push("orderDate");
  }
  if (o.contactName) {
    next.contactName = o.contactName;
    overridden.push("contactName");
  }
  if (o.customerName) {
    next.customerName = o.customerName;
    overridden.push("customerName");
  }
  if (o.contactPhone) {
    next.contactPhone = o.contactPhone;
    overridden.push("contactPhone");
  }
  if (o.productCode) {
    next.productCode = o.productCode;
    overridden.push("productCode");
  }
  if (o.productName) {
    next.productName = o.productName;
    overridden.push("productName");
  }
  if (o.qty) {
    next.qty = o.qty;
    overridden.push("qty");
  }
  // 납기(reqDate)는 발주서 발송요청일 정정값(o.reqDate, queries.ts의 발송 지연 알림이
  // 참조)이 아니라 고객 희망 납품일(o.custReqDate)로 채운다 — 2026-09-15, 서로 다른
  // 개념이라 분리했다. 발송요청일 자체는 poReqDate 필드로 따로 보여주고, 공급업체
  // 사정으로 바뀌면 기존처럼 o.reqDate로 정정한다(2026-09-18, "발주서에 발송요청일이
  // 있는데 Summary에서 안 보인다" 피드백 — 납기 분리하면서 화면에서 빠졌던 걸 복원).
  if (o.custReqDate) {
    next.reqDate = o.custReqDate;
    overridden.push("reqDate");
  }
  if (o.reqDate) {
    next.poReqDate = o.reqDate;
    overridden.push("poReqDate");
  }
  if (o.supplierName) {
    next.supplierName = o.supplierName;
    overridden.push("supplierName");
  }
  if (o.supplierPhone) {
    next.supplierPhone = o.supplierPhone;
    overridden.push("supplierPhone");
  }
  if (o.shipDate) {
    next.shipDate = o.shipDate;
    overridden.push("shipDate");
  }
  next.overriddenFields = overridden;
  return next;
}
