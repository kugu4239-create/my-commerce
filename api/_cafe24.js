// 카페24 Admin API 공유 연동 헬퍼 (2026-12-04) — 리오더앱과 동일한
// 카페24 앱/토큰을 공유한다. 서버 전용(파일명 _ 접두사라 Vercel 이
// 함수로 노출하지 않음).
//
// 구조:
// - OAuth 연동(동의/콜백)은 리오더앱(/api/cafe24/auth)에서 1회 수행.
// - 토큰은 리오더앱 Supabase(인증용 프로젝트)의 cafe24_tokens 테이블
//   (migration 065, service_role 전용)에 mall 단위 1행으로 보관.
// - 이 헬퍼는 같은 행을 읽고, access(2h) 만료 시 refresh(2주, 회전)로
//   직접 갱신한다. 두 앱이 동시에 갱신하면 늦은 쪽 refresh 가 이미
//   폐기돼 실패하는데, 그땐 행을 다시 읽어 먼저 성공한 쪽의 access
//   토큰을 재사용한다 (리오더앱 src/lib/cafe24/server.ts 와 동일 로직).
//
// 필요한 환경변수 (my-commerce Vercel 프로젝트):
// - CAFE24_MALL_ID / CAFE24_CLIENT_ID / CAFE24_CLIENT_SECRET
//   → 리오더앱과 같은 값
// - CAFE24_TOKENS_SUPABASE_URL → 리오더앱 Supabase URL
//   (미설정 시 VITE_AUTH_SUPABASE_URL 폴백 — 같은 프로젝트)
// - CAFE24_TOKENS_SUPABASE_SERVICE_ROLE_KEY → 리오더앱 Supabase 의
//   service_role 키 (cafe24_tokens 가 RLS 로 잠겨 있어 필수)

import { createClient } from "@supabase/supabase-js";

export function getCafe24Config() {
  const mallId = (process.env.CAFE24_MALL_ID || "").trim();
  const clientId = (process.env.CAFE24_CLIENT_ID || "").trim();
  const clientSecret = (process.env.CAFE24_CLIENT_SECRET || "").trim();
  const supabaseUrl = (
    process.env.CAFE24_TOKENS_SUPABASE_URL ||
    process.env.VITE_AUTH_SUPABASE_URL ||
    ""
  ).trim();
  const serviceRoleKey = (
    process.env.CAFE24_TOKENS_SUPABASE_SERVICE_ROLE_KEY || ""
  ).trim();
  if (!mallId || !clientId || !clientSecret || !supabaseUrl || !serviceRoleKey) {
    return null;
  }
  return { mallId, clientId, clientSecret, supabaseUrl, serviceRoleKey };
}

function adminClient(config) {
  return createClient(config.supabaseUrl, config.serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

// 토큰 응답의 expires_at 은 타임존 없는 로컬 포맷이라 신뢰하지 않고
// 발급 시각 기준으로 직접 계산 (여유 마진 포함) — 리오더앱과 동일.
const ACCESS_TTL_MS = 2 * 60 * 60 * 1000 - 5 * 60 * 1000;
const REFRESH_TTL_MS = 14 * 24 * 60 * 60 * 1000 - 60 * 60 * 1000;

async function requestToken(config, body) {
  const res = await fetch(
    `https://${config.mallId}.cafe24api.com/api/v2/oauth/token`,
    {
      method: "POST",
      headers: {
        Authorization:
          "Basic " +
          Buffer.from(`${config.clientId}:${config.clientSecret}`).toString(
            "base64"
          ),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(body).toString(),
    }
  );
  let json = {};
  try {
    json = await res.json();
  } catch {
    // 본문 없는 오류 응답
  }
  return { ...json, ok: res.ok, status: res.status };
}

async function saveTokens(config, token) {
  const now = Date.now();
  const { error } = await adminClient(config).from("cafe24_tokens").upsert({
    mall_id: config.mallId,
    access_token: token.access_token,
    refresh_token: token.refresh_token || "",
    expires_at: new Date(now + ACCESS_TTL_MS).toISOString(),
    refresh_expires_at: new Date(now + REFRESH_TTL_MS).toISOString(),
    scopes: (token.scopes || []).join(","),
    updated_at: new Date(now).toISOString(),
  });
  if (error) throw new Error(`토큰 저장 실패: ${error.message}`);
}

async function readRow(config) {
  const { data } = await adminClient(config)
    .from("cafe24_tokens")
    .select(
      "mall_id, access_token, refresh_token, expires_at, refresh_expires_at, scopes"
    )
    .eq("mall_id", config.mallId)
    .maybeSingle();
  return data || null;
}

const fresh = (r) =>
  !!r?.access_token &&
  !!r?.expires_at &&
  new Date(r.expires_at).getTime() > Date.now() + 120_000;

// 결과: { ok:true, accessToken } | { ok:false, reason, detail? }
// reason: "not_connected"(리오더앱에서 연동 필요) | "reauth_required"
//         (refresh 만료 — 리오더앱 /api/cafe24/auth 재방문) | "error"
export async function getAccessToken(config) {
  let row;
  try {
    row = await readRow(config);
  } catch (e) {
    return { ok: false, reason: "error", detail: String(e) };
  }
  if (!row || !row.refresh_token) return { ok: false, reason: "not_connected" };
  if (fresh(row)) return { ok: true, accessToken: row.access_token, scopes: row.scopes };

  if (
    row.refresh_expires_at &&
    new Date(row.refresh_expires_at).getTime() < Date.now()
  ) {
    return { ok: false, reason: "reauth_required" };
  }

  const refreshed = await requestToken(config, {
    grant_type: "refresh_token",
    refresh_token: row.refresh_token,
  });
  if (refreshed.ok && refreshed.access_token) {
    try {
      await saveTokens(config, refreshed);
    } catch {
      // 저장 실패해도 이번 요청은 새 토큰으로 진행 가능
    }
    return { ok: true, accessToken: refreshed.access_token, scopes: (refreshed.scopes || []).join(",") };
  }

  // 동시 갱신 경합 — 다른 앱/인스턴스가 먼저 갱신했을 수 있음
  const again = await readRow(config).catch(() => null);
  if (again && fresh(again)) return { ok: true, accessToken: again.access_token, scopes: again.scopes };
  if (refreshed.status === 400 || refreshed.status === 401) {
    return { ok: false, reason: "reauth_required" };
  }
  return { ok: false, reason: "error", detail: `refresh 실패 (HTTP ${refreshed.status})` };
}

// Admin API GET — 429 는 1초 후 1회 재시도.
export async function cafe24Get(config, accessToken, path, params) {
  const qs = params ? "?" + new URLSearchParams(params).toString() : "";
  const url = `https://${config.mallId}.cafe24api.com/api/v2/admin${path}${qs}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    let res;
    try {
      res = await fetch(url, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
      });
    } catch (e) {
      return { ok: false, status: 0, detail: String(e) };
    }
    if (res.status === 429 && attempt === 0) {
      await new Promise((r) => setTimeout(r, 1000));
      continue;
    }
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      return { ok: false, status: res.status, detail: body.slice(0, 300) };
    }
    try {
      return { ok: true, data: await res.json() };
    } catch (e) {
      return { ok: false, status: res.status, detail: String(e) };
    }
  }
  return { ok: false, status: 429, detail: "rate limited" };
}
