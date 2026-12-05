-- 0008 · Data triggers: KB versioning + search vectors, catalog search vector, conversation timestamps on message insert.

-- KB section: archive the previous version and bump `version` when content changes.
create or replace function kenex_meta.kb_sections_versioning()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (new.heading, new.body_md, new.tags, new.audience, new.status)
     is distinct from (old.heading, old.body_md, old.tags, old.audience, old.status) then
    insert into public.kb_section_versions
      (section_id, version, heading, body_md, tags, audience, status, edited_by, edited_at, change_note)
    values
      (old.id, old.version, old.heading, old.body_md, old.tags, old.audience, old.status,
       old.updated_by, old.updated_at, old.change_note)
    on conflict (section_id, version) do nothing;
    new.version := old.version + 1;
    if new.change_note is not distinct from old.change_note then
      new.change_note := null;   -- note belonged to the previous version
    end if;
    if new.updated_by is not distinct from old.updated_by and auth.uid() is not null then
      new.updated_by := auth.uid();
    end if;
  end if;
  return new;
end $$;

drop trigger if exists trg_kb_sections_version on public.kb_sections;
create trigger trg_kb_sections_version before update on public.kb_sections
  for each row execute function kenex_meta.kb_sections_versioning();

-- KB section search vector: heading (A), tags (B), body (C); Spanish without accents.
create or replace function kenex_meta.kb_sections_tsv()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.search_tsv :=
       setweight(to_tsvector('public.es_unaccent'::regconfig, coalesce(new.heading, '')), 'A')
    || setweight(to_tsvector('public.es_unaccent'::regconfig, array_to_string(coalesce(new.tags, '{}'), ' ')), 'B')
    || setweight(to_tsvector('public.es_unaccent'::regconfig, coalesce(new.body_md, '')), 'C');
  return new;
end $$;

drop trigger if exists trg_kb_sections_tsv on public.kb_sections;
create trigger trg_kb_sections_tsv before insert or update of heading, tags, body_md on public.kb_sections
  for each row execute function kenex_meta.kb_sections_tsv();

-- Catalog product search vector. Model codes are indexed with and without separators ("GA-2100" -> ga2100).
create or replace function kenex_meta.catalog_products_tsv()
returns trigger
language plpgsql
set search_path = ''
as $$
declare v_codes text;
begin
  v_codes := concat_ws(' ',
    regexp_replace(coalesce(new.family_code, ''), '[^A-Za-z0-9]', '', 'g'),
    regexp_replace(coalesce(new.handle, ''), '[^A-Za-z0-9]', '', 'g'),
    (select string_agg(regexp_replace(w, '[^A-Za-z0-9]', '', 'g'), ' ')
       from regexp_split_to_table(coalesce(new.title, ''), '\s+') w
      where w ~ '[0-9]' and w ~ '[A-Za-z]'));
  new.search_tsv :=
       setweight(to_tsvector('public.es_unaccent'::regconfig, coalesce(new.title, '')), 'A')
    || setweight(to_tsvector('simple'::regconfig, lower(v_codes)), 'A')
    || setweight(to_tsvector('public.es_unaccent'::regconfig,
         concat_ws(' ', new.vendor, new.product_type, new.family_code, array_to_string(coalesce(new.tags, '{}'), ' '))), 'B')
    || setweight(to_tsvector('public.es_unaccent'::regconfig,
         concat_ws(' ', new.search_text, left(coalesce(new.description_text, ''), 4000))), 'C');
  return new;
end $$;

drop trigger if exists trg_catalog_products_tsv on public.catalog_products;
create trigger trg_catalog_products_tsv
  before insert or update of title, handle, vendor, product_type, family_code, tags, search_text, description_text
  on public.catalog_products
  for each row execute function kenex_meta.catalog_products_tsv();

-- Message insert -> conversation timestamps (one UPDATE per message).
--   last_message_at: visible conversation messages (not private notes / events)
--   last_inbound_at: messages from the contact
--   first_reply_at : first public outbound reply by AI or a user
create or replace function kenex_meta.messages_touch_conversation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.is_private or new.kind in ('note','event') then
    return null;
  end if;
  update public.conversations c
     set last_message_at = greatest(coalesce(c.last_message_at, new.created_at), new.created_at),
         last_inbound_at = case when new.direction = 'in' and new.author_type = 'contact'
                                then greatest(coalesce(c.last_inbound_at, new.created_at), new.created_at)
                                else c.last_inbound_at end,
         first_reply_at  = case when c.first_reply_at is null and new.direction = 'out'
                                     and new.author_type in ('ai','user')
                                then new.created_at else c.first_reply_at end
   where c.id = new.conversation_id;
  return null;
end $$;

drop trigger if exists trg_messages_touch_conversation on public.messages;
create trigger trg_messages_touch_conversation after insert on public.messages
  for each row execute function kenex_meta.messages_touch_conversation();
