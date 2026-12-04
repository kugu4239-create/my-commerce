// 자사몰(merryon) 현재 할인판매가 조회 — 카페24 Admin API 기반 (2026-12-04).
// 기존 /api/merryon-search (검색 페이지 HTML 프록시) 가 카페24 봇 차단
// (veritas-hub challenge)으로 끊겨 공식 API 로 대체. 리오더앱과 공유하는
// OAuth 토큰(_cafe24.js) 사용.
//
// 호출: GET /api/cafe24-sale?keyword=에이플
// 응답: { ok:true, products:[{ product_no, product_name, price,
//         pc_discount_price, mobile_discount_price }] }
//       | { ok:false, reason }
// - product_name 은 포함 검색(대소문자 무시) — 기존 4→3→2 글자 축소
//   재시도 로직과 그대로 호환.
// - 가격은 카페24 원문 문자열("12900.00") 그대로 전달, 계산은 클라이언트.
// - 미진열(display=F) 상품은 스토어프런트 검색과 동일하게 제외.

import { getCafe24Config, getAccessToken, cafe24Get } from "./_cafe24.js";

export default async function handler(req, res) {
  const keyword = String(req.query?.keyword || "").trim();
  if (!keyword) {
    res.status(400).json({ ok: false, reason: "keyword required" });
    return;
  }

  const config = getCafe24Config();
  if (!config) {
    res.status(200).json({
      ok: false,
      reason: "카페24 환경변수 미설정 — /api/cafe24-status 로 확인",
    });
    return;
  }

  const token = await getAccessToken(config);
  if (!token.ok) {
    res.status(200).json({
      ok: false,
      reason:
        token.reason === "not_connected" || token.reason === "reauth_required"
          ? "카페24 미연동 — 리오더앱 /api/cafe24/auth 에서 연동/재연동 필요"
          : `토큰 오류: ${token.detail || token.reason}`,
    });
    return;
  }

  const r = await cafe24Get(config, token.accessToken, "/products", {
    product_name: keyword,
    limit: "100",
    embed: "discountprice",
  });
  if (!r.ok) {
    res
      .status(200)
      .json({ ok: false, reason: `카페24 API 오류 (HTTP ${r.status})` });
    return;
  }

  const products = (r.data?.products || [])
    .filter((p) => p?.display !== "F")
    .map((p) => ({
      product_no: p.product_no,
      product_name: p.product_name,
      price: p.price,
      pc_discount_price: p.discountprice?.pc_discount_price ?? null,
      mobile_discount_price: p.discountprice?.mobile_discount_price ?? null,
      selling: p.selling,
    }));

  // 기존 merryon-search 프록시와 동일한 5분 edge 캐시.
  res.setHeader(
    "Cache-Control",
    "public, s-maxage=300, stale-while-revalidate=30"
  );
  res.status(200).json({ ok: true, products });
}
