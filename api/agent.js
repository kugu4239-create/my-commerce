// merryon AI 에이전트 — Claude Messages API 프록시 (스트리밍)
//
// 구조: 도구 실행은 브라우저(src/agent/tools.js)에서 한다. 대시보드가 이미
// 불러온 데이터와 같은 집계 함수를 쓰므로 화면 숫자와 답변 숫자가 일치한다.
// 이 함수는 "모델 1턴"만 중계하고, 클라이언트가 도구 결과를 붙여 다시 호출한다.
//
// 호출: POST /api/agent  (Authorization: Bearer <로그인 세션 토큰>)
//       { messages: [...] }
// 응답: NDJSON 스트림
//       {t:"text",v} | {t:"ping"} | {t:"done",content,stop_reason} | {t:"error",code,message}
//
// 필요한 환경변수: ANTHROPIC_API_KEY (서버 전용 — VITE_ 접두사 금지)

import Anthropic from "@anthropic-ai/sdk";
import { createClient } from "@supabase/supabase-js";
import { SYSTEM_PROMPT, TOOLS } from "./_agent-config.js";

export const config = { maxDuration: 60 };

const MODEL = "claude-opus-5-6";
const MAX_MESSAGES = 200;

// 로그인 게이트(App.jsx)와 같은 인증 프로젝트 — publishable 키라 노출 무방.
const AUTH_URL =
  process.env.VITE_AUTH_SUPABASE_URL ||
  "https://fvvxhyiaypfwsqaeralf.supabase.co";
const AUTH_KEY =
  process.env.VITE_AUTH_SUPABASE_ANON_KEY ||
  "sb_publishable_cdHKUOWYVaoyxlbGU-EeAQ_4SfSA9yR";

// API 사용료가 드는 엔드포인트라 팀 계정(@reorder.app) 로그인 세션만 허용.
async function isTeamMember(req) {
  const token = String(req.headers?.authorization || "").replace(/^Bearer\s+/i, "");
  if (!token) return false;
  const sb = createClient(AUTH_URL, AUTH_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data, error } = await sb.auth.getUser(token);
  return !error && /@reorder\.app$/i.test(data?.user?.email || "");
}

function validMessages(messages) {
  return (
    Array.isArray(messages) &&
    messages.length > 0 &&
    messages.length <= MAX_MESSAGES &&
    messages[0].role === "user" &&
    messages.every(
      (m) =>
        (m?.role === "user" || m?.role === "assistant") &&
        (typeof m.content === "string" || Array.isArray(m.content))
    )
  );
}

// 응답 도중 대체 모델로 넘어간 경우, 마지막 fallback 블록 앞의 thinking·tool_use 는
// 다음 요청에 되돌려 보내면 안 된다. 그 외 블록은 손대지 않는다.
export function echoableContent(content) {
  const last = content.map((b) => b.type).lastIndexOf("fallback");
  if (last < 0) return content;
  return content.filter(
    (b, i) => i >= last || b.type === "text" || b.type === "fallback"
  );
}

function describeError(err) {
  if (err instanceof Anthropic.AuthenticationError)
    return ["bad_key", "ANTHROPIC_API_KEY 가 올바르지 않습니다."];
  if (err instanceof Anthropic.RateLimitError)
    return ["rate_limit", "요청이 몰려 있습니다. 잠시 후 다시 시도해 주세요."];
  if (err instanceof Anthropic.BadRequestError)
    return ["bad_request", `요청이 거절되었습니다: ${err.message}`];
  if (err instanceof Anthropic.APIConnectionError)
    return ["network", "Claude API 에 연결하지 못했습니다."];
  if (err instanceof Anthropic.APIError)
    return ["api", `Claude API 오류 (${err.status ?? "?"})`];
  return ["server", "서버 오류가 발생했습니다."];
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.status(405).json({ code: "method", message: "POST only" });
    return;
  }
  let allowed = false;
  try {
    allowed = await isTeamMember(req);
  } catch {
    // 인증 서버 오류 — 거부로 처리
  }
  if (!allowed) {
    res.status(401).json({
      code: "auth",
      message: "로그인 세션을 확인할 수 없습니다. 다시 로그인해 주세요.",
    });
    return;
  }
  if (!process.env.ANTHROPIC_API_KEY) {
    res.status(503).json({
      code: "no_key",
      message: "ANTHROPIC_API_KEY 환경변수가 설정되지 않았습니다.",
    });
    return;
  }
  const messages = req.body?.messages;
  if (!validMessages(messages)) {
    res.status(400).json({
      code: "bad_messages",
      message: "대화가 너무 길거나 형식이 올바르지 않습니다. 새 대화를 시작해 주세요.",
    });
    return;
  }

  res.statusCode = 200;
  res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  const send = (o) => res.write(JSON.stringify(o) + "\n");
  send({ t: "ping" });
  const ping = setInterval(() => send({ t: "ping" }), 10_000);

  try {
    const client = new Anthropic({ maxRetries: 1 });
    const stream = client.beta.messages.stream({
      model: MODEL,
      max_tokens: 16000,
      output_config: { effort: "medium" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      cache_control: { type: "ephemeral" },
      system: SYSTEM_PROMPT,
      tools: TOOLS,
      messages,
    });
    res.on("close", () => stream.abort()); // 사용자가 중지하면 과금도 중단
    stream.on("text", (v) => send({ t: "text", v }));
    const msg = await stream.finalMessage();
    send({
      t: "done",
      content: echoableContent(msg.content),
      stop_reason: msg.stop_reason,
    });
  } catch (err) {
    if (!(err instanceof Anthropic.APIUserAbortError)) {
      console.error("[agent]", err?.status, err?.message);
      const [code, message] = describeError(err);
      send({ t: "error", code, message });
    }
  } finally {
    clearInterval(ping);
    res.end();
  }
}
