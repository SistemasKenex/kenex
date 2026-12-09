-- 0499: transfer list = everyone of the conversation's brand, not only people whose funnel/labels cover it.
-- Before: Zulay (Pedidos · Cashea) did not see Gianfranco (Ventas) and vice versa (Gabriel, 9-dic).
CREATE OR REPLACE FUNCTION public.conversation_transfer_targets(p_conversation_id uuid)
 RETURNS TABLE(user_id uuid, full_name text, role text, online boolean, absent boolean, open_count integer, is_current boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := auth.uid();
  c public.conversations%rowtype;
  v_test boolean;
begin
  select * into c from public.conversations where id = p_conversation_id;
  if not found then raise exception 'conversation % not found', p_conversation_id using errcode = 'no_data_found'; end if;
  if not ((app.is_platform_admin() or app.can(c.country, 'conversaciones', 'assign')
           or coalesce(v_uid is not null and c.assignee_user_id = v_uid, false))
          and app.brand_ok(c.country, c.brand)) then
    raise exception 'not allowed' using errcode = 'insufficient_privilege';
  end if;
  select coalesce(p.email ilike '%@kenex.test', false) into v_test from public.profiles p where p.id = v_uid;
  return query
  select p.id,
         coalesce(nullif(btrim(p.full_name), ''), split_part(p.email, '@', 1)),
         (select m.role from public.memberships m
           where m.user_id = p.id and m.active and m.role in ('agent','supervisor','admin') and (m.country = c.country or m.country is null)
           order by (m.country is null), array_position(array['agent','supervisor','admin'], m.role) limit 1),
         coalesce(up.status = 'online' and up.last_seen_at > now() - interval '3 minutes', false),
         exists (select 1 from public.absences a where a.user_id = p.id and now() >= a.starts_at and now() < a.ends_at),
         (select count(*) from public.conversations cv where cv.assignee_user_id = p.id and cv.status in ('open','pending'))::int,
         p.id is not distinct from c.assignee_user_id
    from public.profiles p
    left join public.user_presence up on up.user_id = p.id
   where p.active
     and exists (select 1 from public.memberships m
                  where m.user_id = p.id and m.active and m.role in ('agent','supervisor','admin')
                    and (m.country = c.country or m.country is null))
     and (coalesce(v_test, false) or not coalesce(p.email ilike '%@kenex.test', false) or p.id = c.assignee_user_id)
     -- 0499: the whole team of the conversation's brand (any funnel or label): the assignee always sees it (conv_ok),
     -- so an advisor of Pedidos can pass a sale to Ventas and back. Brand stays a hard limit (reassign_conversation).
     and (c.brand is null or kenex_meta.user_brands(p.id, c.country) is null or c.brand = any (kenex_meta.user_brands(p.id, c.country))
          or p.id = c.assignee_user_id)
   order by 2;
end $function$;
