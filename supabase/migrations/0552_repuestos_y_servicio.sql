-- 0552 · Casio parts and repairs reach the service team (Kenex, PEN-15676, 10-dic-2026). Customers asking for a strap,
-- battery, case, adjustment or repair (often with only a photo) stayed in «Casio · Ventas» with generic reasons, or with
-- Nova trying to sell a new watch, until someone moved them to Gilbert by hand. Nova now hands them off with reason
-- repuesto_o_servicio and intent garantia.servicio (vertical garantías → the «Garantías» queue, where Gilbert covers
-- Casio). The intent also puts the automatic label «Repuestos y servicio» on the conversation.
begin;

alter table public.conversation_label_defs drop constraint conversation_label_defs_auto_rule_check;
alter table public.conversation_label_defs add constraint conversation_label_defs_auto_rule_check
  check (auto_rule = any (array['cashea','web','odoo','mayor','servicio']));

insert into public.conversation_label_defs (country, key, name, color, active, position, auto_rule, description, sees_unlabeled)
select c.country, 'servicio', 'Repuestos y servicio', 'teal', true, c.pos + 1, 'servicio',
       'Correas, pilas, carcasas, ajustes y reparaciones que no están en el catálogo. Las atiende el equipo de servicio técnico.', true
  from (select country, max(position) pos from public.conversation_label_defs group by country) c
 where not exists (select 1 from public.conversation_label_defs d where d.country = c.country and d.auto_rule = 'servicio');

-- one place maps an intent of Nova to its automatic label
create or replace function kenex_meta.trg_intent_label() returns trigger language plpgsql security definer set search_path = '' as $$
declare v_rule text; v_key text;
begin
  v_rule := case new.intent when 'ventas.mayor' then 'mayor' when 'garantia.servicio' then 'servicio' end;
  if v_rule is not null and new.intent is distinct from old.intent then
    select d.key into v_key from public.conversation_label_defs d where d.country = new.country and d.auto_rule = v_rule and d.active limit 1;
    if v_key is not null and not (v_key = any (coalesce(new.labels, '{}'))) then
      new.labels := array_append(coalesce(new.labels, '{}'), v_key);
    end if;
  end if;
  return new;
end $$;
revoke all on function kenex_meta.trg_intent_label() from public, anon, authenticated;

commit;
