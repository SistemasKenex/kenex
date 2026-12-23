-- 0603 · The funnel «Garantías al mayor» (`garantias_mayor`) is allowed (PEN-15838). Nothing uses it until 0604.
-- On its own, one table per transaction: it locks live tables for an instant, and with the three together it deadlocked
-- with the chats being written (seen in the rehearsal). It gives up after 3 s instead of queueing the chats behind it.

begin;
set local lock_timeout = '3s';
alter table public.conversations drop constraint conversations_vertical_check,
  add constraint conversations_vertical_check check (vertical in ('ventas', 'pedidos', 'garantias', 'garantias_mayor', 'info')) not valid;
commit;

begin;
set local lock_timeout = '3s';
alter table public.pipelines drop constraint pipelines_vertical_check,
  add constraint pipelines_vertical_check check (vertical in ('ventas', 'pedidos', 'garantias', 'garantias_mayor', 'info'));
commit;

begin;
set local lock_timeout = '3s';
alter table public.queues drop constraint queues_vertical_check,
  add constraint queues_vertical_check check (vertical in ('ventas', 'pedidos', 'garantias', 'garantias_mayor', 'info'));
commit;

-- does not block reads or writes
alter table public.conversations validate constraint conversations_vertical_check;
