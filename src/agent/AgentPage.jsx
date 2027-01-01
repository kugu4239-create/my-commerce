// merryon AI 에이전트 화면 — 좌: 커머스 앱 메뉴 / 우: 대화
import { useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { runTurn } from "./client.js";
import "./agent.css";

const TOOL_LABEL = {
  get_data_status: "데이터 기간 확인",
  get_sales_report: "매출 조회",
  get_sales_trend: "매출 추이 조회",
  get_product_ranking: "상품 순위 조회",
  get_return_reasons: "반품 사유 조회",
  get_inventory: "재고 조회",
  get_promotions: "프로모션 조회",
  search_cafe24_products: "카페24 상품 조회",
};

// send:true 는 바로 실행, 나머지는 입력창에 양식을 채워 준다.
const TASKS = [
  {
    area: "Commerce MD",
    items: [
      { title: "아침 매출 브리핑", desc: "전일 매출, 주문, 베스트 3", send: true,
        prompt: "전일 매출 브리핑을 해 주세요. 총매출과 주문 수, 채널별 비중, 가장 많이 팔린 상품 3개를 직전일과 비교해 정리하고, 오늘 확인할 일을 제안해 주세요. 전일 데이터가 아직 없으면 가장 최근 날짜로 부탁합니다." },
      { title: "재고 점검", desc: "오래 머문 재고와 부족 상품", send: true,
        prompt: "재고를 점검해 주세요. 오래 판매되지 않은 상품과, 최근 2주 판매가 좋은데 재고가 적은 상품을 나눠 보여 주고 각각의 대응을 제안해 주세요." },
      { title: "적정 판매가 제안", desc: "원가와 수수료로 마진 계산",
        prompt: "판매가를 제안해 주세요.\n- 상품명: \n- 원가(공급가): \n- 배송비: \n- 채널과 수수료율: \n- 계획한 할인율: \n- 목표 마진율: " },
    ],
  },
  {
    area: "Creative MD",
    items: [
      { title: "상품 설명 카피", desc: "채널별 상세페이지 문안",
        prompt: "상품 설명을 자사몰, 29CM, 무신사용으로 나눠 작성해 주세요.\n- 상품명: \n- 소재와 혼용률: \n- 컬러: \n- 실측 사이즈: \n- 핏과 디테일: \n- 강조하고 싶은 무드: " },
      { title: "등록 상품 검수", desc: "카페24 가격과 판매 상태",
        prompt: "카페24에 등록된 상품의 가격과 할인가, 판매 상태를 점검하고 재고 데이터의 판매가와 다른 점을 알려 주세요.\n- 상품명: " },
    ],
  },
  {
    area: "마케팅",
    items: [
      { title: "광고 소재 기획", desc: "베스트 상품 기반 카피와 콘셉트", send: true,
        prompt: "최근 2주 판매가 좋은 상품을 바탕으로 메타 광고 소재 3안을 기획해 주세요. 안마다 대상 상품, 이미지 콘셉트(빛, 소재감, 실루엣), 헤드라인과 본문 카피를 포함해 주세요." },
      { title: "메타 광고 성과 분석", desc: "수치를 붙여 넣어 진단",
        prompt: "아래 메타 광고 성과를 분석하고 예산을 늘릴 소재와 멈출 소재를 제안해 주세요.\n(캠페인·소재별 지출, 노출, 클릭, 구매, 매출을 붙여 넣어 주세요)\n" },
    ],
  },
  {
    area: "CX",
    items: [
      { title: "반품 원인 분석", desc: "반품률 높은 상품과 사유", send: true,
        prompt: "최근 확정 구간(7일 전까지의 한 달)을 기준으로 반품률이 높은 상품과 주요 사유를 분석하고, 상세페이지와 상품 기획에서 개선할 점을 제안해 주세요." },
      { title: "고객 응대 문안", desc: "문의 내용에 맞춘 답변 초안",
        prompt: "아래 문의에 대한 답변 초안을 merryon 톤으로 작성해 주세요. (고객 성함과 연락처는 빼고 붙여 넣어 주세요)\n- 문의 내용: " },
    ],
  },
];

const todayKst = () => {
  const d = new Date(Date.now() + 32400000);
  return `${d.toISOString().slice(0, 10)} (${"일월화수목금토"[d.getUTCDay()]})`;
};

function Answer({ msg, apps, onOpen, busy }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(msg.text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* 클립보드 권한 없음 */ }
  };
  return (
    <div className="ag-answer">
      {msg.tools.length > 0 && (
        <div className="ag-tools">{[...new Set(msg.tools)].join(" · ")}</div>
      )}
      {msg.text && (
        <div className="ag-md">
          <Markdown remarkPlugins={[remarkGfm]}
            components={{
              table: ({ children }) => <div className="ag-table"><table>{children}</table></div>,
              a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>,
              img: () => null, // 답변 속 외부 이미지 자동 로드 차단
            }}>{msg.text}</Markdown>
        </div>
      )}
      {busy && <div className="ag-wait" role="status">{msg.text ? "이어서 확인하고 있습니다" : "살펴보고 있습니다"}</div>}
      {msg.note && <div className="ag-note">{msg.note}</div>}
      {msg.error && (
        <div className="ag-error" role="alert">
          {msg.error.message}
          {msg.error.code === "no_key" && (
            <p>Vercel 프로젝트의 Settings → Environment Variables 에 ANTHROPIC_API_KEY 를 추가한 뒤 다시 배포하면 사용할 수 있습니다.</p>
          )}
        </div>
      )}
      {!busy && (msg.text || msg.pages.length > 0) && (
        <div className="ag-actions">
          {msg.pages.map((k) => {
            const app = apps.find((a) => a.key === k);
            return app && <button key={k} onClick={() => onOpen(k)}>{app.label} 열기</button>;
          })}
          {msg.text && <button className="quiet" onClick={copy}>{copied ? "복사됨" : "복사"}</button>}
        </div>
      )}
    </div>
  );
}

