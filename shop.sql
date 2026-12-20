-- Apply once to a Word Odyssey 0.9.1 database. Keep old orders for reconciliation.
begin;
create table if not exists public.wo_shop_orders (
 id bigint generated always as identity (start with 100001 maxvalue 2147483647) primary key,
 player_id text not null references public.wo_players(id),
 mode text not null check(mode in ('test','live')),
 sku text not null check(sku in ('premium','coins500','coins1200','coins3000','coins7000')),
 rub integer not null check(rub between 1 and 100000),
 coins integer not null check(coins between 0 and 1000000 and ((sku='premium')=(coins=0))),
 nonce text unique not null check(nonce ~ '^[0-9a-f]{32}$'),
 created_at timestamptz not null default now(), paid_at timestamptz
);
create index if not exists wo_shop_recent on public.wo_shop_orders(player_id,mode,id desc);
create unique index if not exists wo_shop_pending on public.wo_shop_orders(player_id,mode,sku) where paid_at is null;
create unique index if not exists wo_shop_premium on public.wo_shop_orders(player_id,mode) where sku='premium';
alter table public.wo_shop_orders enable row level security;
revoke all on public.wo_shop_orders from public,anon,authenticated;
grant select,insert,update on public.wo_shop_orders to service_role;
grant usage,select on sequence public.wo_shop_orders_id_seq to service_role;
create or replace function public.wo_shop_settle(invoice bigint, amount_rub integer, shop_mode text, tag text)
returns boolean language plpgsql security invoker set search_path='' as $$
declare receipt public.wo_shop_orders%rowtype;
begin
 select * into receipt from public.wo_shop_orders
 where id=invoice and rub=amount_rub and mode=shop_mode and nonce=tag for update;
 if not found then return false; end if;
 if receipt.paid_at is not null then return true; end if;
 update public.wo_players set
 season=coalesce(season,'{}'::jsonb) || case when receipt.sku='premium'
  then jsonb_build_object('premium',true)
  else jsonb_build_object('credit',coalesce((season->>'credit')::bigint,0)+receipt.coins) end,
 stamp=stamp+1 where id=receipt.player_id;
 if not found then raise exception 'Missing player'; end if;
 update public.wo_shop_orders set paid_at=now() where id=invoice;
 return true;
end $$;
revoke all on function public.wo_shop_settle(bigint,integer,text,text) from public,anon,authenticated;
grant execute on function public.wo_shop_settle(bigint,integer,text,text) to service_role;
commit;
