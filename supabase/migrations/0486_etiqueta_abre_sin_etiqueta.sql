-- 0486 · Etiquetas que abren lo «sin etiqueta» (corrige 0485): cada etiqueta decide si quien la tiene también ve y recibe
-- las conversaciones del embudo que aún no llevan etiqueta de color. Cashea y Web / WhatsApp sí (Postventa se reparte
-- entre esos dos equipos); Al mayor no (Génesis no debe recibir las ventas normales).
begin;
alter table public.conversation_label_defs add column if not exists sees_unlabeled boolean not null default true;
comment on column public.conversation_label_defs.sees_unlabeled is
  'Quien tiene esta etiqueta en su alcance también ve las conversaciones de su embudo sin etiqueta de color';
update public.conversation_label_defs set sees_unlabeled = false where auto_rule = 'mayor';
CREATE OR REPLACE FUNCTION app.my_scope()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select case
    when (select app.is_platform_admin()) then jsonb_build_object('*', jsonb_build_object('all', true))
    else coalesce((
      select jsonb_object_agg(coalesce(t.country, '*'), jsonb_build_object(
               'perms', t.perms,
               'brands', case when t.brands_all then null else to_jsonb(t.brands) end,
               'verticals', case when t.verticals_all then null else to_jsonb(t.verticals) end,
               'labels', case when t.labels_all then null else to_jsonb(t.labels) end,
               -- 0485: the country's colored labels; a conversation without any of them is «sin etiqueta»
               'label_keys', (select coalesce(jsonb_agg(d.key), '[]'::jsonb) from public.conversation_label_defs d
                               where d.active and (t.country is null or d.country = t.country)),
               -- 0486: does any of the person's labels also open the funnel's unlabeled conversations?
               'label_fallback', coalesce((select bool_or(d.sees_unlabeled) from public.conversation_label_defs d
                                            where d.key = any (t.labels) and (t.country is null or d.country = t.country)), false)))
        from (
          select m.country,
                 (select coalesce(jsonb_object_agg(k, v), '{}'::jsonb)
                    from (select e.key k, jsonb_object_agg(a.key, true) v
                            from public.memberships m2 join public.roles r2 on r2.id = m2.role_id,
                                 jsonb_each(r2.permissions) e, jsonb_each(e.value) a
                           where m2.user_id = auth.uid() and m2.active and m2.country is not distinct from m.country
                             and a.value = 'true'::jsonb
                           group by e.key) p) perms,
                 bool_or(m.brands is null or r.key = 'admin') brands_all,
                 array(select distinct x from public.memberships m3, unnest(m3.brands) x
                        where m3.user_id = auth.uid() and m3.active and m3.country is not distinct from m.country) brands,
                 bool_or(m.verticals is null) verticals_all,
                 array(select distinct x from public.memberships m3, unnest(m3.verticals) x
                        where m3.user_id = auth.uid() and m3.active and m3.country is not distinct from m.country) verticals,
                 bool_or(m.labels is null) labels_all,
                 array(select distinct x from public.memberships m3, unnest(m3.labels) x
                        where m3.user_id = auth.uid() and m3.active and m3.country is not distinct from m.country) labels
            from public.memberships m
            join public.profiles p on p.id = m.user_id and p.active
            left join public.roles r on r.id = m.role_id
           where m.user_id = auth.uid() and m.active
           group by m.country) t), '{}'::jsonb)
  end
$function$;

CREATE OR REPLACE FUNCTION app.conv_ok(p_scope jsonb, p_uid uuid, p_queues uuid[], p_country text, p_brand text, p_vertical text, p_labels text[], p_assignee uuid, p_queue uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
declare s jsonb := app.scope_of(p_scope, p_country);
begin
  if s is null then return false; end if;
  if coalesce((s->>'all')::boolean, false) then return true; end if;
  if not coalesce((s->'perms'->'conversaciones'->>'view')::boolean, false) then return false; end if;
  if p_brand is not null and jsonb_typeof(s->'brands') = 'array' and not (s->'brands') ? p_brand then return false; end if;
  if p_assignee is not null and p_assignee = p_uid then return true; end if;
  if jsonb_typeof(s->'verticals') = 'array' and (p_vertical is null or not (s->'verticals') ? p_vertical) then return false; end if;
  -- 0485: label scope only filters conversations that carry a colored label; without one, the whole funnel team sees it
  if jsonb_typeof(s->'labels') = 'array' and not ((s->'labels') ?| coalesce(p_labels, '{}'))
     and (not coalesce((s->>'label_fallback')::boolean, false)
          or coalesce(s->'label_keys', '[]'::jsonb) ?| coalesce(p_labels, '{}')) then return false; end if;
  return coalesce((s->'perms'->'conversaciones'->>'see_others')::boolean, false)
      or (p_assignee is null and p_queue = any (p_queues));
end $function$;

CREATE OR REPLACE FUNCTION kenex_meta.user_scope_ok(p_user uuid, p_country text, p_brand text, p_vertical text, p_labels text[])
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select 1 from public.memberships m join public.roles r on r.id = m.role_id
     where m.user_id = p_user and m.active and (m.country is null or m.country = p_country)
       and coalesce((r.permissions->'conversaciones'->>'view')::boolean, false)
       and (m.brands is null or r.key = 'admin' or p_brand is null or p_brand = any (m.brands))
       and (m.verticals is null or p_vertical = any (m.verticals))
       and (m.labels is null or m.labels && coalesce(p_labels, '{}')
            or (exists (select 1 from public.conversation_label_defs d
                         where d.country = p_country and d.key = any (m.labels) and d.sees_unlabeled)
                and not exists (select 1 from public.conversation_label_defs d
                                 where d.country = p_country and d.active and d.key = any (coalesce(p_labels, '{}'))))))
$function$;
commit;
