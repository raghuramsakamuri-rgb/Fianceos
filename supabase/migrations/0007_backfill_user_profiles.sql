-- 0007: create public.users rows for auth accounts that existed before 0001 ran.
--
-- public.users is filled by the on_auth_user_created trigger (0001). Accounts that
-- signed up before the migrations were applied never fired it, so they have no
-- profile row. Every table that references a user (platform_staff, business_members,
-- ...) then fails its foreign key; for a PLATFORM_ADMIN_EMAILS account the dashboard
-- errored on every load while bootstrapping the admin record.
--
-- Same values as handle_new_auth_user(). Idempotent: safe to run more than once.

insert into public.users (id, email, full_name)
select a.id, lower(a.email), nullif(a.raw_user_meta_data ->> 'full_name', '')
from auth.users a
where a.email is not null
  and not exists (select 1 from public.users u where u.id = a.id)
on conflict do nothing;
