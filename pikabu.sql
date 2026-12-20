begin;
create table if not exists public.wo_pk_links(
 profile text primary key references public.wo_players(id),
 player text not null unique, unique(profile,player)
);
create table if not exists public.wo_pk_orders(
 receipt text primary key, profile text not null, player text not null,
 sku text not null check(sku in ('premium','coins500','coins1200','coins3000','coins7000')),
 granted_at timestamptz not null default now(),
 foreign key(profile,player) references public.wo_pk_links(profile,player)
);
create unique index if not exists wo_pk_once on public.wo_pk_orders(profile) where sku='premium';
create index if not exists wo_pk_recent on public.wo_pk_orders(profile,granted_at desc);
alter table public.wo_pk_links enable row level security;
alter table public.wo_pk_orders enable row level security;
revoke all on public.wo_pk_links,public.wo_pk_orders from public,anon,authenticated;
grant select,insert on public.wo_pk_links,public.wo_pk_orders to service_role;
create or replace function public.wo_pikabu(wo_id text,pk_id text,receipt_id text,item text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare qty integer; fresh boolean:=false; balance_total bigint; has_save boolean;
begin
 select save is not null into has_save from public.wo_players where id=wo_id for update;
 if not found or not has_save then return null; end if;
 if exists(select 1 from public.wo_pk_links where (profile=wo_id and player<>pk_id) or (player=pk_id and profile<>wo_id)) then return null; end if;
 if receipt_id is not null then
  qty:=case item when 'premium' then 0 when 'coins500' then 500 when 'coins1200' then 1200 when 'coins3000' then 3000 when 'coins7000' then 7000 end;
  if qty is null then return null; end if;
  insert into public.wo_pk_links values(wo_id,pk_id) on conflict do nothing;
  if not exists(select 1 from public.wo_pk_links where profile=wo_id and player=pk_id) then return null; end if;
  insert into public.wo_pk_orders(receipt,profile,player,sku) values(receipt_id,wo_id,pk_id,item) on conflict do nothing;
  fresh:=found;
  if not fresh and not exists(select 1 from public.wo_pk_orders where receipt=receipt_id and profile=wo_id and player=pk_id and sku=item) then raise exception 'Conflicting receipt'; end if;
  if fresh and qty>0 then
   update public.wo_players set season=jsonb_set(season,'{credit}',to_jsonb(coalesce((season->>'credit')::bigint,0)+qty)), stamp=stamp+1 where id=wo_id;
  end if;
 end if;
 select coalesce((season->>'credit')::bigint,0) into balance_total from public.wo_players where id=wo_id;
 return jsonb_build_object('success',true,'fresh',fresh,'credit',balance_total,
 'premium',exists(select 1 from public.wo_pk_orders where profile=wo_id and sku='premium'),
 'history',coalesce((select jsonb_agg(t order by t.granted_at desc) from
 (select receipt,sku,granted_at from public.wo_pk_orders where profile=wo_id order by granted_at desc limit 30) t),'[]'::jsonb));
end $$;
revoke all on function public.wo_pikabu(text,text,text,text) from public,anon,authenticated;
grant execute on function public.wo_pikabu(text,text,text,text) to service_role;
commit;