export default function AgentPage({ active, ctx, apps, getToken, onOpen }) {
  const [view, setView] = useState([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const history = useRef([]);
  const abort = useRef(null);
  const ctxRef = useRef(ctx);
  const box = useRef(null);
  const end = useRef(null);

  useEffect(() => { ctxRef.current = ctx; }, [ctx]);
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => { if (active) box.current?.focus(); }, [active]);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [view]);

  const patch = (fn) => setView((v) => [...v.slice(0, -1), fn(v[v.length - 1])]);

  const send = async (raw) => {
    const text = raw.trim();
    if (!text || busy) return;
    const ac = new AbortController();
    abort.current = ac;
    setBusy(true);
    setInput("");
    setView((v) => [...v, { role: "user", text },
      { role: "assistant", text: "", tools: [], pages: [] }]);
    let gap = false; // 도구 호출 전후의 문장이 붙지 않도록 문단을 나눈다
    try {
      const r = await runTurn({
        history: history.current, text, today: todayKst(), getToken,
        getCtx: () => ctxRef.current, signal: ac.signal,
        onText: (t) => {
          const sep = gap ? "\n\n" : "";
          gap = false;
          patch((m) => ({ ...m, text: m.text + (m.text ? sep : "") + t }));
        },
        onTools: (calls) => {
          gap = true;
          patch((m) => ({
            ...m,
            tools: [...m.tools, ...calls.map((c) => TOOL_LABEL[c.name]).filter(Boolean)],
            pages: [...new Set([...m.pages,
              ...calls.filter((c) => c.name === "open_commerce_page").map((c) => c.input.page)])],
          }));
        },
      });
      history.current = r.history;
      if (r.truncated) patch((m) => ({ ...m, note: "답변이 길어 여기서 멈췄습니다. '이어서'라고 보내면 계속합니다." }));
    } catch (err) {
      if (ac.signal.aborted) {
        patch((m) => ({ ...m, note: "중지했습니다. 이 질문은 이후 대화에 반영되지 않습니다." }));
      } else {
        patch((m) => ({ ...m, error: {
          code: err.code, message: err.code ? err.message : "연결이 끊겼습니다. 다시 시도해 주세요." } }));
        setInput((cur) => cur || text); // 다시 보낼 수 있게 되돌려 둔다
      }
    } finally {
      setBusy(false);
    }
  };

  const pick = (t) => {
    if (t.send) { send(t.prompt); return; }
    setInput(t.prompt);
    box.current?.focus();
  };

  const reset = () => {
    history.current = [];
    setView([]);
    setInput("");
    box.current?.focus();
  };

  return (
    <div className="ag">
      <aside className="ag-side">
        <h2>커머스 앱</h2>
        {apps.map((a) => <button key={a.key} onClick={() => onOpen(a.key)}>{a.label}</button>)}
      </aside>

      <section className="ag-main">
        <div className="ag-scroll">
          {view.length === 0 ? (
            <div className="ag-home">
              <h1>merryon 에이전트</h1>
              <p>커머스 앱의 매출, 상품, 재고, 반품 데이터를 읽고 답합니다. 업무를 고르거나 직접 물어보세요.</p>
              <div className="ag-areas">
                {TASKS.map((g) => (
                  <div key={g.area}>
                    <h3>{g.area}</h3>
                    {g.items.map((t) => (
                      <button key={t.title} onClick={() => pick(t)}>
                        <strong>{t.title}</strong><span>{t.desc}</span>
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="ag-thread">
              {view.map((m, i) => m.role === "user"
                ? <div key={i} className="ag-user">{m.text}</div>
                : <Answer key={i} msg={m} apps={apps} onOpen={onOpen} busy={busy && i === view.length - 1} />)}
              <div ref={end} />
            </div>
          )}
        </div>

        <form className="ag-form" onSubmit={(e) => { e.preventDefault(); send(input); }}>
          <textarea ref={box} value={input} aria-label="에이전트에게 보낼 메시지"
            rows={Math.min(9, Math.max(2, input.split("\n").length))}
            placeholder="예: 지난주 29CM 매출이 왜 줄었는지 봐 주세요"
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              // 한글 조합 중 Enter 는 전송하지 않는다
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send(input);
              }
            }} />
          <div className="ag-form-row">
            <span>Enter 전송 · Shift+Enter 줄바꿈 · 중요한 수치는 원본 화면에서 확인해 주세요</span>
            {view.length > 0 && !busy && <button type="button" className="quiet" onClick={reset}>새 대화</button>}
            {busy
              ? <button type="button" onClick={() => abort.current?.abort()}>중지</button>
              : <button type="submit" disabled={!input.trim()}>보내기</button>}
          </div>
        </form>
      </section>
    </div>
  );
}
