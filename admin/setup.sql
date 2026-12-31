-- 찹쌀 어드민: Supabase 처음 설정.
-- 순서: ① Supabase 에서 프로젝트를 만들어요.
--       ② Authentication > Users 에서 도연 님 로그인 계정을 하나만 만들어요.
--       ③ Authentication > Sign In / Providers 에서 'Allow new users to sign up' 을 꺼요.
--       ④ SQL Editor 에 이 파일 내용을 통째로 붙여 넣고 Run 을 눌러요.
-- 여러 번 실행해도 괜찮아요.

-- 관리자 목록. 여기에 있는 계정만 데이터를 읽고 쓸 수 있어요.
create table if not exists public.admins (
  user_id uuid primary key references auth.users (id) on delete cascade
);
alter table public.admins enable row level security;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;

drop policy if exists "admins read" on public.admins;
create policy "admins read" on public.admins for select to authenticated using (public.is_admin());

-- 어드민 데이터. 표마다 한 줄이 한 건이에요 (id + 내용).
do $$
declare t text;
begin
  foreach t in array array['admin_products', 'admin_settings', 'admin_orders', 'admin_members', 'admin_secrets'] loop
    execute format('create table if not exists public.%I (id text primary key, data jsonb not null, updated_at timestamptz not null default now())', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "admin only" on public.%I', t);
    execute format('create policy "admin only" on public.%I for all to authenticated using (public.is_admin()) with check (public.is_admin())', t);
  end loop;
end $$;

-- 제품 사진을 올리는 곳. 사진은 자사몰에서 보여야 하니 누구나 볼 수 있고, 올리고 지우는 것은 관리자만 해요.
insert into storage.buckets (id, name, public) values ('product-images', 'product-images', true)
on conflict (id) do nothing;

drop policy if exists "admin upload product images" on storage.objects;
create policy "admin upload product images" on storage.objects for insert to authenticated
  with check (bucket_id = 'product-images' and public.is_admin());
drop policy if exists "admin change product images" on storage.objects;
create policy "admin change product images" on storage.objects for update to authenticated
  using (bucket_id = 'product-images' and public.is_admin());
drop policy if exists "admin delete product images" on storage.objects;
create policy "admin delete product images" on storage.objects for delete to authenticated
  using (bucket_id = 'product-images' and public.is_admin());

-- 지금 있는 계정(②에서 만든 도연 님 계정)을 관리자로 등록해요.
insert into public.admins (user_id) select id from auth.users on conflict do nothing;
