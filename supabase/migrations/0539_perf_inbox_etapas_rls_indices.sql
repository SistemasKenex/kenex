-- 0539 · Rendimiento Inbox y Etapas:
-- 1) Reescribe app.my_scope() y app.countries_see_all() en un solo pase (evita 6 subconsultas por llamada).
-- 2) Agrega app.can_see_contact_with / app.can_see_conversation_with y actualiza políticas RLS para evaluar
--    my_scope(), auth.uid() y my_queue_ids() UNA SOLA VEZ por consulta (InitPlan) en lugar de por cada fila.
-- 3) Optimiza public.cards_cashea (evalúa scope una vez en CTE) y añade «todo» a public.admin_inbox_counts
--    (elimina la segunda consulta secuencial de «Por responder»).
-- 4) Agrega RPC public.admin_stage_board_cards (SECURITY INVOKER) para traer las tarjetas iniciales de todas
--    las columnas de Etapas en una sola consulta en lugar de 6-8 viajes separados.
-- 5) Corrige el índice de public.messages a (conversation_id, created_at DESC, id DESC) para evitar sort en
--    memoria y elimina el índice GIN duplicado conversations_labels_gin.
-- Gabriel, 10-dic-2026.

begin;

-- ---------- 1) app.my_scope() y app.countries_see_all() optimizados ----------
CREATE OR REPLACE FUNCTION app.my_scope()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with me as materialized (
    select p.id, p.is_platform_admin
      from public.profiles p
     where p.id = auth.uid() and p.active
  ),
  mems as materialized (
    select m.country, m.role, m.brands, m.verticals, m.labels, r.key as role_key, r.permissions
      from public.memberships m
      join me on me.id = m.user_id
      left join public.roles r on r.id = m.role_id
     where m.active
  ),
  is_pa as (
    select exists (select 1 from me where is_platform_admin)
        or exists (select 1 from mems where role = 'admin' and country is null) as yes
  ),
  by_country as (
    select
      m.country,
      bool_or(m.brands is null or m.role_key = 'admin') as brands_all,
      bool_or(m.verticals is null) as verticals_all,
      bool_or(m.labels is null) as labels_all
    from mems m
    group by m.country
  ),
  perms_by_country as (
    select country, coalesce(jsonb_object_agg(mod, acts), '{}'::jsonb) as perms
    from (
      select m.country, e.key as mod, jsonb_object_agg(a.key, true) as acts
      from mems m,
           jsonb_each(coalesce(m.permissions, '{}'::jsonb)) e,
           jsonb_each(e.value) a
      where a.value = 'true'::jsonb
      group by m.country, e.key
    ) p
    group by country
  ),
  arrs as (
    select
      bc.country,
      case when bc.brands_all then null else (
        select coalesce(to_jsonb(array_agg(distinct x)), '[]'::jsonb)
        from mems m, unnest(m.brands) x
        where m.country is not distinct from bc.country
      ) end as brands,
      case when bc.verticals_all then null else (
        select coalesce(to_jsonb(array_agg(distinct x)), '[]'::jsonb)
        from mems m, unnest(m.verticals) x
        where m.country is not distinct from bc.country
      ) end as verticals,
      case when bc.labels_all then null else (
        select array_agg(distinct x)
        from mems m, unnest(m.labels) x
        where m.country is not distinct from bc.country
      ) end as labels_arr
    from by_country bc
  )
  select case
    when (select yes from is_pa) then jsonb_build_object('*', jsonb_build_object('all', true))
    else coalesce((
      select jsonb_object_agg(
        coalesce(bc.country, '*'),
        jsonb_build_object(
          'perms', coalesce(pc.perms, '{}'::jsonb),
          'brands', a.brands,
          'verticals', a.verticals,
          'labels', case when bc.labels_all then null else to_jsonb(coalesce(a.labels_arr, '{}'::text[])) end,
          'label_keys', coalesce((
            select jsonb_agg(d.key) from public.conversation_label_defs d
             where d.active and (bc.country is null or d.country = bc.country)
          ), '[]'::jsonb),
          'label_fallback', coalesce((
            select bool_or(d.sees_unlabeled) from public.conversation_label_defs d
             where a.labels_arr is not null and d.key = any(a.labels_arr) and (bc.country is null or d.country = bc.country)
          ), false)
        )
      )
      from by_country bc
      left join perms_by_country pc on pc.country is not distinct from bc.country
      left join arrs a on a.country is not distinct from bc.country
    ), '{}'::jsonb)
  end
