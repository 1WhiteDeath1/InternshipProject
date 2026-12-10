// The Kitchen board's two charts, split out so recharts is only downloaded
// when one of them is actually on the board. Both fill the widget's height.
import {
  ResponsiveContainer, BarChart, Bar, PieChart, Pie, Cell, CartesianGrid, XAxis, YAxis, Tooltip,
} from 'recharts';
import { useTheme } from '@/contexts/useTheme';
import { SectionCard, ListSkeleton, Fill } from '../ui';
import { Empty } from '../viz';
import { BLUE, NEUTRAL, MEAL_COLORS } from '../palette';
import { useMealFigures, MEAL_TYPE_LABELS } from '../sources';

function useChartTheme() {
  const { darkMode } = useTheme();
  const gridStroke = darkMode ? '#374151' : '#E5E7EB';
  return {
    darkMode,
    gridStroke,
    tickFill: darkMode ? '#9CA3AF' : '#6B7280',
    tooltipStyle: {
      backgroundColor: darkMode ? '#111827' : '#FFFFFF',
      border: `1px solid ${gridStroke}`, borderRadius: 8, color: darkMode ? '#F9FAFB' : '#111827', fontSize: 14,
    },
  };
}

export function WeeklyMealVolume() {
  const m = useMealFigures();
  const t = useChartTheme();
  const total = m.week.reduce((s, d) => s + d.meals, 0);
  const last = m.week.length - 1;
  return (
    <SectionCard title="Weekly Meal Volume" error={m.error} onRetry={m.refresh} loading={m.loading}
      action={total > 0 ? <span className="text-sm text-muted-foreground tabular-nums">{total} in 7 days</span> : undefined}>
      {m.loading && !m.data ? <ListSkeleton rows={3} /> : (
        <Fill>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={m.week} margin={{ top: 6, right: 8, left: -16, bottom: 0 }}>
              <CartesianGrid stroke={t.gridStroke} strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="day" tick={{ fontSize: 13, fill: t.tickFill }} axisLine={false} tickLine={false} />
              <YAxis tick={{ fontSize: 13, fill: t.tickFill }} width={34} axisLine={false} tickLine={false} allowDecimals={false} />
              <Tooltip contentStyle={t.tooltipStyle} cursor={{ fill: t.darkMode ? '#ffffff10' : '#0000000a' }} formatter={(v: number) => [`${v} meals`, 'Booked']} />
              <Bar dataKey="meals" radius={[4, 4, 0, 0]} maxBarSize={44}>
                {m.week.map((d, i) => <Cell key={d.day + i} fill={i === last ? BLUE : NEUTRAL} />)}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </Fill>
      )}
    </SectionCard>
  );
}

/** Donut with a legend beside it that carries the counts, so the figures
 * are readable without hovering. */
export function MealsByTypeDonut() {
  const m = useMealFigures();
  const t = useChartTheme();
  const data = m.byType.filter(x => x.count > 0).map(x => ({ key: x.mealType, name: MEAL_TYPE_LABELS[x.mealType], value: x.count }));
  return (
    <SectionCard title="Today's Meals by Type" error={m.error} onRetry={m.refresh} loading={m.loading}>
      {m.loading && !m.data ? <ListSkeleton rows={3} /> : data.length === 0 ? <Empty text="No meals booked yet today" /> : (
        <div className="flex-1 min-h-0 flex items-center gap-4">
          <div className="relative h-full min-h-[110px] aspect-square max-w-[55%]">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie data={data} dataKey="value" nameKey="name" innerRadius="62%" outerRadius="96%" paddingAngle={2}
                  stroke={t.darkMode ? '#18181b' : '#FFFFFF'} strokeWidth={2} isAnimationActive={false}>
                  {data.map(d => <Cell key={d.key} fill={MEAL_COLORS[d.key as keyof typeof MEAL_COLORS] ?? BLUE} />)}
                </Pie>
                <Tooltip contentStyle={t.tooltipStyle} formatter={(v: number, name: string) => [`${v} meals`, name]} />
              </PieChart>
            </ResponsiveContainer>
            <div className="absolute inset-0 grid place-items-center pointer-events-none">
              <span className="text-2xl font-bold tabular-nums leading-none text-center">{m.today}<span className="block text-sm font-normal text-muted-foreground">meals</span></span>
            </div>
          </div>
          <ul className="text-base space-y-1 min-w-0">
            {m.byType.map(x => (
              <li key={x.mealType} className="flex items-center gap-2">
                <span className="w-3 h-3 rounded-[3px] shrink-0" style={{ background: MEAL_COLORS[x.mealType as keyof typeof MEAL_COLORS] }} />
                <span className="truncate">{MEAL_TYPE_LABELS[x.mealType]}</span>
                <b className="ml-auto pl-2 tabular-nums">{x.count}</b>
              </li>
            ))}
          </ul>
        </div>
      )}
    </SectionCard>
  );
}
