-- 0544 · Carrier printed on the shipping label (Kenex, 10-dic-2026, PEN-15630: «AI está notificando envío por MRW y es por
-- Zoom»). Order SCU30087 changed to a Zoom office: logistics printed a ZOOM label (guide 1731199702) but Odoo's «Agencia»
-- still said MRW, so Nova said MRW and the automatic MRW shipping notice (0492) went out with a Zoom guide.
--   · dispatch_labels.carrier: carrier read from the label photo (MRW, ZOOM, TEALCA, DOMESA, OTRA) in the same OCR call as
--     the MRW number; carrier_checked marks labels already read for it (older rows are read again on demand).
--   · Nova and the MRW notice trust the label over Odoo's field when they disagree.
begin;

alter table public.dispatch_labels add column if not exists carrier text;
alter table public.dispatch_labels add column if not exists carrier_checked boolean not null default false;

-- labels whose MRW number was already read (top and bottom agree) are MRW: no second read for them
update public.dispatch_labels set carrier = 'MRW', carrier_checked = true
 where ocr_status = 'ok' and tracking_number is not null and not carrier_checked;

commit;
