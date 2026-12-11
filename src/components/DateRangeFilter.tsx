import { CalendarRange } from 'lucide-react';
import { DATE_PRESETS, presetRange, type DateRange, type DatePreset } from '@/lib/dateRange';

/** The time-frame filter used above every list: a preset menu (All time,
    This month, Last 3 months…) and, for "Custom dates…", two date boxes. */
export function DateRangeFilter({ value, onChange, label, className = '' }: {
  value: DateRange; onChange: (r: DateRange) => void; label?: string; className?: string;
}) {
  const pick = (preset: DatePreset) => {
    if (preset === 'custom') onChange({ preset, from: value.from, to: value.to });
    else onChange(presetRange(preset));
  };
  const box = 'h-9 rounded-md border border-input bg-background px-2 text-sm';
  return (
    <div className={`flex flex-wrap items-center gap-1.5 ${className}`}>
      <label className="relative inline-flex items-center" title={label || 'Time frame'}>
        <CalendarRange size={15} className="pointer-events-none absolute left-2.5 text-muted-foreground" />
        <select aria-label={label || 'Time frame'} className={`${box} pl-8 pr-2`} value={value.preset} onChange={e => pick(e.target.value as DatePreset)}>
          {DATE_PRESETS.map(p => <option key={p.value} value={p.value}>{label && p.value === 'all' ? `${label}: all time` : p.label}</option>)}
        </select>
      </label>
      {value.preset === 'custom' && (
        <>
          <input type="date" aria-label="From" className={box} value={value.from} max={value.to || undefined}
            onChange={e => onChange({ ...value, from: e.target.value })} />
          <span className="text-xs text-muted-foreground">to</span>
          <input type="date" aria-label="To" className={box} value={value.to} min={value.from || undefined}
            onChange={e => onChange({ ...value, to: e.target.value })} />
        </>
      )}
    </div>
  );
}
