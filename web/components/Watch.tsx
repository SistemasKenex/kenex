// Watch illustration ported from the prototype (own SVG, no brand assets).
export function Watch({ caseC = '#1F1F23', strapC, shape = 'square', size = 104 }: { caseC?: string; strapC?: string; shape?: 'square' | 'octa' | 'round'; size?: number }) {
  const strap = strapC || caseC;
  const gid = `gl-${shape}-${caseC.replace('#', '')}`;
  return (
    <svg width={size} height={size} viewBox="0 0 120 120" role="img" aria-label="Ilustración de reloj">
      <defs>
        <linearGradient id={gid} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity=".35" />
          <stop offset=".5" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
      </defs>
      <rect x="44" y="2" width="32" height="34" rx="7" fill={strap} />
      <rect x="44" y="84" width="32" height="34" rx="7" fill={strap} />
      <path d="M48 10h24M48 18h24M48 102h24M48 110h24" stroke="rgba(255,255,255,.14)" strokeWidth="1.5" />
      {shape === 'square' ? (
        <>
          <rect x="29" y="24" width="62" height="72" rx="17" fill={caseC} />
          <rect x="29" y="24" width="62" height="72" rx="17" fill={`url(#${gid})`} opacity=".5" />
          <rect x="92" y="48" width="4" height="13" rx="2" fill={caseC} />
          <rect x="35" y="31" width="50" height="58" rx="12" fill="#0B0B10" />
          <text x="60" y="58" textAnchor="middle" fontFamily="DM Sans,system-ui" fontWeight="700" fontSize="17" fill="#fff">
            10:09
          </text>
          <text x="60" y="70" textAnchor="middle" fontFamily="DM Sans,system-ui" fontSize="6.5" fill="#9AA3FF">
            SÁB 5 DIC
          </text>
          <path d="M47 79h8" stroke="#7FE0A8" strokeWidth="3" strokeLinecap="round" />
          <path d="M58 79h6" stroke="#FFB86B" strokeWidth="3" strokeLinecap="round" />
          <path d="M67 79h6" stroke="#8EA0FF" strokeWidth="3" strokeLinecap="round" />
        </>
      ) : shape === 'octa' ? (
        <>
          <polygon points="42,24 78,24 94,40 94,80 78,96 42,96 26,80 26,40" fill={caseC} />
          <rect x="95" y="40" width="4" height="9" rx="2" fill={caseC} />
          <rect x="95" y="71" width="4" height="9" rx="2" fill={caseC} />
          <rect x="21" y="40" width="4" height="9" rx="2" fill={caseC} />
          <rect x="21" y="71" width="4" height="9" rx="2" fill={caseC} />
          <circle cx="60" cy="60" r="27" fill="#101014" />
          <circle cx="60" cy="60" r="27" fill="none" stroke="rgba(255,255,255,.14)" />
          <rect x="47" y="64" width="26" height="9" rx="2" fill="#2A2F25" />
          <text x="60" y="71" textAnchor="middle" fontFamily="DM Sans,system-ui" fontSize="7" fontWeight="700" fill="#C8D3B8">
            10:09
          </text>
          <path d="M60 60 L60 40" stroke="#EDEDED" strokeWidth="2.6" strokeLinecap="round" />
          <path d="M60 60 L48 52" stroke="#EDEDED" strokeWidth="2.6" strokeLinecap="round" />
          <circle cx="60" cy="60" r="2.4" fill="#F59E0B" />
          <g fill="#EDEDED">
            <rect x="58.8" y="35" width="2.4" height="5" />
            <rect x="80" y="58.8" width="5" height="2.4" />
            <rect x="35" y="58.8" width="5" height="2.4" />
          </g>
        </>
      ) : (
        <>
          <circle cx="60" cy="60" r="35" fill={caseC} />
          <rect x="94" y="54" width="5" height="12" rx="2" fill={caseC} />
          <circle cx="60" cy="60" r="29" fill="#0B0B10" />
          <circle cx="60" cy="60" r="22" fill="none" stroke="#7FE0A8" strokeWidth="3" strokeDasharray="96 200" transform="rotate(-90 60 60)" strokeLinecap="round" />
          <text x="60" y="64" textAnchor="middle" fontFamily="DM Sans,system-ui" fontWeight="700" fontSize="13" fill="#fff">
            10:09
          </text>
        </>
      )}
    </svg>
  );
}
