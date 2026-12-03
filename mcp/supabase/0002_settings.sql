-- Extension settings (subjects, pins, shortcuts ...) per account, so every device looks the same.
-- One JSON object; the newer `settings_updated` (ms) wins. Apply manually in the SQL editor after 0001 (applied 2026-12-03).

alter table private.accounts add column if not exists settings jsonb;
alter table private.accounts add column if not exists settings_updated bigint not null default 0;

-- Stores p_settings if it is newer than the stored copy, returns the stored copy either way.
create or replace function public.api_settings_sync(p_secret text, p_id uuid, p_settings jsonb, p_updated bigint)
returns table (settings jsonb, updated bigint)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
begin
  perform private.check_secret(p_secret);
  if p_settings is not null and (jsonb_typeof(p_settings) <> 'object' or length(p_settings::text) > 20000) then
    raise exception 'bad_settings' using errcode = '22023';
  end if;
  update private.accounts a set settings = p_settings, settings_updated = p_updated
    where a.id = p_id and p_settings is not null and p_updated > a.settings_updated;
  return query select a.settings, a.settings_updated from private.accounts a where a.id = p_id;
end $$;

revoke all on function public.api_settings_sync(text, uuid, jsonb, bigint) from public, authenticated;
grant execute on function public.api_settings_sync(text, uuid, jsonb, bigint) to anon, service_role;
