// Shipping agency of a dispatch (Kenex, 10-dic-2026, PEN-15630). When the printed label names another carrier than
// Odoo's «Agencia» (the order changed from MRW to a Zoom office and Odoo kept MRW), the label's carrier is shown, with a
// quiet note of what Odoo says so the team knows Odoo needs fixing. Same rule as Nova and the MRW notice.
import { Icon } from './Icon';

interface Props {
  /** Odoo's «Agencia» */
  agency: string | null | undefined;
  /** carrier printed on the label, only when it differs from Odoo's */
  labelAgency?: string | null;
  /** extra text after the agency (e.g. the shipping type) */
  suffix?: string | null;
}

export function AgencyValue({ agency, labelAgency, suffix }: Props) {
  const main = labelAgency || agency;
  if (!main && !suffix) return <>—</>;
  return (
    <span className="agency-val">
      <span>{[main, suffix].filter(Boolean).join(' · ')}</span>
      {labelAgency && agency ? (
        <span className="agency-odoo" title={`La guía impresa es de ${labelAgency}; en Odoo el despacho dice ${agency}. Hay que corregirlo en Odoo.`}>
          <Icon name="alert" size="xs" />
          Odoo dice {agency}
        </span>
      ) : null}
    </span>
  );
}
