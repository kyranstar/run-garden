/**
 * Wrapped's pictures: one form per slide, each drawn in SVG against the slide's own ground (`.wr-ground-*` sets the
 * inks). Marks carry their kind's colour (`--wr-run` and the rest) and a <title> for the reading on hover; every
 * picture has a one-line label for a screen reader. The draw-in is CSS (`.wr-draw` with `--d`, a delay), skipped
 * when the reader asks for less motion.
 */
import type { CSSProperties, ReactNode } from "react";
import type { WrappedKind } from "@rg/domain";
import { SpeciesSpriteCard } from "../codex.js";
import { fmtClockMinute, fmtInt, KIND_LABEL, pressedPlates, type LegendItem, type NightChart, type ThingIcon } from "./wrapped-model.js";

const KIND_VAR: Record<WrappedKind, string> = {
  run: "var(--wr-run)",
  strength: "var(--wr-strength)",
  yoga: "var(--wr-yoga)",
  adventure: "var(--wr-adventure)",
};
const KINDS: WrappedKind[] = ["run", "strength", "yoga", "adventure"];
const MONTH_INITIALS = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"];
const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const delay = (seconds: number): CSSProperties => ({ ["--d" as string]: `${seconds.toFixed(3)}s` }) as CSSProperties;

export function Legend({ items }: { items: LegendItem[] }) {
  return (
    <ul className="wr-legend">
      {items.map((i) => (
        <li key={i.kind}>
          <span className="wr-swatch" style={{ background: KIND_VAR[i.kind] }} aria-hidden />
          {i.label}
        </li>
      ))}
    </ul>
  );
}

// ── The year as a tree ring ─────────────────────────────────────────────

export function YearRing({ days, daysInYear, year }: { days: Array<{ index: number; minutes: number; kind: WrappedKind }>; daysInYear: number; year: number }) {
  const r0 = 40;
  const span = 50;
  const max = Math.max(60, ...days.map((d) => d.minutes));
  const at = (i: number, r: number) => {
    const a = (i / daysInYear) * Math.PI * 2 - Math.PI / 2;
    return [Math.cos(a) * r, Math.sin(a) * r] as const;
  };
  const active = new Set(days.map((d) => d.index));
  return (
    <svg className="wr-svg wr-ring" viewBox="-100 -100 200 200" role="img" aria-label={`A ring of the year, one mark per day: ${days.length} days with a session.`}>
      {Array.from({ length: daysInYear }, (_, i) => {
        if (active.has(i)) return null;
        const [x1, y1] = at(i, r0);
        const [x2, y2] = at(i, r0 + 2);
        return <line key={`e${i}`} x1={x1} y1={y1} x2={x2} y2={y2} className="wr-ring-rest" />;
      })}
      {days.map((d) => {
        const len = Math.max(3, Math.sqrt(d.minutes / max) * span);
        const [x1, y1] = at(d.index, r0);
        const [x2, y2] = at(d.index, r0 + len);
        return (
          <line key={d.index} x1={x1} y1={y1} x2={x2} y2={y2} stroke={KIND_VAR[d.kind]} className="wr-ring-day wr-draw" style={delay((d.index / daysInYear) * 1.1)}>
            <title>{`${dayLabel(year, d.index)}: ${d.minutes} min`}</title>
          </line>
        );
      })}
      {MONTH_INITIALS.map((m, i) => {
        const mid = monthMidIndex(year, i);
        const [x, y] = at(mid, 95);
        return (
          <text key={i} x={x} y={y} className="wr-axis-label" textAnchor="middle" dominantBaseline="central">
            {m}
          </text>
        );
      })}
      <text x={0} y={0} className="display wr-ring-year" textAnchor="middle" dominantBaseline="central">
        {year}
      </text>
    </svg>
  );
}

function monthMidIndex(year: number, month: number): number {
  const start = Date.UTC(year, month, 1);
  const end = Date.UTC(year, month + 1, 1);
  return ((start + end) / 2 - Date.UTC(year, 0, 1)) / 86_400_000;
}

