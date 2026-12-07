-- 0464 (7-dic, repaso de pendientes por asesor)
-- 1. kb_search: the style guide («Guía de Comunicación Corporativa»: tone and sample chats, no facts) ranked first for
--    «plazos de envío de compras en la app de Cashea» (#1308, 1413) and Nova traspasó sin ver la sección de Cashea.
--    Its sections stay searchable, 0,35 lower.
-- 2. Deep Cashea sync: every order of the last 15 days (guardian cashea_sync with days), not only the newest 2.500: with
--    the Black Friday volume Cubitt orders from 27-nov to 4-dic were 8 h stale (mirror cross-check, fix 7). ~350 pages at
--    ~0,6 s: runs of 110 s (the gateway cuts at 150 s) every 30 min that resume where the last one stopped → each order
--    of the window is refreshed about every hour.

create or replace function public.kb_search(p_country text, p_brand text, p_query text, p_vertical text default null::text, p_limit integer default 6)
 returns table(id uuid, document_id uuid, document_slug text, document_title text, vertical text, heading text, body_md text, tags text[], audience text, rank real)
 language sql
 stable
 set search_path to ''
as $function$
  with q as (
    select app.es_or_query(p_query) as q_or,
           websearch_to_tsquery('public.es_unaccent'::regconfig, coalesce(p_query, '')) as q_and,
           app.norm_text(coalesce(p_query, '')) as q_norm
  )
  select s.id, d.id, d.slug, d.title, d.vertical, s.heading, s.body_md, s.tags, s.audience,
         (ts_rank_cd(s.search_tsv, q.q_or, 32)
          + case when numnode(q.q_and) > 0 and s.search_tsv @@ q.q_and then 0.5 else 0 end
          + 0.2 * extensions.word_similarity(q.q_norm, app.norm_text(coalesce(s.heading, '')))
          - case when d.slug = 'guia-comunicacion-corporativa' then 0.35 else 0 end)::real as rank
    from q
    join public.kb_sections s on q.q_or is not null and s.search_tsv @@ q.q_or
    join public.kb_documents d on d.id = s.document_id
   where s.status = 'published' and d.status = 'published'
     and (d.country is null or d.country = p_country)
     and (p_brand is null or d.brand is null or d.brand = p_brand)
     and (p_vertical is null or d.vertical is null or d.vertical = p_vertical)
   order by rank desc, d.slug, s.position
   limit greatest(1, least(coalesce(p_limit, 6), 50))
$function$;

select cron.alter_job(
  (select jobid from cron.job where jobname = 'kenex-cashea-sync-deep'),
  schedule := '23,53 * * * *',
  command := $$select public.motor_call('guardian', '{"action":"cashea_sync","pages":3,"days":15,"budget_ms":110000}'::jsonb, 140000)$$
);

-- 3. Who cancelled a Cashea order and why (Gabriel, msg 5042): data.cancellationReason, cancelledBy,
--    canceledAtMilliseconds and originCancellation of the API row (MERCHANT_WEB, USER, CHECKOUT). No buyer data:
--    cancelled_by is kept only for MERCHANT* (store or cashier); for USER Cashea sends the buyer's full name.
alter table public.cashea_orders
  add column if not exists cancelled_by text,
  add column if not exists cancellation_reason text,
  add column if not exists cancelled_at timestamptz,
  add column if not exists cancellation_origin text;
update public.cashea_orders set cancelled_by = null where cancelled_by is not null and coalesce(cancellation_origin, '') !~* '^MERCHANT';
