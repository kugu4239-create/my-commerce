-- 상품 코멘트 — 반품 Top 상품명 클릭으로 작성/조회 (2026-08-11)
-- norm_name(정규화 상품명) 키로 저장해 기간/채널과 무관하게 같은 상품을
-- 따라다닌다. 실시간 publication 등록으로 모든 사용자에게 즉시 반영.
-- Supabase 대시보드 > SQL Editor 에 이 파일 전체를 붙여 넣고 1회 실행하세요. (멱등)

create table if not exists public.product_comments (
  id            uuid primary key default gen_random_uuid(),
  product_name  text not null,
  norm_name     text not null,
  comment       text not null,
  author        text not null default '',
  created_at    timestamptz not null default now()
);

create index if not exists product_comments_norm_idx
  on public.product_comments(norm_name);

-- 주문번호 (2026-12-24) — CS 업로드 고객 코멘트의 재업로드 중복 방지 고유 키.
-- 고객 성명(수령자)도 함께 저장해 코멘트 모달에 표시. 기존 테이블에도 안전하게 추가 (멱등)
alter table public.product_comments
  add column if not exists order_no text not null default '';
alter table public.product_comments
  add column if not exists customer_name text not null default '';

-- 이미 쌓인 '고객 CS' 중복 코멘트 정리 (멱등 — 중복 없으면 아무것도 안 지움):
-- 같은 상품(norm_name)+같은 문구(comment)의 고객 CS 코멘트는 1건만 남긴다.
-- 생존 우선순위: 주문번호 있는 행 > 성명 있는 행 > 최신 행 (사용자 요청:
-- 오래된 무기명 문구 대신 이름·주문번호 달린 코멘트가 살아남게).
-- 수기로 작성한 코멘트(author<>'고객 CS')는 건드리지 않는다.
delete from public.product_comments
where author = '고객 CS'
  and id not in (
    select distinct on (norm_name, comment) id
    from public.product_comments
    where author = '고객 CS'
    order by norm_name, comment,
      (order_no <> '') desc, (customer_name <> '') desc, created_at desc
  );

-- RLS: 앱은 anon 키로 접근 — 읽기·쓰기·삭제 모두 허용 (팀 내부 도구)
alter table public.product_comments enable row level security;

drop policy if exists "product_comments_all" on public.product_comments;
create policy "product_comments_all"
  on public.product_comments for all
  using (true)
  with check (true);

-- 실시간 반영(모든 사용자 즉시 공유) — supabase_realtime publication 등록
do $$ begin
  alter publication supabase_realtime add table public.product_comments;
exception when duplicate_object then null; end $$;
