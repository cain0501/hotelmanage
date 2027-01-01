-- Customer account tiers:
--   vip  = existing customer accounts, can query hotel award (points) offers
--   user = ordinary customer, no award/points offers
--
-- Only the three-value role whitelist changes. Admin authorization, account
-- approval, feature permissions and the default for newly registered users
-- (ordinary, no points) remain unchanged.
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles
  add constraint profiles_role_check check (role in ('admin', 'vip', 'user'));

-- The migration runs once, so accounts that were ordinary customers before
-- this release become VIP. Accounts created after this release keep the
-- profiles.role default ('user') unless an administrator explicitly chooses
-- VIP in the account form.
update public.profiles
set role = 'vip', updated_at = now()
where role = 'user';
