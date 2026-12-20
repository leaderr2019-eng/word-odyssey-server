-- Word Odyssey 0.12.0. Apply after pikabu.sql from 0.11.0.
begin;
create or replace function public.wo_pk_identity(
 pk_id text, act text, wo_id text, display_name text, portrait text,
 credential_hash text, initial_save jsonb
) returns text language plpgsql security invoker set search_path='' as $$
declare linked text;
begin
 if pk_id is null or length(pk_id) not between 1 and 256 then raise exception 'Missing identity'; end if;
 perform pg_advisory_xact_lock(hashtextextended(pk_id,311));
 select profile into linked from public.wo_pk_links where player=pk_id;
 if act='lookup' then return linked; end if;
 if linked is not null then
  if act='link' and wo_id=linked then return linked; end if;
  return null;
 end if;
 if act='create' then
  if length(trim(display_name)) not between 2 and 24 or portrait not in ('🌿','🦊','🦋','🦉')
    or initial_save is null or jsonb_typeof(initial_save)<>'object' then raise exception 'Invalid profile'; end if;
  insert into public.wo_players(id,token_hash,name,avatar,week,revision,save,season)
   values(wo_id,credential_hash,display_name,portrait,
   to_char(date_trunc('week',now() at time zone 'UTC'),'YYYY-MM-DD'),1,initial_save,
   jsonb_build_object('active',to_char(now() at time zone 'UTC','YYYY-MM-DD'),'max',(initial_save->>'level')::integer));
 elsif act='link' then
  perform 1 from public.wo_players where id=wo_id for update;
  if not found or exists(select 1 from public.wo_pk_links where profile=wo_id) then return null; end if;
 else raise exception 'Unknown operation'; end if;
 insert into public.wo_pk_links(profile,player) values(wo_id,pk_id);
 return wo_id;
end $$;
revoke all on function public.wo_pk_identity(text,text,text,text,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.wo_pk_identity(text,text,text,text,text,text,jsonb) to service_role;
commit;