$function$;

CREATE OR REPLACE FUNCTION app.countries_see_all()
 RETURNS text[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with sc as materialized (select app.my_scope() as v)
  select coalesce(array_agg(c.code), '{}')
    from public.countries c, sc
   cross join lateral (select app.scope_of(sc.v, c.code) s) x
   where coalesce((x.s->>'all')::boolean, false)
      or (coalesce((x.s->'perms'->'conversaciones'->>'see_others')::boolean, false)
          and jsonb_typeof(x.s->'brands') is distinct from 'array'
          and jsonb_typeof(x.s->'verticals') is distinct from 'array'
          and jsonb_typeof(x.s->'labels') is distinct from 'array')
$function$;

-- ---------- 2) Helpers con scope/queues precalculados (InitPlan en RLS) ----------
CREATE OR REPLACE FUNCTION app.can_see_conversation_with(
  p_scope jsonb,
  p_uid uuid,
  p_queues uuid[],
  p_conversation_id uuid
) RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce((
    select app.conv_ok(p_scope, p_uid, p_queues, c.country, c.brand, c.vertical, c.labels, c.assignee_user_id, c.queue_id)
      from public.conversations c
     where c.id = p_conversation_id
  ), false)
$function$;

CREATE OR REPLACE FUNCTION app.can_see_contact_with(
  p_scope jsonb,
  p_uid uuid,
  p_queues uuid[],
  p_contact_id uuid,
  p_country text DEFAULT NULL
) RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce((
    select coalesce((app.scope_of(p_scope, x.k_country)->>'all')::boolean, false)
        or (
          app.scope_can(p_scope, x.k_country, 'contactos', 'view')
          and exists (
            select 1
              from public.conversations c
             where c.contact_id = p_contact_id
               and app.conv_ok(p_scope, p_uid, p_queues, c.country, c.brand, c.vertical, c.labels, c.assignee_user_id, c.queue_id)
          )
        )
      from (
        select coalesce(p_country, (select k.country from public.contacts k where k.id = p_contact_id)) as k_country
      ) x
     where x.k_country is not null
  ), false)
$function$;

