// 인터넷 구매(2026-12-01) — 공급업체에 발주서를 보내지 않고 쇼핑몰에서 사서 납품하는 경우.
// 별도 테이블 없이 발주 기록 한 건으로 저장한다: 공급자 = 사이트명, 지불조건 = ONLINE_PAY_TERM,
// 지급액(paid_amount) = 결제 금액. Summary의 공급업체·매입·출금이 그대로 읽는다.
export const ONLINE_PAY_TERM = "인터넷 구매";

export function isOnlinePurchase(payTerm: string): boolean {
  return payTerm === ONLINE_PAY_TERM;
}

// 결제 금액(부가세 포함)의 공급가를 품목 줄에 비중대로 나눈다. 합계가 정확히 맞도록 마지막 줄에 나머지를 준다.
export function splitSupply(paidTotal: number, weights: number[]): number[] {
  const supply = Math.round(paidTotal / 1.1);
  const weightSum = weights.reduce((a, b) => a + b, 0);
  const shares = weights.map((w) =>
    Math.floor(weightSum > 0 ? (supply * w) / weightSum : supply / weights.length)
  );
  if (shares.length > 0) shares[shares.length - 1] += supply - shares.reduce((a, b) => a + b, 0);
  return shares;
}
