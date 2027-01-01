// merryon AI 에이전트 — 대화 루프 (모델 호출 ↔ 도구 실행)
import { runTools } from "./tools.js";

const MAX_STEPS = 12;

export class AgentError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// 모델 1턴 호출 — NDJSON 스트림을 읽어 완성된 응답을 돌려준다.
async function callModel({ messages, token, signal, onText }) {
  const res = await fetch("/api/agent", {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ messages }),
  });
  if (!res.ok || !res.headers.get("content-type")?.includes("ndjson")) {
    const j = await res.json().catch(() => ({}));
    throw new AgentError(j.code || "http", j.message || `서버 응답 오류 (HTTP ${res.status})`);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    buf += done ? dec.decode() : dec.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop();
    for (const line of lines) {
      if (!line) continue;
      const ev = JSON.parse(line);
      if (ev.t === "text") onText(ev.v);
      else if (ev.t === "error") throw new AgentError(ev.code, ev.message);
      else if (ev.t === "done") return ev;
    }
    if (done) {
      throw new AgentError("cut", "응답이 중간에 끊겼습니다. 질문 범위를 좁혀 다시 시도해 주세요.");
    }
  }
}

// 사용자 메시지 하나를 끝까지 처리하고, 이어 쓸 history 를 돌려준다.
// 실패·중지 시엔 throw — 호출부는 이전 history 를 그대로 유지하면 된다.
// (앞선 메시지는 절대 수정하지 않는다: thinking 블록이 대화 내용과 묶여 있음)
export async function runTurn({ history, text, today, getToken, getCtx, signal, onText, onTools }) {
  const messages = [
    ...history,
    {
      role: "user",
      content: [
        { type: "text", text: `[오늘 날짜: ${today}]` },
        { type: "text", text },
      ],
    },
  ];
  for (let step = 0; step < MAX_STEPS; step++) {
    const token = await getToken();
    const { content, stop_reason: stop } = await callModel({ messages, token, signal, onText });
    if (stop === "refusal")
      throw new AgentError("refusal", "안전 기준에 따라 답변할 수 없는 요청입니다.");
    if (stop === "schema_enforcement_failed")
      throw new AgentError("schema", "응답을 만들지 못했습니다. 다시 시도해 주세요.");
    const calls = content.filter((b) => b.type === "tool_use");
    if (stop === "tool_use" && calls.length) {
      onTools(calls);
      const results = await runTools(calls, getCtx());
      signal.throwIfAborted();
      messages.push({ role: "assistant", content }, { role: "user", content: results });
      continue;
    }
    if (calls.length || !content.length)
      throw new AgentError("cut", "답변이 너무 길어 완성하지 못했습니다. 질문을 나눠 주세요.");
    messages.push({ role: "assistant", content });
    return { history: messages, truncated: stop === "max_tokens" };
  }
  throw new AgentError("steps", "조회가 너무 길어져 멈췄습니다. 질문을 나눠 다시 시도해 주세요.");
}
