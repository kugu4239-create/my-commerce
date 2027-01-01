// merryon AI 에이전트 — 도구 실행부 (읽기 전용)
// 정의(이름·스키마)는 api/_agent-config.js 에 있다.
//
// ctx = { orders, revenues, storeSales, analyze, calcInvRow, wasShipped, getSupabase }
// App 이 이미 불러온 데이터와 집계 함수를 그대로 받아 대시보드와 숫자를 맞춘다.
// 고객 이름·전화번호·주문번호는 어떤 결과에도 담지 않는다.

const DAY = 86400000;
const STORE = "오프라인 스토어";
const DOW = ["일", "월", "화", "수", "목", "금", "토"];

const parse = (s) => new Date(`${s}T00:00:00Z`);
const iso = (d) => d.toISOString().slice(0, 10);
const shift = (s, n) => iso(new Date(parse(s).getTime() + n * DAY));
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
const between = (rows, field, s, e) =>
  rows.filter((r) => r[field] && r[field].slice(0, 10) >= s && r[field].slice(0, 10) <= e);
const isOversea = (ch) =>
  String(ch || "").replace(/\s+/g, "").toUpperCase() === "MERRYONOVERSEA";
const clampLimit = (n) => Math.min(50, Math.max(1, Math.round(Number(n) || 20)));
const squash = (s) => String(s || "").toLowerCase().replace(/\s+/g, "");
const matches = (name, keyword) => !keyword || squash(name).includes(squash(keyword));
// 자유 입력 텍스트에 섞인 연락처 가림
const redact = (s) =>
  String(s || "").replace(/0\d{1,2}[-.\s]?\d{3,4}[-.\s]?\d{4}/g, "[연락처]");

function checkRange({ start_date: s, end_date: e }) {
  for (const d of [s, e]) {
    const t = /^\d{4}-\d{2}-\d{2}$/.test(d || "") ? parse(d) : null;
    if (!t || isNaN(t) || iso(t) !== d) throw new Error(`날짜 형식이 올바르지 않습니다: ${d}`);
  }
  if (s > e) throw new Error("시작일이 종료일보다 늦습니다.");
  return [s, e];
}

const span = (rows, field) => {
  let first = null, last = null;
  for (const r of rows) {
    const d = r[field]?.slice(0, 10);
    if (!d) continue;
    if (!first || d < first) first = d;
    if (!last || d > last) last = d;
  }
  return { first, last };
};

async function latestSnapshotDate(db) {
  const { data, error } = await db.from("inventory_snapshot").select("snapshot_date")
    .order("snapshot_date", { ascending: false }).limit(1);
  if (error) throw new Error(`재고 조회 실패: ${error.message}`);
  return data?.[0]?.snapshot_date || null;
}

async function fetchAll(build) {
  const PAGE = 1000;
  let rows = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build().range(from, from + PAGE - 1);
    if (error) throw new Error(`조회 실패: ${error.message}`);
    rows = rows.concat(data || []);
    if (!data || data.length < PAGE) return rows;
  }
}

function salesSummary(ctx, s, e) {
  const a = ctx.analyze(
    between(ctx.orders, "order_date", s, e),
    [],
    between(ctx.revenues, "date", s, e),
    between(ctx.storeSales, "sale_date", s, e),
    between(ctx.orders, "ship_date", s, e)
  );
  return {
    period: `${s} ~ ${e}`,
    net_revenue: a.totalRevenue,
    online_refund_amount: a.totalRefundAmt,
    unique_orders_incl_store: a.totalUniqueOrdersAll,
    online_shipped_qty: a.totalDeliveredQty,
    online_returned_qty: a.totalReturnedQty,
    online_return_rate_pct: a.totalDeliveredQty ? Number(a.returnRate) : null,
    channels: a.channelList.map((c) => ({
      channel: c.name,
      net_revenue: c.revenue,
      share_pct: Number(c.share),
      orders: c.totalOrders,
      avg_order_value: c.avgOrderValue || null,
      return_rate_pct: c.shippedQty ? Number(c.returnRate) : null,
    })),
    store_breakdown: Object.values(a.offlineBreakdown).map((b) => ({
      store: b.name,
      net_revenue: b.revenue,
    })),
    revenue_data: {
      online_days_with_data: new Set(
        between(ctx.revenues, "date", s, e).map((r) => r.date)).size,
      days_in_period: (parse(e) - parse(s)) / DAY + 1,
    },
  };
}