function dayLabel(year: number, index: number): string {
  const d = new Date(Date.UTC(year, 0, 1 + index));
  return `${MONTH_SHORT[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

// ── Months, stacked by kind ──────────────────────────────────────────────

export function MonthColumns({ hours, peak }: { hours: Array<Record<WrappedKind, number>>; peak: number }) {
  const W = 240;
  const H = 150;
  const base = 128;
  const top = 18;
  const totals = hours.map((m) => KINDS.reduce((s, k) => s + m[k], 0));
  const max = Math.max(1, ...totals);
  const colW = W / 12;
  const barW = colW - 6;
  return (
    <svg className="wr-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Hours by month; the biggest is ${MONTH_SHORT[peak]}.`}>
      <line x1={0} x2={W} y1={base + 0.5} y2={base + 0.5} className="wr-baseline" />
      {hours.map((m, i) => {
        let y = base;
        const x = i * colW + 3;
        const segs = KINDS.filter((k) => m[k] > 0).map((k) => {
          const h = (m[k] / max) * (base - top);
          y -= h;
          // A 1-unit gap between stacked segments, in the ground's colour.
          return <rect key={k} x={x} y={y} width={barW} height={Math.max(0, h - 1)} rx={1.5} fill={KIND_VAR[k]} />;
        });
        return (
          <g key={i} className="wr-draw wr-grow-up" style={{ ...delay(0.05 * i), transformOrigin: `${x + barW / 2}px ${base}px` }}>
            <title>{`${MONTH_SHORT[i]}: ${Math.round(totals[i]!)} h`}</title>
            {segs}
            <text x={x + barW / 2} y={base + 13} textAnchor="middle" className={`wr-axis-label${i === peak ? " wr-axis-strong" : ""}`}>
              {MONTH_INITIALS[i]}
            </text>
            {i === peak ? (
              <text x={x + barW / 2} y={y - 5} textAnchor="middle" className="wr-value-label">
                {`${Math.round(totals[i]!)} h`}
              </text>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}

// ── Marathons as medals ───────────────────────────────────────────────────

export function Medals({ marathons }: { marathons: number }) {
  const per = marathons > 60 ? 10 : marathons > 30 ? 5 : 1;
  const n = marathons / per;
  const whole = Math.floor(n);
  const part = n - whole;
  const items = whole + (part >= 0.05 ? 1 : 0);
  const cols = Math.min(10, Math.max(5, Math.ceil(Math.sqrt(items * 2))));
  const rows = Math.ceil(items / cols);
  const cell = 22;
  const tall = 28;
  return (
    <figure className="wr-figure">
      <svg className="wr-svg" viewBox={`0 0 ${cols * cell} ${rows * tall}`} role="img" aria-label={`${marathons.toFixed(1)} marathons.`}>
        <defs>
          <clipPath id="wr-medal-part">
            <rect x={-9} y={-9} width={18 * part} height={18} />
          </clipPath>
        </defs>
        {Array.from({ length: items }, (_, i) => {
          const cx = (i % cols) * cell + cell / 2;
          const cy = Math.floor(i / cols) * tall + 17;
          const partial = i === whole;
          return (
            <g key={i} transform={`translate(${cx} ${cy})`}>
              <g className="wr-draw wr-pop" style={delay(0.03 * i)}>
                {/* Two straps crossing into the medal: a ribbon, not antennae. */}
                <path d="M2.2,-15 H6.2 L1.8,-5 H-2.2 Z" className="wr-medal-ribbon-b" />
                <path d="M-6.2,-15 H-2.2 L2.2,-5 H-1.8 Z" className="wr-medal-ribbon" />
                <circle r={6.5} className="wr-medal-ghost" />
                <g clipPath={partial ? "url(#wr-medal-part)" : undefined}>
                  <circle r={6.5} className="wr-medal" />
                  <circle r={4.4} className="wr-medal-face" />
                </g>
              </g>
            </g>
          );
        })}
      </svg>
      <figcaption className="wr-caption">{per === 1 ? "Each medal is one marathon." : `Each medal is ${per} marathons.`}</figcaption>
    </figure>
  );
}

// ── Everest ───────────────────────────────────────────────────────────────

export function Mountains({ everests }: { everests: number }) {
  const count = Math.min(6, Math.max(1, Math.ceil(everests - 0.05)));
  const W = 240;
  const H = 150;
  // Each peak's feet reach 0.62 of a slot either side, so the row is count + 0.24 slots wide: it fits the frame.
  const w = W / Math.max(count + 0.24, 1.6);
  const peakY = 12;
  const baseY = 140;
  return (
    <svg className="wr-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${everests.toFixed(2)} times the height of Everest.`}>
      <defs>
        {Array.from({ length: count }, (_, i) => (
          <clipPath key={i} id={`wr-mtn-${i}`}>
            <path d={mountainPath(i, w, count, W, peakY, baseY)} />
          </clipPath>
        ))}
      </defs>
      {Array.from({ length: count }, (_, i) => {
        const fill = Math.max(0, Math.min(1, everests - i));
        const level = baseY - fill * (baseY - peakY);
        return (
          <g key={i}>
            <path d={mountainPath(i, w, count, W, peakY, baseY)} className="wr-mtn" />
            <rect
              x={0}
              y={level}
              width={W}
              height={baseY - level}
              clipPath={`url(#wr-mtn-${i})`}
              className="wr-mtn-fill wr-draw wr-grow-up"
              style={{ ...delay(0.25 * i), transformOrigin: `0px ${baseY}px` }}
            />
            {fill < 1 && fill > 0 ? (
              <g transform={`translate(${mountainX(i, w, count, W)} ${level})`}>
                <g className="wr-draw wr-pop" style={delay(0.25 * i + 0.6)}>
                  <line x1={0} y1={0} x2={0} y2={-14} className="wr-flag-pole" />
                  <path d="M0,-14 L9,-11 L0,-8 Z" className="wr-flag" />
                </g>
              </g>
            ) : null}
          </g>
        );
      })}
      <line x1={0} x2={W} y1={baseY + 0.5} y2={baseY + 0.5} className="wr-baseline" />
    </svg>
  );
}

const mountainX = (i: number, w: number, count: number, W: number) => (W - w * count) / 2 + w * i + w / 2;
function mountainPath(i: number, w: number, count: number, W: number, peakY: number, baseY: number): string {
  const cx = mountainX(i, w, count, W);
  const half = w * 0.62;
  const h = baseY - peakY;
  // A peak with a shoulder on each side, not a plain triangle.
  return [
    `M${cx - half},${baseY}`,
    `L${cx - half * 0.55},${baseY - h * 0.42}`,
    `L${cx - half * 0.35},${baseY - h * 0.36}`,
    `L${cx},${peakY}`,
    `L${cx + half * 0.3},${baseY - h * 0.62}`,
    `L${cx + half * 0.48},${baseY - h * 0.55}`,
    `L${cx + half},${baseY}`,
    "Z",
  ].join(" ");
}

// ── The 24-hour clock ─────────────────────────────────────────────────────

export function StartClock({ starts }: { starts: Array<{ minute: number; kind: WrappedKind }> }) {
  const slot = 20;
  const bins = new Map<number, Array<{ minute: number; kind: WrappedKind }>>();
  for (const s of starts) {
    const b = Math.floor((((s.minute % 1440) + 1440) % 1440) / slot);
    const list = bins.get(b) ?? [];
    list.push(s);
    bins.set(b, list);
  }
  const deepest = Math.max(1, ...[...bins.values()].map((l) => l.length));
  const r0 = 34;
  const step = Math.min(5.4, (88 - r0) / deepest);
  const dotR = Math.max(1.1, Math.min(2.3, step * 0.42));
  const at = (minute: number, r: number) => {
    const a = (minute / 1440) * Math.PI * 2 - Math.PI / 2;
    return [Math.cos(a) * r, Math.sin(a) * r] as const;
  };
  const ticks = [
    { m: 0, label: "midnight" },
    { m: 360, label: "6 am" },
    { m: 720, label: "noon" },
    { m: 1080, label: "6 pm" },
  ];
  return (
    <svg className="wr-svg wr-clock" viewBox="-110 -110 220 220" role="img" aria-label={`A 24-hour clock with a dot for each of ${starts.length} sessions at the time it started.`}>
      <circle r={r0 - 6} className="wr-clock-face" />
      {Array.from({ length: 24 }, (_, h) => {
        const [x1, y1] = at(h * 60, r0 - 6);
        const [x2, y2] = at(h * 60, r0 - (h % 6 === 0 ? 12 : 9));
        return <line key={h} x1={x1} y1={y1} x2={x2} y2={y2} className="wr-clock-tick" />;
      })}
      {ticks.map((t) => {
        const [x, y] = at(t.m, 100);
        return (
          <text key={t.m} x={x} y={y} className="wr-axis-label" textAnchor="middle" dominantBaseline="central">
            {t.label}
          </text>
        );
      })}
      {[...bins.entries()].flatMap(([b, list]) =>
        list.map((s, k) => {
          const [x, y] = at(b * slot + slot / 2, r0 + step * (k + 0.5));
          return (
            <circle key={`${b}-${k}`} cx={x} cy={y} r={dotR} fill={KIND_VAR[s.kind]} className="wr-draw wr-pop" style={delay((b * slot) / 1440 + k * 0.01)}>
              <title>{`${fmtClockMinute(s.minute)}, ${KIND_LABEL[s.kind][0]}`}</title>
            </circle>
          );
        }),
      )}
    </svg>
  );
}

// ── Weekdays ──────────────────────────────────────────────────────────────

export function WeekdayBars({ counts, top }: { counts: number[]; top: number }) {
  const W = 240;
  const H = 150;
  const base = 126;
  const max = Math.max(1, ...counts);
  const colW = W / 7;
  const barW = colW - 10;
  return (
    <svg className="wr-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Sessions by weekday: ${counts.join(", ")}, Monday first.`}>
      {counts.map((n, i) => {
        const h = (n / max) * (base - 22);
        const x = i * colW + 5;
        return (
          <g key={i}>
            <rect
              x={x}
              y={base - h}
              width={barW}
              height={h}
              rx={3}
              className={`wr-draw wr-grow-up ${i === top ? "wr-bar-top" : "wr-bar"}`}
              style={{ ...delay(0.06 * i), transformOrigin: `${x + barW / 2}px ${base}px` }}
            />
            <text x={x + barW / 2} y={base - h - 6} textAnchor="middle" className={i === top ? "wr-value-label" : "wr-axis-label"}>
              {n}
            </text>
            <text x={x + barW / 2} y={base + 14} textAnchor="middle" className={`wr-axis-label${i === top ? " wr-axis-strong" : ""}`}>
              {"MTWTFSS"[i]}
            </text>
          </g>
        );
      })}
      <line x1={0} x2={W} y1={base + 0.5} y2={base + 0.5} className="wr-baseline" />
    </svg>
  );
}

// ── The wall calendar ─────────────────────────────────────────────────────

export function WallCalendar({ cells }: { cells: Array<{ date: string; level: number; streak: boolean }> }) {
  const byMonth = Array.from({ length: 12 }, () => [] as typeof cells);
  for (const c of cells) byMonth[Number(c.date.slice(5, 7)) - 1]!.push(c);
  const cell = 9;
  const gap = 1.6;
  const monthW = 7 * cell + 6 * gap;
  const monthH = 12 + 6 * (cell + gap);
  const padX = 12;
  const padY = 8;
  const W = 3 * monthW + 2 * padX;
  const H = 4 * monthH + 3 * padY;
  return (
    <svg className="wr-svg wr-calendar" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="The year's days, month by month, darker for longer sessions; your longest streak is outlined.">
      {byMonth.map((days, m) => {
        const ox = (m % 3) * (monthW + padX);
        const oy = Math.floor(m / 3) * (monthH + padY);
        if (days.length === 0) {
          return (
            <text key={m} x={ox} y={oy + 7} className="wr-axis-label wr-axis-faint">
              {MONTH_SHORT[m]}
            </text>
          );
        }
        const first = days[0]!.date;
        const lead = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7;
        return (
          <g key={m} transform={`translate(${ox} ${oy})`}>
            <text x={0} y={7} className="wr-axis-label">
              {MONTH_SHORT[m]}
            </text>
            {days.map((d, i) => {
              const k = lead + i;
              return (
                <rect
                  key={d.date}
                  x={(k % 7) * (cell + gap)}
                  y={12 + Math.floor(k / 7) * (cell + gap)}
                  width={cell}
                  height={cell}
                  rx={2}
                  className={`wr-cal wr-cal-${d.level}${d.streak ? " wr-cal-streak" : ""}`}
                >
                  <title>{`${MONTH_SHORT[m]} ${Number(d.date.slice(8, 10))}`}</title>
                </rect>
              );
            })}
          </g>
        );
      })}
    </svg>
  );
}

// ── Temperature ───────────────────────────────────────────────────────────

export function Thermometer({ temps, unit, coldest, hottest }: { temps: number[]; unit: string; coldest: number; hottest: number }) {
  const W = 260;
  const H = 150;
  const trackY = 118;
  const lo = Math.floor((coldest - 3) / 5) * 5;
  const hi = Math.ceil((hottest + 3) / 5) * 5;
  const x = (t: number) => 10 + ((t - lo) / (hi - lo)) * (W - 20);
  const stacks = new Map<number, number>();
  const dots = temps.map((t) => {
    const b = Math.round(t);
    const k = stacks.get(b) ?? 0;
    stacks.set(b, k + 1);
    return { t, k };
  });
  const deepest = Math.max(1, ...stacks.values());
  const step = Math.min(6, 92 / deepest);
  const r = Math.max(1, Math.min(2.6, step * 0.45));
  // The diverging midpoint: mild air (15 °C, 59 °F) is neutral, colder is blue, warmer amber.
  const mid = unit === "°F" ? 59 : 15;
  const midPct = Math.max(0, Math.min(100, ((mid - lo) / (hi - lo)) * 100));
  const ticks: number[] = [];
  for (let t = lo; t <= hi; t += hi - lo > 40 ? 10 : 5) ticks.push(t);
  return (
    <svg className="wr-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Every outdoor session by its temperature, ${coldest}${unit} to ${hottest}${unit}.`}>
      <defs>
        <linearGradient id="wr-temp" x1="0" x2="1" y1="0" y2="0">
          <stop offset="0%" stopColor="var(--wr-cold)" />
          <stop offset={`${midPct}%`} stopColor="var(--wr-mild)" />
          <stop offset="100%" stopColor="var(--wr-warm)" />
        </linearGradient>
      </defs>
      <rect x={10} y={trackY} width={W - 20} height={6} rx={3} fill="url(#wr-temp)" />
      {dots.map((d, i) => (
        <circle key={i} cx={x(Math.round(d.t))} cy={trackY - 6 - step * d.k} r={r} className="wr-temp-dot wr-draw wr-pop" style={delay(0.004 * i)}>
          <title>{`${d.t}${unit}`}</title>
        </circle>
      ))}
      {ticks.map((t) => (
        <text key={t} x={x(t)} y={trackY + 20} textAnchor="middle" className="wr-axis-label">
          {`${t < 0 ? "−" : ""}${Math.abs(t)}°`}
        </text>
      ))}
    </svg>
  );
}

// ── Resting heart rate ────────────────────────────────────────────────────

export function HeartLine({ months }: { months: Array<number | null> }) {
  const W = 260;
  const H = 150;
  const known = months.filter((v): v is number => v !== null);
  const lo = Math.floor(Math.min(...known) - 2);
  const hi = Math.ceil(Math.max(...known) + 2);
  const x = (i: number) => 14 + (i / 11) * (W - 28);
  const y = (v: number) => 20 + (1 - (v - lo) / (hi - lo)) * 100;
  const segments: string[] = [];
  let cur = "";
  months.forEach((v, i) => {
    if (v === null) {
      if (cur) segments.push(cur);
      cur = "";
      return;
    }
    cur += `${cur ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
  });
  if (cur) segments.push(cur);
  const firstI = months.findIndex((v) => v !== null);
  const lastI = months.length - 1 - [...months].reverse().findIndex((v) => v !== null);
  return (
    <svg className="wr-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Resting heart rate by month, ${months[firstI]} to ${months[lastI]} beats a minute.`}>
      {[lo, Math.round((lo + hi) / 2), hi].map((v) => (
        <g key={v}>
          <line x1={14} x2={W - 14} y1={y(v)} y2={y(v)} className="wr-grid" />
        </g>
      ))}
      {segments.map((d, i) => (
        <path key={i} d={d} className="wr-hr wr-trace" pathLength={1} />
      ))}
      {months.map((v, i) =>
        v === null ? null : (
          <circle key={i} cx={x(i)} cy={y(v)} r={i === firstI || i === lastI ? 4 : 2.4} className={i === firstI || i === lastI ? "wr-hr-end" : "wr-hr-dot"}>
            <title>{`${MONTH_SHORT[i]}: ${v} bpm`}</title>
          </circle>
        ),
      )}
      {[firstI, lastI].map((i) => (
        <text key={i} x={x(i)} y={y(months[i]!) - 10} textAnchor={i === firstI ? "start" : "end"} className="wr-value-label">
          {Math.round(months[i]!)}
        </text>
      ))}
      {MONTH_INITIALS.map((m, i) => (
        <text key={i} x={x(i)} y={H - 6} textAnchor="middle" className="wr-axis-label">
          {m}
        </text>
      ))}
    </svg>
  );
}

// ── Things the lifting weighed ────────────────────────────────────────────

const THING_PATHS: Record<ThingIcon, { w: number; h: number; d: ReactNode }> = {
  dog: {
    w: 26,
    h: 18,
    d: <path d="M3,8 C3,6 5,5 7,5 L16,5 C17,3 19,1 21,1 L23,2 L25,5 L22,7 L21,9 L21,16 L19,16 L18,11 L10,11 L9,16 L7,16 L6,10 C4,10 3,9 3,8 Z M2,6 L0,3 L1,2 L4,5 Z" />,
  },
  piano: {
    w: 28,
    h: 20,
    d: <path d="M1,8 C1,3 6,1 12,1 C17,1 19,4 22,5 C25,6 27,7 27,9 L27,12 L1,12 Z M3,12 L4,19 L5,19 L6,12 Z M22,12 L23,19 L24,19 L25,12 Z M12,12 L12.5,17 L14,17 L14.5,12 Z" />,
  },
  car: {
    w: 30,
    h: 16,
    d: <path d="M2,9 L4,8 L8,3 C9,2 10,2 11,2 L19,2 C20,2 21,2.5 22,3.5 L25,7 L28,8 C29,8.5 29.5,9 29.5,10 L29.5,12 L26,12 A3,3 0 0 0 20,12 L10,12 A3,3 0 0 0 4,12 L1,12 L1,10 Z M7,14 A2,2 0 1 0 7.01,14 Z M23,14 A2,2 0 1 0 23.01,14 Z" />,
  },
  elephant: {
    w: 30,
    h: 22,
    d: <path d="M6,6 C8,2 14,1 19,2 C24,3 27,6 27,10 L27,13 C28,14 29,16 29,19 L27.5,19 C27.5,17 27,16 26,15 L25,21 L22,21 L21,16 L13,16 L12,21 L9,21 L8,16 C6,15 5,13 5,11 C3,11 2,9 2,7 L1,5 L3,5 L4,7 C4.5,8 5,8 5.5,7.5 Z M20,5 C18,5 17,7 17,9 C17,11 18,12 20,12 C21,11 21,6 20,5 Z" />,
  },
  whale: {
    w: 34,
    h: 16,
    d: <path d="M1,9 C1,5 6,3 13,3 C20,3 25,5 28,8 L31,5 C32,4 33,4 33,5 L32,9 L33,13 C33,14 32,14 31,13 L28,10 C25,13 19,15 12,15 C5,15 1,13 1,9 Z M8,13 L10,16 L12,14 Z" />,
  },
};

export function Things({ icon, count }: { icon: ThingIcon; count: number }) {
  const shape = THING_PATHS[icon];
  const whole = Math.floor(count);
  const part = count - whole;
  const items = whole + (part >= 0.1 ? 1 : 0);
  const cols = Math.min(8, Math.max(3, Math.ceil(Math.sqrt(items * 1.6))));
  const cw = shape.w + 6;
  const ch = shape.h + 8;
  const rows = Math.ceil(items / cols);
  return (
    <svg className="wr-svg wr-things" viewBox={`0 0 ${cols * cw} ${rows * ch}`} role="img" aria-label={`${count} ${icon}s`}>
      <defs>
        <clipPath id="wr-thing-part">
          <rect x={0} y={0} width={shape.w * part} height={shape.h} />
        </clipPath>
      </defs>
      {Array.from({ length: items }, (_, i) => (
        <g key={i} transform={`translate(${(i % cols) * cw + 3} ${Math.floor(i / cols) * ch + 4})`}>
          <g className="wr-draw wr-pop" style={delay(0.05 * i)}>
            <g className="wr-thing-ghost">{shape.d}</g>
            <g className="wr-thing" clipPath={i === whole ? "url(#wr-thing-part)" : undefined}>
              {shape.d}
            </g>
          </g>
        </g>
      ))}
    </svg>
  );
}

export function TopBars({ rows }: { rows: Array<{ name: string; value: string; share: number }> }) {
  return (
    <ol className="wr-topbars">
      {rows.map((r, i) => (
        <li key={r.name}>
          <div className="wr-topbar-text">
            <span>{r.name}</span>
            <span className="wr-soft">{r.value}</span>
          </div>
          <div className="wr-topbar-track">
            <div className="wr-topbar-fill wr-draw wr-grow-right" style={{ width: `${Math.max(4, r.share * 100)}%`, ...delay(0.1 * i) }} />
          </div>
        </li>
      ))}
    </ol>
  );
}

// ── Moves as a flow of words ──────────────────────────────────────────────

export function WordFlow({ words }: { words: Array<{ name: string; weight: number }> }) {
  // Biggest in the middle of the flow, so the eye lands there first.
  const order = [...words].sort((a, b) => b.weight - a.weight);
  const arranged: typeof words = [];
  order.forEach((w, i) => (i % 2 === 0 ? arranged.push(w) : arranged.unshift(w)));
  return (
    <p className="display wr-words" aria-label={`Most practised: ${order.map((w) => w.name).join(", ")}.`}>
      {arranged.map((w, i) => (
        <span
          key={w.name}
          className="wr-word wr-draw wr-fade"
          style={{ fontSize: `${(0.95 + w.weight * 1.5).toFixed(2)}rem`, opacity: 0.45 + w.weight * 0.55, ...delay(0.05 * i) }}
        >
          {w.name}
        </span>
      ))}
    </p>
  );
}

// ── Nights ────────────────────────────────────────────────────────────────

/**
 * Each night a dot on its own day, at the hours slept: a night sky, sparse where the watch stayed off. The average is a
 * dashed line named in the gutter; the longest night is the bright one.
 */
export function NightBars({ chart }: { chart: NightChart }) {
  const W = 300;
  const H = 190;
  const left = 30;
  const right = W - 6;
  const base = 164;
  const ceiling = 10;
  const y = (h: number) => base - ((h - chart.floor) / (chart.top - chart.floor)) * (base - ceiling);
  const slot = (right - left) / chart.span;
  const r = Math.max(1.6, Math.min(3, slot * 0.42));
  const cx = (at: number) => left + at * slot + slot / 2;
  const avgY = y(chart.avgHours);
  const grid: number[] = [];
  // Every two hours over a short range, else every four.
  const step = chart.top - chart.floor <= 8 ? 2 : 4;
  for (let h = Math.ceil(chart.floor / step) * step; h <= chart.top; h += step) grid.push(h);
  if (!grid.includes(chart.floor)) grid.unshift(chart.floor);
  const ordered = [...chart.bars.keys()].sort((a, b) => Number(chart.bars[a]!.longest) - Number(chart.bars[b]!.longest));
  return (
    <svg className="wr-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={chart.summary}>
      {grid.map((h) => (
        <g key={h}>
          <line x1={left} x2={right} y1={y(h) + 0.5} y2={y(h) + 0.5} className={h === chart.floor ? "wr-baseline" : "wr-grid"} />
          {Math.abs(y(h) - avgY) < 9 ? null : (
            <text x={left - 6} y={y(h) + 3} textAnchor="end" className="wr-axis-label">
              {h} h
            </text>
          )}
        </g>
      ))}
      <line x1={left} x2={right} y1={avgY} y2={avgY} className="wr-avg" />
      <text x={left - 6} y={avgY + 3} textAnchor="end" className="wr-avg-label">
        avg
      </text>
      {ordered.map((i) => {
        const b = chart.bars[i]!;
        return (
          <circle
            key={i}
            cx={cx(b.at)}
            cy={y(b.hours)}
            r={b.longest ? r * 1.7 : r}
            className={`wr-draw wr-pop ${b.longest ? "wr-night-top" : "wr-night"}`}
            style={delay((1.2 * b.at) / chart.span)}
          >
            <title>{b.label}</title>
          </circle>
        );
      })}
      {chart.months.map((m) => (
        <text key={m.at} x={left + m.at * slot} y={base + 16} textAnchor="start" className="wr-axis-label">
          {m.label}
        </text>
      ))}
    </svg>
  );
}

// ── The herbarium ─────────────────────────────────────────────────────────

export function Herbarium({ species }: { species: Array<{ id: string; name: string; when: string; rarity: string }> }) {
  const { shown, more } = pressedPlates(species);
  // Up to six sit three to a row; seven or eight sit four to a row, so two rows always leave the card room.
  const cols = shown.length > 6 ? 4 : Math.min(3, shown.length);
  return (
    <div className="wr-herbarium">
      <ul className={`wr-specimens wr-specimens-${cols}`}>
        {shown.map((s, i) => (
          <li key={s.id} className="wr-specimen wr-draw wr-pop" style={delay(0.08 * i)}>
            <div className={`wr-specimen-plate${s.rarity !== "common" ? ` wr-rarity-${s.rarity}` : ""}`}>
              <SpeciesSpriteCard speciesId={s.id} />
            </div>
            <span className="wr-specimen-name">{s.name}</span>
            <span className="wr-soft wr-specimen-when">{s.when}</span>
          </li>
        ))}
      </ul>
      {more > 0 ? <p className="wr-soft wr-more">And {more} more.</p> : null}
    </div>
  );
}

// ── The coach ─────────────────────────────────────────────────────────────

export function Bubbles({ yours, theirs }: { yours: number; theirs: number }) {
  const max = Math.max(yours, theirs, 1);
  const rY = 18 + 42 * Math.sqrt(yours / max);
  const rT = 18 + 42 * Math.sqrt(theirs / max);
  const W = 260;
  const H = 160;
  return (
    <svg className="wr-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`You wrote ${yours} messages; the coach wrote ${theirs}.`}>
      <g transform={`translate(${78} ${H / 2 + 6})`}>
        <g className="wr-draw wr-pop">
        <circle r={rY} className="wr-bubble-you" />
        <path d={`M${-rY * 0.55},${rY * 0.78} L${-rY * 0.95},${rY * 1.12} L${-rY * 0.2},${rY * 0.95} Z`} className="wr-bubble-you" />
        <text textAnchor="middle" y={-2} className="display wr-bubble-n wr-on-you">
          {fmtInt(yours)}
        </text>
        <text textAnchor="middle" y={14} className="wr-bubble-who wr-on-you">
          you
        </text>
        </g>
      </g>
      <g transform={`translate(${W - 78} ${H / 2 - 6})`}>
        <g className="wr-draw wr-pop" style={delay(0.25)}>
        <circle r={rT} className="wr-bubble-coach" />
        <path d={`M${rT * 0.55},${rT * 0.78} L${rT * 0.95},${rT * 1.12} L${rT * 0.2},${rT * 0.95} Z`} className="wr-bubble-coach" />
        <text textAnchor="middle" y={-2} className="display wr-bubble-n">
          {fmtInt(theirs)}
        </text>
        <text textAnchor="middle" y={14} className="wr-bubble-who">
          coach
        </text>
        </g>
      </g>
    </svg>
  );
}

// ── The balance triangle ──────────────────────────────────────────────────

export function BalanceTriangle({ shares }: { shares: { run: number; strength: number; yoga: number } }) {
  const A = [130, 22] as const; // running
  const B = [26, 196] as const; // strength
  const C = [234, 196] as const; // yoga
  const p = (run: number, strength: number, yoga: number) => [A[0] * run + B[0] * strength + C[0] * yoga, A[1] * run + B[1] * strength + C[1] * yoga] as const;
  const [px, py] = p(shares.run, shares.strength, shares.yoga);
  const grid = [0.25, 0.5, 0.75];
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  return (
    <svg className="wr-svg" viewBox="0 0 260 232" role="img" aria-label={`Your mix: running ${pct(shares.run)}, strength ${pct(shares.strength)}, yoga and mobility ${pct(shares.yoga)}.`}>
      <path d={`M${A[0]},${A[1]} L${B[0]},${B[1]} L${C[0]},${C[1]} Z`} className="wr-tri" />
      {grid.map((g) => {
        const l1 = [p(g, 1 - g, 0), p(g, 0, 1 - g)];
        const l2 = [p(1 - g, g, 0), p(0, g, 1 - g)];
        const l3 = [p(1 - g, 0, g), p(0, 1 - g, g)];
        return [l1, l2, l3].map(([s, e], k) => <line key={`${g}-${k}`} x1={s![0]} y1={s![1]} x2={e![0]} y2={e![1]} className="wr-grid" />);
      })}
      <circle cx={130} cy={138} r={2} className="wr-tri-center" />
      <g className="wr-draw wr-pop" style={delay(0.3)}>
        <circle cx={px} cy={py} r={11} className="wr-tri-halo" />
        <circle cx={px} cy={py} r={5.5} className="wr-tri-dot" />
      </g>
      <text x={A[0]} y={A[1] - 8} textAnchor="middle" className="wr-axis-label wr-axis-strong">{`Running ${pct(shares.run)}`}</text>
      <text x={B[0]} y={B[1] + 20} textAnchor="start" className="wr-axis-label wr-axis-strong">{`Strength ${pct(shares.strength)}`}</text>
      <text x={C[0]} y={C[1] + 20} textAnchor="end" className="wr-axis-label wr-axis-strong">{`Yoga ${pct(shares.yoga)}`}</text>
    </svg>
  );
}
