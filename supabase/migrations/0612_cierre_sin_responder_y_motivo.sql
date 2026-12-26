-- 0612 · Cerrar sin haber respondido y motivo de pérdida (Gabriel, 26-dic-2026).
-- 1. Si el último mensaje es del cliente y nadie le respondió, al cerrar la pantalla pregunta «¿seguro que deseas cerrar?»
--    (close_check). No pregunta por un «gracias», una despedida, un sticker o la nota de la encuesta, ni cuando Nova ya lo
--    leyó y decidió no contestar (0568). Los avisos automáticos (asesor asignado, fuera de horario) no son una respuesta.
--    Si el asesor dice que no hace falta responder, queda anotado en la conversación (confirm_no_reply) y no se vuelve a
--    preguntar por ese mensaje. Es una confirmación, no un bloqueo: los cierres automáticos no cambian.
-- 2. «Perdida» exige el motivo cuando la mueve una persona. «Otro» lleva comentario («Otro: …»): en los reportes suma como «Otro».

-- A message that needs no reply: only courtesy words, emojis or a sticker. Anything else (a question, a bare greeting,
-- «sí», an unknown word) needs one: when in doubt, ask the advisor.
create or replace function kenex_meta.is_courtesy(p_body text)
returns boolean language sql immutable set search_path = '' as $function$
  with t as (
    select btrim(regexp_replace(regexp_replace(translate(lower(coalesce(p_body, '')), 'áéíóúüñ', 'aeiouun'), '\[sticker\]', ' ', 'g'), '[^a-z0-9?¿]+', ' ', 'g')) as b)
  select case
    when btrim(coalesce(p_body, '')) = '' then false          -- a file without text
    when b ~ '[?¿]' then false
    when b = '' then true                                     -- emojis, a sticker, punctuation
    else
      not exists (select 1 from regexp_split_to_table(b, ' ') w
        where w !~ '^(gra+c+i+a+s*|grax|thanks|ok+|ok+[aeiy]+s*|oki+s*|okis+|vale+|perfecto|listo|excelente|excelentes|entendido|entiendo|chevere|buenisimo|fino|genial|igual|igualmente|feliz|felices|navidad|fiestas|ano|nuevo|bendiciones|saludos|amable|amables|atento|atentos|atencion|servicio|informacion|info|ayuda|apoyo|recibido|dale|claro|muy|muchas|muchisimas|mil|bueno|buena|buen|bien|esta|de|acuerdo|a|e|y|por|para|la|el|su|tu|ti|ustedes|usted|vos|todo|toda|todos|dia|tarde|tardes|noche|noches|dias|buenas|buenos|hola|amigo|amiga|senor|senorita|senora|que|tengas|tengan|tenga|tambien|si|no|a+h+|oh+|x|bn|super|hermano|grandioso|agradecid[oa]s?|hasta|luego|manana|chao|adios|bye|exito|exitos|lindo|linda|un|una|ya)$')
      and b ~ '(^| )(gra+c+i+a+s*|grax|thanks|ok+|ok+[aeiy]+s*|oki+s*|okis+|vale+|perfecto|listo|excelente|excelentes|entendido|entiendo|chevere|buenisimo|fino|genial|igual|igualmente|feliz|felices|bendiciones|saludos|amable|amables|atentos|recibido|dale|agradecid[oa]s?|acuerdo|chao|adios|bye|esta bien|hasta luego|hasta manana)( |$)'
    end
  from t
$function$;

-- Messages of the customer that nobody answered, per conversation (the latest one and how many).
create or replace function kenex_meta.unanswered_inbound(p_conversation_id uuid)
returns table (body text, kind text, created_at timestamptz, n int)
language sql stable set search_path = '' as $function$
  with ours as (  -- the last time a person or Nova wrote to the customer, or an advisor said no reply was needed
    select m.created_at, m.body, m.is_private
      from public.messages m
     where m.conversation_id = p_conversation_id and m.direction = 'out'
       and ((not m.is_private and m.author_type in ('user', 'ai') and m.kind not in ('note', 'event')
             and coalesce(m.payload ->> 'type', '') not in ('assignment_notice', 'ooh_notice', 'dispatch_label', 'csat'))
            or (m.is_private and m.payload ->> 'type' = 'no_reply_needed'))
     order by m.created_at desc limit 1),
  silent as (  -- 0568: Nova read it and chose not to reply
    select r.created_at from public.ai_runs r
     where r.conversation_id = p_conversation_id and r.outcome = 'silent' order by r.created_at desc limit 1),
  survey as (select max(m.created_at) as t from public.messages m
     where m.conversation_id = p_conversation_id and m.direction = 'out' and m.payload ->> 'type' = 'csat'),
  waiting as (
    select m.body, m.kind, m.created_at
      from public.messages m
     where m.conversation_id = p_conversation_id and m.author_type = 'contact' and not m.is_private and m.kind <> 'event'
       and m.created_at > coalesce((select o.created_at from ours o), '-infinity')
       and m.created_at > coalesce((select s.created_at from silent s), '-infinity')
       and not (
         (kenex_meta.is_courtesy(m.body)
          -- a bare «ok» or «perfecto» to our question is an answer that needs a next step; with «gracias» it is a goodbye
          and (translate(lower(m.body), 'í', 'i') ~ '(gra+c+i+a+|igual|feli)' or m.body !~* '[a-z]'
               or not coalesce((select kenex_meta.is_question(o.body) from ours o where not o.is_private), false)))
         -- the score of the satisfaction survey
         or coalesce(m.created_at > (select t from survey) and btrim(m.body) ~ '^\d{1,2}(\s*/\s*10)?$', false)))
  select w.body, w.kind, w.created_at, (select count(*)::int from waiting)
    from waiting w order by w.created_at desc limit 1