const handlers = {
  get_data_status(_, ctx) {
    return {
      orders: span(ctx.orders.filter((r) => r.channel !== STORE), "order_date"),
      online_revenue: span(ctx.revenues, "date"),
      store_sales: span(ctx.storeSales, "sale_date"),
      channels: [...new Set([...ctx.revenues, ...ctx.orders].map((r) => r.channel))]
        .filter((c) => c && !isOversea(c)),
    };
  },

  get_sales_report(input, ctx) {
    const [s, e] = checkRange(input);
    const out = { current: salesSummary(ctx, s, e) };
    if (input.compare === "previous_period") {
      const days = (parse(e) - parse(s)) / DAY + 1;
      out.comparison = salesSummary(ctx, shift(s, -days), shift(e, -days));
    } else if (input.compare === "previous_year") {
      const back = (d) => {
        const t = `${Number(d.slice(0, 4)) - 1}${d.slice(4)}`;
        return t.endsWith("-02-29") ? t.replace("-29", "-28") : t;
      };
      out.comparison = salesSummary(ctx, back(s), back(e));
    }
    if (out.comparison) {
      const before = out.comparison.net_revenue;
      out.net_revenue_change_pct =
        before > 0 ? pct(out.current.net_revenue - before, before) : null;
    }
    return out;
  },

  get_sales_trend(input, ctx) {
    const [s, e] = checkRange(input);
    const ch = input.channel;
    const keyOf = {
      day: (d) => d,
      week: (d) => shift(d, -((parse(d).getUTCDay() + 6) % 7)), // 월요일 시작
      month: (d) => d.slice(0, 7),
      weekday: (d) => DOW[parse(d).getUTCDay()],
    }[input.unit];
    const buckets = {};
    const add = (d, amount) => {
      const b = (buckets[keyOf(d)] ||= { revenue: 0, days: new Set() });
      b.revenue += amount;
      b.days.add(d);
    };
    between(ctx.revenues, "date", s, e).forEach((r) => {
      if (!ch || r.channel === ch) add(r.date.slice(0, 10), (r.amount || 0) - (r.refund_amount || 0));
    });
    if (!ch || ch === STORE) {
      between(ctx.storeSales, "sale_date", s, e).forEach((r) => {
        if (r.status === "배송") add(r.sale_date.slice(0, 10), r.amount || 0);
      });
    }
    const keys = input.unit === "weekday"
      ? ["월", "화", "수", "목", "금", "토", "일"].filter((k) => buckets[k])
      : Object.keys(buckets).sort();
    // 일 단위로 너무 긴 기간이 오면 잘라 주되, 잘렸다는 사실을 알린다.
    const shown = keys.slice(-120);
    return {
      period: `${s} ~ ${e}`,
      channel: ch || "전체",
      unit: input.unit,
      ...(shown.length < keys.length && {
        note: `최근 ${shown.length}개 구간만 표시 (전체 ${keys.length}개)`,
      }),
      rows: shown.map((k) => ({
        key: k,
        net_revenue: buckets[k].revenue,
        days_with_data: buckets[k].days.size,
        avg_per_day: Math.round(buckets[k].revenue / buckets[k].days.size),
      })),
    };
  },

  get_product_ranking(input, ctx) {
    const [s, e] = checkRange(input);
    const keep = (r) =>
      !isOversea(r.channel) &&
      (!input.channel || r.channel === input.channel) &&
      matches(r.product_name, input.keyword);
    const by = {};
    const row = (r) =>
      (by[r.product_name || "미분류"] ||= {
        product: r.product_name || "미분류", sold_qty: 0, shipped_qty: 0, returned_qty: 0,
      });
    between(ctx.orders, "order_date", s, e).filter(keep).forEach((r) => {
      if (r.status !== "반품" && r.status !== "취소") row(r).sold_qty += r.qty || 0;
    });
    // 매장 판매는 배송이 아니므로 반품률 분모에서 제외 (대시보드와 동일)
    between(ctx.orders, "ship_date", s, e).filter(keep).forEach((r) => {
      if (ctx.wasShipped(r.status)) row(r).shipped_qty += r.qty || 1;
      if (r.status === "반품") row(r).returned_qty += r.qty || 1;
    });
    let rows = Object.values(by).map((p) => ({
      ...p, return_rate_pct: pct(p.returned_qty, p.shipped_qty),
    }));
    if (input.sort_by === "return_rate") rows = rows.filter((p) => p.shipped_qty >= 10);
    const field = input.sort_by === "return_rate" ? "return_rate_pct" : input.sort_by;
    rows.sort((a, b) => (b[field] || 0) - (a[field] || 0));
    return {
      period: `${s} ~ ${e}`,
      channel: input.channel || "전체",
      product_count: rows.length,
      total_sold_qty: rows.reduce((n, p) => n + p.sold_qty, 0),
      rows: rows.slice(0, clampLimit(input.limit)),
    };
  },

  async get_return_reasons(input, ctx) {
    const [s, e] = checkRange(input);
    const db = await ctx.getSupabase();
    const all = await fetchAll(() =>
      db.from("cs_data").select("product_name,return_reason,channel")
        .gte("date", s).lte("date", e).order("id", { ascending: true }));
    const rows = all.filter((r) => matches(r.product_name, input.keyword));
    const top = (field, n) => {
      const m = {};
      rows.forEach((r) => {
        const k = redact(r[field]).trim().slice(0, 80) || "미기재";
        m[k] = (m[k] || 0) + 1;
      });
      return Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, n)
        .map(([name, count]) => ({ name, count, share_pct: pct(count, rows.length) }));
    };
    return {
      period: `${s} ~ ${e} (접수일)`,
      total: rows.length,
      reasons: top("return_reason", 20),
      products: top("product_name", 15),
    };
  },

  async get_inventory(input, ctx) {
    const db = await ctx.getSupabase();
    const snapshot = await latestSnapshotDate(db);
    if (!snapshot) return { snapshot_date: null, note: "등록된 재고 스냅샷이 없습니다." };
    const raw = await fetchAll(() =>
      db.from("inventory_snapshot").select("*").eq("snapshot_date", snapshot)
        .order("product_name", { ascending: true })
        .order("option_name", { ascending: true }));
    const by = {};
    raw.filter((r) => matches(r.product_name, input.keyword)).forEach((r) => {
      const c = ctx.calcInvRow(r);
      const p = (by[r.product_name] ||= {
        product: r.product_name, stock_qty: 0, stock_value: 0,
        selling_price: 0, supply_price: 0, days_since_last_delivery: Infinity, options: [],
      });
      p.stock_qty += r.current_stock_qty || 0;
      p.stock_value += c.currentInventoryValue;
      p.selling_price = Math.max(p.selling_price, r.selling_price || 0);
      p.supply_price = Math.max(p.supply_price, r.supply_price || 0);
      // 옵션 중 하나라도 최근에 나갔으면 그 날짜가 상품의 마지막 배송
      p.days_since_last_delivery = Math.min(p.days_since_last_delivery, c.noSalesDays);
      p.options.push({ option: r.option_name || "-", stock_qty: r.current_stock_qty || 0 });
    });
    const rows = Object.values(by);
    const sorters = {
      stock_qty: (a, b) => b.stock_qty - a.stock_qty,
      stock_value: (a, b) => b.stock_value - a.stock_value,
      no_sales_days: (a, b) => b.days_since_last_delivery - a.days_since_last_delivery,
      low_stock: (a, b) => a.stock_qty - b.stock_qty,
    };
    const pool = input.sort_by === "no_sales_days" ? rows.filter((p) => p.stock_qty > 0) : rows;
    pool.sort(sorters[input.sort_by]);
    return {
      snapshot_date: snapshot,
      product_count: rows.length,
      total_stock_qty: rows.reduce((n, p) => n + p.stock_qty, 0),
      total_stock_value_at_selling_price: rows.reduce((n, p) => n + p.stock_value, 0),
      rows: pool.slice(0, clampLimit(input.limit)).map(({ options, ...p }) =>
        input.keyword ? { ...p, options: options.slice(0, 30) } : p),
    };
  },

  async get_promotions(input, ctx) {
    const [s, e] = checkRange(input);
    const db = await ctx.getSupabase();
    const { data, error } = await db.from("promotions")
      .select("name,platform,start_date,end_date,memo,content")
      .order("start_date", { ascending: true });
    if (error) throw new Error(`프로모션 조회 실패: ${error.message}`);
    const rows = (data || []).filter((p) => {
      const ps = (p.start_date || "").slice(0, 10);
      const pe = (p.end_date || p.start_date || "").slice(0, 10);
      return ps && ps <= e && pe >= s;
    });
    return {
      period: `${s} ~ ${e}`,
      total: rows.length,
      rows: rows.slice(0, 50).map((p) => ({
        ...p,
        memo: redact(p.memo).slice(0, 400),
        content: redact(p.content).slice(0, 400),
      })),
    };
  },

  async search_cafe24_products({ keyword }) {
    const r = await fetch(`/api/cafe24-sale?keyword=${encodeURIComponent(keyword)}`);
    const j = await r.json();
    if (!j.ok) throw new Error(j.reason || "카페24 조회 실패");
    return {
      total: j.products.length,
      rows: j.products.slice(0, 50).map((p) => ({
        product_no: p.product_no,
        product: p.product_name,
        price: Number(p.price),
        sale_price: p.pc_discount_price == null ? null : Number(p.pc_discount_price),
        mobile_sale_price:
          p.mobile_discount_price == null ? null : Number(p.mobile_discount_price),
        selling: p.selling === "T",
      })),
    };
  },

  // 버튼 표시는 화면(AgentPage)이 tool_use 블록을 보고 처리한다.
  open_commerce_page() {
    return { shown: true };
  },
};

// tool_use 블록들 → tool_result 블록들. 실패해도 결과 하나씩은 반드시 돌려준다.
export function runTools(blocks, ctx) {
  return Promise.all(blocks.map(async (b) => {
    const base = { type: "tool_result", tool_use_id: b.id };
    try {
      const fn = Object.hasOwn(handlers, b.name) ? handlers[b.name] : null;
      if (!fn) throw new Error(`알 수 없는 도구: ${b.name}`);
      return { ...base, content: JSON.stringify(await fn(b.input || {}, ctx)) };
    } catch (err) {
      return { ...base, is_error: true, content: String(err?.message || err) };
    }
  }));
}
