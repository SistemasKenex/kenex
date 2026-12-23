-- 0607 · WhatsApp customers who hide their number (PEN-15885, 23-dic-2026).
-- With a WhatsApp username Meta sends no phone, only a user id («VE.1579…», BSUID). The webhook tried to create the contact
-- with phone «+», the check rejected it and the message never reached the inbox. The identity of these customers is now that
-- user id; wa_user_id keeps it also next to a visible number, so the person stays one contact when the number appears or
-- disappears. Only adds a nullable column and its index: no stored row changes (the webhook fills it as customers write).

begin;
set local lock_timeout = '5s';

alter table public.contact_identities add column if not exists wa_user_id text;
comment on column public.contact_identities.wa_user_id is 'WhatsApp business-scoped user id (BSUID); external_id is the address to answer to';
create index if not exists contact_identities_wa_user_idx on public.contact_identities (channel_account_id, wa_user_id) where wa_user_id is not null;

commit;
