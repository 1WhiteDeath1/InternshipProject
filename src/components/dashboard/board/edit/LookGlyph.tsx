// A tiny drawing of what a look shows, for the library and templates - so
// people pick by picture rather than by reading. No data, no requests.
import { SERIES } from '../palette';
import type { LookKind } from '../types';

const [A, B, C, D] = SERIES;
const MUTED = 'currentColor';

export function LookGlyph({ kind, className = 'w-16 h-10' }: { kind: LookKind; className?: string }) {
  return (
    <svg viewBox="0 0 64 40" className={`${className} text-muted-foreground/40`} aria-hidden>
      {kind === 'number' && (<>
        <rect x="6" y="8" width="22" height="4" rx="2" fill={MUTED} />
        <rect x="6" y="17" width="34" height="12" rx="3" fill={A} />
        <rect x="46" y="8" width="12" height="12" rx="3" fill={MUTED} />
      </>)}
      {kind === 'list' && [8, 18, 28].map(y => (
        <g key={y}><rect x="6" y={y} width="36" height="6" rx="3" fill={MUTED} /><rect x="46" y={y} width="12" height="6" rx="3" fill={A} /></g>
      ))}
      {(kind === 'donut' || kind === 'ring') && (<>
        <circle cx="20" cy="20" r="12" fill="none" stroke={A} strokeWidth="6" strokeDasharray="45 76" />
        <circle cx="20" cy="20" r="12" fill="none" stroke={B} strokeWidth="6" strokeDasharray="25 76" strokeDashoffset="-46" />
        {kind === 'ring' && <circle cx="20" cy="20" r="5" fill={C} />}
        <rect x="38" y="12" width="20" height="5" rx="2.5" fill={MUTED} /><rect x="38" y="23" width="14" height="5" rx="2.5" fill={MUTED} />
      </>)}
      {kind === 'bar' && (<>
        <rect x="6" y="12" width="26" height="8" rx="4" fill={A} /><rect x="34" y="12" width="14" height="8" fill={B} />
        <rect x="50" y="12" width="8" height="8" rx="4" fill={C} />
        <rect x="6" y="26" width="18" height="4" rx="2" fill={MUTED} /><rect x="34" y="26" width="18" height="4" rx="2" fill={MUTED} />
      </>)}
      {kind === 'bars' && [10, 20, 30, 40, 50].map((x, i) => (
        <rect key={x} x={x} y={34 - [14, 22, 10, 26, 18][i]} width="6" height={[14, 22, 10, 26, 18][i]} rx="2" fill={A} />
      ))}
      {kind === 'line' && (<>
        <path d="M6 30 L18 22 L28 26 L40 12 L58 16" fill="none" stroke={A} strokeWidth="2.5" strokeLinejoin="round" />
        <path d="M6 34 L18 30 L28 32 L40 26 L58 28" fill="none" stroke={D} strokeWidth="2.5" strokeLinejoin="round" />
      </>)}
      {kind === 'meter' && (<>
        <rect x="6" y="8" width="20" height="8" rx="3" fill={MUTED} />
        <rect x="6" y="22" width="52" height="7" rx="3.5" fill={MUTED} /><rect x="6" y="22" width="34" height="7" rx="3.5" fill={B} />
        <rect x="44" y="19" width="2" height="13" fill="#6B7280" />
      </>)}
      {kind === 'gauge' && (<>
        <path d="M12 32 A20 20 0 0 1 52 32" fill="none" stroke={MUTED} strokeWidth="6" strokeLinecap="round" />
        <path d="M12 32 A20 20 0 0 1 40 14" fill="none" stroke={B} strokeWidth="6" strokeLinecap="round" />
      </>)}
      {kind === 'cards' && [6, 26, 46].map(x => (
        <g key={x}><rect x={x} y="10" width="14" height="20" rx="3" fill="none" stroke={MUTED} strokeWidth="2" /><rect x={x + 3} y="20" width="8" height="5" rx="2" fill={A} /></g>
      ))}
      {kind === 'flow' && (<>
        <path d="M8 10 C30 10 30 20 52 20" fill="none" stroke={A} strokeWidth="5" opacity="0.8" />
        <path d="M8 28 C30 28 30 22 52 22" fill="none" stroke={B} strokeWidth="5" opacity="0.8" />
        <path d="M8 18 C30 18 30 32 52 32" fill="none" stroke={D} strokeWidth="3" opacity="0.8" />
      </>)}
      {kind === 'strip' && [6, 22, 38].map((x, i) => (
        <g key={x}><rect x={x} y="8" width="14" height="24" rx="3" fill="none" stroke={i === 0 ? A : MUTED} strokeWidth="2" /><rect x={x + 3} y="13" width="8" height="4" rx="2" fill={MUTED} /></g>
      ))}
      {kind === 'card' && (<>
        <rect x="6" y="8" width="24" height="5" rx="2.5" fill={MUTED} />
        <path d="M6 30 L16 24 L26 27 L36 18 L58 20" fill="none" stroke={A} strokeWidth="2.5" />
        <rect x="40" y="6" width="18" height="6" rx="3" fill={B} />
      </>)}
      {kind === 'columns' && [8, 17, 26, 35, 44].map((x, i) => (
        <rect key={x} x={x} y={34 - [12, 18, 9, 20, 26][i]} width="7" height={[12, 18, 9, 20, 26][i]} rx="1.5" fill={i === 4 ? A : MUTED} />
      ))}
      {kind === 'ranked' && [8, 18, 28].map((y, i) => (
        <g key={y}><rect x="6" y={y} width="12" height="5" rx="2.5" fill={MUTED} /><rect x="22" y={y} width={[34, 24, 14][i]} height="5" rx="2.5" fill={A} /></g>
      ))}
      {kind === 'diverging' && (<>
        <rect x="31" y="6" width="2" height="30" fill="#6B7280" />
        <rect x="33" y="9" width="20" height="5" rx="2" fill={D} /><rect x="33" y="18" width="11" height="5" rx="2" fill={C} />
        <rect x="16" y="27" width="15" height="5" rx="2" fill={A} />
      </>)}
      {kind === 'kpis' && [6, 26, 46].map((x, i) => (
        <g key={x}><rect x={x} y="9" width="14" height="22" rx="3" fill={MUTED} opacity="0.6" /><rect x={x} y="9" width="14" height="3" rx="1.5" fill={i === 2 ? '#D9480F' : A} /><rect x={x + 3} y="18" width="8" height="6" rx="2" fill={MUTED} /></g>
      ))}
      {kind === 'calendar' && Array.from({ length: 14 }, (_, i) => (
        <rect key={i} x={6 + (i % 7) * 7.6} y={i < 7 ? 10 : 22} width="6" height="9" rx="1.5" fill={[2, 5, 9, 10].includes(i) ? A : MUTED} />
      ))}
      {kind === 'map' && Array.from({ length: 21 }, (_, i) => (
        <rect key={i} x={6 + (i % 7) * 7.6} y={7 + Math.floor(i / 7) * 9.5} width="6" height="7.5" rx="1.5"
          fill={[1, 4, 8, 13, 15, 19].includes(i) ? MUTED : i === 10 ? '#D9480F' : i === 6 ? 'none' : A} stroke={i === 6 ? B : 'none'} strokeWidth="1.2" />
      ))}
      {kind === 'banner' && (<>
        <rect x="5" y="11" width="54" height="18" rx="4" fill="none" stroke="#D9480F" strokeWidth="2" />
        <rect x="10" y="16" width="8" height="8" rx="2" fill="#D9480F" /><rect x="22" y="17" width="14" height="6" rx="3" fill={MUTED} /><rect x="40" y="17" width="14" height="6" rx="3" fill={MUTED} />
      </>)}
    </svg>
  );
}
