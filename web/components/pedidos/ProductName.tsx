// A product as the team knows it: the store's name and color first, Odoo's code small next to it (0545). Falls back to
// the code alone when the product is not in the store's catalog.
export function ProductName({ name, code }: { name?: string | null; code: string }) {
  if (!name || name === code) return <span className="mono">{code}</span>;
  return (
    <span className="prod-name">
      <span>{name}</span>
      <span className="faint mono">{code}</span>
    </span>
  );
}