-- Mantener versiones de 1 argumento 100% compatibles (realtime.messages, ai_runs, etc.)
CREATE OR REPLACE FUNCTION app.can_see_conversation(p_conversation_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select app.can_see_conversation_with(app.my_scope(), auth.uid(), app.my_queue_ids(), p_conversation_id)
$function$;

CREATE OR REPLACE FUNCTION app.can_see_contact(p_contact_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select app.can_see_contact_with(app.my_scope(), auth.uid(), app.my_queue_ids(), p_contact_id, null)
$function$;

grant execute on function app.can_see_conversation_with(jsonb, uuid, uuid[], uuid) to authenticated;
grant execute on function app.can_see_contact_with(jsonb, uuid, uuid[], uuid, text) to authenticated;

-- Políticas RLS de las tablas críticas de Inbox y Etapas usando InitPlan para scope/uid/queues
ALTER POLICY contacts_select ON public.contacts
  USING (
    (country = ANY ((SELECT app.countries_see_all())::text[]))
    OR app.can_see_contact_with((SELECT app.my_scope()), (SELECT auth.uid()), (SELECT app.my_queue_ids()), id, country)
  );

ALTER POLICY contacts_update ON public.contacts
  USING (
    (country = ANY ((SELECT app.countries_see_all())::text[]))
    OR app.can_see_contact_with((SELECT app.my_scope()), (SELECT auth.uid()), (SELECT app.my_queue_ids()), id, country)
  );

ALTER POLICY contact_identities_select ON public.contact_identities
  USING (
    app.can_see_contact_with((SELECT app.my_scope()), (SELECT auth.uid()), (SELECT app.my_queue_ids()), contact_id, null)
  );

ALTER POLICY contact_memory_select ON public.contact_memory
  USING (
    (country = ANY ((SELECT app.countries_see_all())::text[]))
    OR app.can_see_contact_with((SELECT app.my_scope()), (SELECT auth.uid()), (SELECT app.my_queue_ids()), contact_id, country)
  );

ALTER POLICY contact_memory_update ON public.contact_memory
  USING (
    (country = ANY ((SELECT app.countries_see_all())::text[]))
    OR app.can_see_contact_with((SELECT app.my_scope()), (SELECT auth.uid()), (SELECT app.my_queue_ids()), contact_id, country)
  );

ALTER POLICY messages_select ON public.messages
  USING (
    (country = ANY ((SELECT app.countries_see_all())::text[]))
    OR app.can_see_conversation_with((SELECT app.my_scope()), (SELECT auth.uid()), (SELECT app.my_queue_ids()), conversation_id)
  );

ALTER POLICY messages_insert ON public.messages
  WITH CHECK (
    (author_type = 'user'::text)
    AND (author_id = (SELECT auth.uid()))
    AND (direction = 'out'::text)
    AND (SELECT app.can(messages.country, 'conversaciones'::text, 'edit'::text))
    AND (
      (country = ANY ((SELECT app.countries_see_all())::text[]))
      OR app.can_see_conversation_with((SELECT app.my_scope()), (SELECT auth.uid()), (SELECT app.my_queue_ids()), conversation_id)
    )
  );

ALTER POLICY media_select ON public.media
  USING (
    (country = ANY ((SELECT app.countries_see_all())::text[]))
    OR app.can_see_conversation_with((SELECT app.my_scope()), (SELECT auth.uid()), (SELECT app.my_queue_ids()), conversation_id)
  );

ALTER POLICY handoffs_select ON public.handoffs
  USING (
    (country = ANY ((SELECT app.countries_see_all())::text[]))
    OR app.can_see_conversation_with((SELECT app.my_scope()), (SELECT auth.uid()), (SELECT app.my_queue_ids()), conversation_id)
  );

ALTER POLICY handoffs_update ON public.handoffs
  USING (
    (country = ANY ((SELECT app.countries_see_all())::text[]))
    OR app.can_see_conversation_with((SELECT app.my_scope()), (SELECT auth.uid()), (SELECT app.my_queue_ids()), conversation_id)
  )
  WITH CHECK (
    (country = ANY ((SELECT app.countries_see_all())::text[]))
    OR app.can_see_conversation_with((SELECT app.my_scope()), (SELECT auth.uid()), (SELECT app.my_queue_ids()), conversation_id)
  );

ALTER POLICY stage_events_select ON public.stage_events
  USING (
    (country = ANY ((SELECT app.countries_see_all())::text[]))
    OR app.can_see_conversation_with((SELECT app.my_scope()), (SELECT auth.uid()), (SELECT app.my_queue_ids()), conversation_id)
  );

ALTER POLICY conversation_orders_select ON public.conversation_orders
  USING (
    app.can_see_conversation_with((SELECT app.my_scope()), (SELECT auth.uid()), (SELECT app.my_queue_ids()), conversation_id)
  );

ALTER POLICY conversation_followups_read ON public.conversation_followups
  USING (
    app.can_see_conversation_with((SELECT app.my_scope()), (SELECT auth.uid()), (SELECT app.my_queue_ids()), conversation_id)
  );

ALTER POLICY conversation_cart_items_select ON public.conversation_cart_items
  USING (
    app.can_see_conversation_with((SELECT app.my_scope()), (SELECT auth.uid()), (SELECT app.my_queue_ids()), conversation_id)
  );

ALTER POLICY conversation_channels_select ON public.conversation_channels
  USING (
    app.can_see_conversation_with((SELECT app.my_scope()), (SELECT auth.uid()), (SELECT app.my_queue_ids()), conversation_id)
  );

-- ---------- 3) cards_cashea y admin_inbox_counts (incluye «todo» en un solo viaje) ----------
CREATE OR REPLACE FUNCTION public.cards_cashea(p_ids uuid[])
 RETURNS TABLE(conversation_id uuid, order_id bigint, status text, delivery_status text, cancellation_origin text, synced_at timestamp with time zone, odoo_ref text, odoo_state text, orders integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with sc as materialized (
    select app.my_scope() as scope, auth.uid() as uid, app.my_queue_ids() as queues
  ),
  ids as (
    select c.id, c.order_refs
      from public.conversations c, sc
     where c.id = any (p_ids[1:300])
       and app.conv_ok(sc.scope, sc.uid, sc.queues, c.country, c.brand, c.vertical, c.labels, c.assignee_user_id, c.queue_id)
  ),
  refs as (
    select i.id cid, upper(trim(r)) ref from ids i, unnest(coalesce(i.order_refs, '{}')) r
    union
    select co.conversation_id, upper(trim(co.ref)) from public.conversation_orders co join ids i on i.id = co.conversation_id
  ),
  cand as (
    select distinct r.cid,
           coalesce(m.cashea_order_id, case when r.ref ~ '^[0-9]{6,12}$' then r.ref::bigint end) oid
      from refs r left join public.order_cashea_map m on m.ref = r.ref
  ),
  hit as (
    select c.cid, o.*, count(*) over (partition by c.cid) n
      from cand c join public.cashea_orders o on o.order_id = c.oid
  )
  select distinct on (h.cid)
         h.cid, h.order_id, h.status, h.delivery_status, h.cancellation_origin, h.synced_at,
         od.ref, od.odoo_state, h.n::int
    from hit h
    left join lateral (
      select m.ref, m.odoo_state
        from public.order_cashea_map m
       where m.cashea_order_id = h.order_id
       order by (m.odoo_state = 'cancel'), m.checked_at desc
       limit 1
    ) od on true
   order by h.cid, (h.status in ('OPEN', 'IN_PROGRESS')) desc, h.created_at desc;
$function$;

DROP FUNCTION IF EXISTS public.admin_inbox_counts(text, text, text, text, uuid, uuid, text);
CREATE OR REPLACE FUNCTION public.admin_inbox_counts(
  p_country text,
  p_brand text DEFAULT NULL::text,
  p_channel text DEFAULT NULL::text,
  p_vertical text DEFAULT NULL::text,
  p_stage_id uuid DEFAULT NULL::uuid,
  p_assignee uuid DEFAULT NULL::uuid,
  p_label text DEFAULT NULL::text
)
 RETURNS TABLE(mine bigint, unassigned bigint, ai bigint, waiting bigint, "all" bigint, todo bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with me as (select auth.uid() as uid)
  select
    count(*) filter (where c.assignee_user_id = me.uid)                                      as mine,
    count(*) filter (where c.assignee_user_id is null and c.handled_by = 'human')            as unassigned,
    count(*) filter (where c.handled_by = 'ai')                                              as ai,
    count(*) filter (where c.awaiting_advisor)                                               as waiting,
    count(*)                                                                                 as "all",
    count(*) filter (where c.assignee_user_id = me.uid and c.awaiting_advisor)               as todo
  from public.conversations c, me
  where c.country = p_country
    and c.status in ('open', 'pending')
    and (p_brand    is null or c.brand            = p_brand)
    and (p_channel  is null or c.channel_kind     = p_channel)
    and (p_vertical is null or c.vertical         = p_vertical)
    and (p_stage_id is null or c.stage_id         = p_stage_id)
    and (p_assignee is null or c.assignee_user_id = p_assignee)
    and (p_label    is null or c.labels @> array[p_label]);
$function$;

revoke all on function public.admin_inbox_counts(text, text, text, text, uuid, uuid, text) from public, anon;
grant execute on function public.admin_inbox_counts(text, text, text, text, uuid, uuid, text) to authenticated;

-- ---------- 4) admin_stage_counts (con auth.uid() cacheado) + admin_stage_board_cards en bloque ----------
CREATE OR REPLACE FUNCTION public.admin_stage_counts(
  p_country text,
  p_brand text DEFAULT NULL::text,
  p_vertical text DEFAULT NULL::text,
  p_owner text DEFAULT NULL::text,
  p_label text DEFAULT NULL::text
)
 RETURNS TABLE(stage_id uuid, open_count bigint, ai_count bigint, oldest_entered_at timestamp with time zone, waiting_count bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with st as materialized (
    select s.id, s.kind
      from public.pipeline_stages s
      join public.pipelines p on p.id = s.pipeline_id
     where p.country = p_country
       and p.active
       and s.active
       and (p_vertical is null or p.vertical = p_vertical)
  )
  select c.stage_id,
         count(*)                                       as open_count,
         count(*) filter (where c.handled_by = 'ai')    as ai_count,
         min(c.stage_entered_at)                        as oldest_entered_at,
         count(*) filter (where c.awaiting_advisor)     as waiting_count
  from public.conversations c
  join st s on s.id = c.stage_id
  where c.country = p_country
    and (p_brand    is null or c.brand = p_brand)
    and (p_label    is null or c.labels @> array[p_label])
    and (
      p_owner is null
      or (p_owner = 'mine'       and c.assignee_user_id = (select auth.uid()))
      or (p_owner = 'unassigned' and c.assignee_user_id is null and c.handled_by = 'human')
      or (p_owner = 'ai'         and c.handled_by = 'ai')
      or (p_owner not in ('mine', 'unassigned', 'ai') and c.assignee_user_id::text = p_owner)
    )
    and (
      (s.kind = 'open' and c.status <> 'resolved')
      or (s.kind <> 'open' and c.stage_entered_at >= now() - interval '30 days')
    )
  group by c.stage_id;
$function$;

CREATE OR REPLACE FUNCTION public.admin_stage_board_cards(
  p_country text,
  p_brand text DEFAULT NULL::text,
  p_vertical text DEFAULT NULL::text,
  p_owner text DEFAULT NULL::text,
  p_label text DEFAULT NULL::text,
  p_per_stage integer DEFAULT 8
)
 RETURNS TABLE(stage_id uuid, conv jsonb)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with st as materialized (
    select s.id, s.kind
      from public.pipeline_stages s
      join public.pipelines p on p.id = s.pipeline_id
     where p.country = p_country
       and p.active
       and s.active
       and (p_vertical is null or p.vertical = p_vertical)
  ),
  picked as materialized (
    select s.id as st_id, c.*
      from st s
      cross join lateral (
        select c.*
          from public.conversations c
         where c.country = p_country
           and c.stage_id = s.id
           and (p_brand is null or c.brand = p_brand)
           and (p_label is null or c.labels @> array[p_label])
           and (
             p_owner is null
             or (p_owner = 'mine'       and c.assignee_user_id = (select auth.uid()))
             or (p_owner = 'unassigned' and c.assignee_user_id is null and c.handled_by = 'human')
             or (p_owner = 'ai'         and c.handled_by = 'ai')
             or (p_owner not in ('mine', 'unassigned', 'ai') and c.assignee_user_id::text = p_owner)
           )
           and (
             (s.kind = 'open' and c.status <> 'resolved')
             or (s.kind <> 'open' and c.stage_entered_at >= now() - interval '30 days')
           )
         order by c.stage_entered_at asc nulls last, c.id asc
         limit greatest(1, least(coalesce(p_per_stage, 8), 30))
      ) c
  )
  select r.st_id as stage_id,
         to_jsonb(r.*) - 'st_id'
         || jsonb_build_object(
              'contact',
              case when k.id is not null
                   then jsonb_build_object('id', k.id, 'name', k.name, 'phone_e164', k.phone_e164)
                   else null end
            ) as conv
    from picked r
    left join public.contacts k on k.id = r.contact_id
   order by r.st_id, r.stage_entered_at asc nulls last, r.id asc;
$function$;

revoke all on function public.admin_stage_board_cards(text, text, text, text, text, integer) from public, anon;
grant execute on function public.admin_stage_board_cards(text, text, text, text, text, integer) to authenticated;

-- ---------- 5) Índices: orden exacto en messages, etapa+fecha en conversations y borrado de GIN duplicado ----------
CREATE INDEX IF NOT EXISTS messages_conv_created_desc_idx
  ON public.messages USING btree (conversation_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS conv_stage_entered_id_idx
  ON public.conversations USING btree (stage_id, stage_entered_at ASC NULLS LAST, id ASC);

DROP INDEX IF EXISTS public.messages_conv_created_idx;
DROP INDEX IF EXISTS public.conversations_labels_gin;

commit;
