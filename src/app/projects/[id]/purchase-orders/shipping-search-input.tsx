"use client";

import { useEffect, useRef, useState } from "react";
import type { ShippingSearchResult } from "@/lib/purchase-orders/types";
import { searchShippingInfos } from "./actions";

// 배송 주소/수령자 칸(2026-12-09) — 그냥 입력칸이면서, 수령자 이름·기관명·주소를 2자 이상 치면
// 지금까지 쓴 배송지를 아래에 보여주고 고르면 주소와 수령자가 함께 채워진다.
export function ShippingSearchInput({
  value,
  placeholder,
  onChange,
  onSelect,
}: {
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
  onSelect: (info: ShippingSearchResult) => void;
}) {
  // 사용자가 직접 친 글자만 검색어가 된다 — 발주서를 불러와 값이 채워질 때는 목록이 뜨지 않는다.
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ShippingSearchResult[]>([]);
  const [open, setOpen] = useState(false);
  const requestRef = useRef(0);

  useEffect(() => {
    const request = ++requestRef.current;
    if (query.trim().length < 2) return;
    const timer = setTimeout(() => {
      searchShippingInfos(query).then((r) => {
        if (request === requestRef.current) setResults(r);
      });
    }, 250);
    return () => clearTimeout(timer);
  }, [query]);

  const visible = open && query.trim().length >= 2 && results.length > 0;

  return (
    <div className="relative mb-3">
      <input
        className="w-full rounded-md border border-neutral-300 px-3 py-2 text-sm"
        value={value}
        placeholder={placeholder}
        autoComplete="off"
        onChange={(e) => {
          onChange(e.target.value);
          setQuery(e.target.value);
          setOpen(true);
        }}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (e.key === "Escape") setOpen(false);
        }}
      />
      {visible && (
        <ul className="absolute left-0 right-0 z-20 mt-1 max-h-60 overflow-y-auto rounded-md border border-neutral-300 bg-white shadow-lg">
          {results.map((info) => (
            <li key={info.id} className="border-b border-neutral-200 last:border-b-0">
              <button
                type="button"
                // 입력칸의 blur가 먼저 일어나 목록이 닫히지 않게.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onSelect(info);
                  setQuery("");
                  setOpen(false);
                }}
                className="w-full px-2 py-1.5 text-left text-xs hover:bg-[#e6f2ea]"
              >
                <span className="block font-medium text-neutral-800">
                  {info.receiver || "(수령자 없음)"}
                  <span className="ml-1 font-normal text-neutral-400">· {info.customerName}</span>
                </span>
                <span className="block break-words text-[11px] text-neutral-500">{info.address}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
