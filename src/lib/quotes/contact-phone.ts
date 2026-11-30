// 견적서 담당자 이름 → 전화번호 자동 입력(2026-11-26). 과거 견적서와 Daily Summary 이력에서 찾는다.
// 동명이인이 있을 수 있어 확실할 때만 자동으로 채우고, 애매하면 후보를 보여 고르게 한다.

export type PhoneRecord = {
  name: string;
  phone: string;
  company: string;
};

export type PhoneCandidate = {
  phone: string;
  company: string;
  sameCompany: boolean;
};

// "김도현 팀장"처럼 직함이 붙어 있으면 이름 부분만 비교한다.
export function coreContactName(name: string): string {
  const trimmed = name.trim();
  const first = trimmed.split(/\s+/)[0] ?? "";
  return first.length >= 2 ? first : trimmed;
}

function companyKey(company: string): string {
  return company.replace(/주식회사|유한회사|\(주\)|㈜|\(유\)|\s/g, "");
}

function isSameCompany(a: string, b: string): boolean {
  const x = companyKey(a);
  const y = companyKey(b);
  if (x.length < 2 || y.length < 2) return false;
  return x.includes(y) || y.includes(x);
}

function formatPhone(raw: string): string {
  const cleaned = raw.trim().replace(/^[^0-9(+]+/, "");
  if (!/^[\d\s.-]+$/.test(cleaned)) return cleaned;
  const digits = cleaned.replace(/\D/g, "");
  if (/^01\d{9}$/.test(digits)) return `${digits.slice(0, 3)}-${digits.slice(3, 7)}-${digits.slice(7)}`;
  return cleaned;
}

// records는 우선순위(최근 견적 먼저) 순서로 받는다. 같은 번호는 하나로 합친다.
export function toPhoneCandidates(records: PhoneRecord[], customerName: string): PhoneCandidate[] {
  const byDigits = new Map<string, PhoneCandidate>();
  for (const r of records) {
    const phone = formatPhone(r.phone);
    const digits = phone.replace(/\D/g, "");
    if (digits.length < 8) continue;
    const sameCompany = isSameCompany(r.company, customerName);
    const existing = byDigits.get(digits);
    if (!existing) byDigits.set(digits, { phone, company: r.company.trim(), sameCompany });
    else if (sameCompany && !existing.sameCompany) {
      existing.sameCompany = true;
      existing.company = r.company.trim();
    }
  }
  return [...byDigits.values()].sort((a, b) => Number(b.sameCompany) - Number(a.sameCompany)).slice(0, 5);
}

export function autoPickPhone(candidates: PhoneCandidate[]): PhoneCandidate | null {
  const matched = candidates.filter((c) => c.sameCompany);
  if (matched.length === 1) return matched[0];
  if (matched.length === 0 && candidates.length === 1) return candidates[0];
  return null;
}
