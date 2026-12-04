// 카페24 연동 상태 확인 (2026-12-04) — 리오더앱과 공유하는 카페24
// Admin API 연동이 이 앱(커머스앱)에서도 동작하는지 점검한다.
// 호출: GET /api/cafe24-status
// 응답: { configured, connected, apiTest, reason?, scopes?, sampleProduct? }
//   - configured: 환경변수 5종이 모두 설정됐는지
//   - connected: 공유 토큰 확보(필요 시 자동 갱신) 성공 여부
//   - apiTest:   실제 Admin API 호출(상품 1건 조회)까지 성공했는지
// 토큰/키 값은 절대 응답에 담지 않는다. 기능 구현은 보류 상태 —
// 이 엔드포인트는 연동 확인용이며, 실제 기능은 추후 _cafe24.js 를
// import 해서 붙인다.

import { getCafe24Config, getAccessToken, cafe24Get } from "./_cafe24.js";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  const config = getCafe24Config();
  if (!config) {
    res.status(200).json({
      configured: false,
      connected: false,
      apiTest: false,
      reason:
        "환경변수 미설정 — CAFE24_MALL_ID / CAFE24_CLIENT_ID / CAFE24_CLIENT_SECRET / CAFE24_TOKENS_SUPABASE_URL(또는 VITE_AUTH_SUPABASE_URL) / CAFE24_TOKENS_SUPABASE_SERVICE_ROLE_KEY 확인",
    });
    return;
  }

  const token = await getAccessToken(config);
  if (!token.ok) {
    const reasonText =
      token.reason === "not_connected"
        ? "미연동 — 리오더앱에 관리자 로그인 후 /api/cafe24/auth 에서 1회 연동하면 이 앱에도 공유됩니다."
        : token.reason === "reauth_required"
        ? "인증 만료 — 리오더앱 /api/cafe24/auth 에서 재연동 필요."
        : `오류: ${token.detail || "unknown"}`;
    res.status(200).json({
      configured: true,
      connected: false,
      apiTest: false,
      reason: reasonText,
    });
    return;
  }

  // 실제 Admin API 호출 테스트 — 상품 1건만 조회 (scope/토큰 검증).
  const test = await cafe24Get(config, token.accessToken, "/products", {
    limit: "1",
  });
  if (!test.ok) {
    res.status(200).json({
      configured: true,
      connected: true,
      apiTest: false,
      scopes: token.scopes || "",
      reason: `API 호출 실패 (HTTP ${test.status}): ${test.detail || ""}`,
    });
    return;
  }

  const first = test.data?.products?.[0];
  res.status(200).json({
    configured: true,
    connected: true,
    apiTest: true,
    scopes: token.scopes || "",
    // 연동이 진짜 동작함을 보여주는 샘플 — 공개 스토어 정보만.
    sampleProduct: first
      ? { product_no: first.product_no, product_name: first.product_name }
      : null,
  });
}