$function$;

create or replace function public.close_check(p_conversation_ids uuid[])
returns table (conversation_id uuid, body text, kind text, created_at timestamptz, n int)
language sql stable security definer set search_path = '' as $function$
  select i.id, left(u.body, 400), u.kind, u.created_at, u.n
    from (select distinct x.id from unnest(p_conversation_ids[1:500]) as x(id)) i
    join public.conversations c on c.id = i.id and c.status <> 'resolved'
    cross join lateral kenex_meta.unanswered_inbound(c.id) u
   where app.can_see_conversation(c.id)
$function$;

create or replace function public.confirm_no_reply(p_conversation_id uuid)
returns void language plpgsql security definer set search_path = '' as $function$
declare
  c public.conversations%rowtype;
begin
  select * into c from public.conversations where id = p_conversation_id;
  if not found then raise exception 'conversation not found' using errcode = 'no_data_found'; end if;
  if auth.uid() is null or not app.can_update_conversation(c.id) then
    raise exception 'not allowed' using errcode = 'insufficient_privilege';
  end if;
  insert into public.messages (conversation_id, country, direction, author_type, kind, body, payload, is_private, created_at)
  values (c.id, c.country, 'out', 'system', 'event',
          coalesce((select p.full_name from public.profiles p where p.id = auth.uid()), 'Un asesor') || ' confirmó que el último mensaje del cliente no necesita respuesta.',
          jsonb_build_object('type', 'no_reply_needed', 'user_id', auth.uid()), true, clock_timestamp());
end $function$;

revoke all on function public.close_check(uuid[]) from public, anon;
revoke all on function public.confirm_no_reply(uuid) from public, anon;
grant execute on function public.close_check(uuid[]) to authenticated, service_role;
grant execute on function public.confirm_no_reply(uuid) to authenticated, service_role;

-- «Otro: lo que escribió el asesor» counts as «Otro» in the reports
do $do$
declare
  v_def text;
  v_new text;
begin
  -- move_stage: a person needs a reason to lose a case
  v_def := pg_get_functiondef('public.move_stage(uuid,text,text,text,text)'::regprocedure);
  v_new := replace(v_def, $a$  -- 0611: a sale is won with its order.$a$, $b$  -- 0612: a lost case says why («cerrar conversación» is close_conversation's text when no reason came)
  if v_uid is not null and v_stage.kind = 'lost' and coalesce(btrim(p_reason), '') in ('', 'cerrar conversación') then
    raise exception 'Elige el motivo de la pérdida.' using errcode = 'P0001', hint = 'reason_required';
  end if;

  -- 0611: a sale is won with its order.$b$);
  if v_new = v_def then raise exception '0612: move_stage changed, review it'; end if;
  execute v_new;
  v_def := pg_get_functiondef('public.admin_lost_reasons(text,text,text,timestamptz,timestamptz)'::regprocedure);
  v_new := replace(v_def, 'nullif(btrim(e.reason), '''')', 'nullif(btrim(regexp_replace(e.reason, ''^Otro\s*:.*$'', ''Otro'')), '''')');
  if v_new = v_def then raise exception '0612: admin_lost_reasons changed, review it'; end if;
  execute v_new;
  select pg_get_functiondef(p.oid) into v_def from pg_proc p join pg_namespace n on n.oid = p.pronamespace where p.proname = 'analytics_build' and n.nspname = 'app';
  v_new := replace(v_def, 'select distinct on (se.conversation_id) se.conversation_id, se.reason', 'select distinct on (se.conversation_id) se.conversation_id, regexp_replace(se.reason, ''^Otro\s*:.*$'', ''Otro'') as reason');
  if v_new = v_def then raise exception '0612: analytics_build changed, review it'; end if;
  execute v_new;
end $do$;
