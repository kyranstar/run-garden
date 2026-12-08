/**
 * Run Garden Wrapped: the year as a story, one slide at a time (`wrapped-model.ts` decides the slides and their words;
 * `wrapped-viz.tsx` draws). Tap the right of the screen (or →, space) for the next slide, the left (or ←) for the one
 * before; swipe works too; Escape closes. Only the slide on screen is mounted, so each draws in as it arrives.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { api } from "@rg/api-client";
import type { WrappedDto } from "@rg/domain";
import { useUnits, useWeightUnit } from "../../use-units.js";
import { SpeciesSpriteCard } from "../codex.js";
import { wrappedSlides, type WrappedSlide } from "./wrapped-model.js";
import {
  BalanceTriangle,
  BedtimeStrip,
  Bubbles,
  HeartLine,
  Herbarium,
  Legend,
  Medals,
  MonthColumns,
  Mountains,
  StartClock,
  Thermometer,
  Things,
  TopBars,
  WallCalendar,
  WeekdayBars,
  WordFlow,
  YearRing,
} from "./wrapped-viz.js";

export function WrappedScreen({ year }: { year?: number }) {
  const q = useQuery({ queryKey: ["wrapped", year ?? "season"], queryFn: () => api.wrapped(year), staleTime: 10 * 60_000 });
  const units = useUnits();
  const weightUnit = useWeightUnit();
  const navigate = useNavigate();
  const close = useCallback(() => (window.history.length > 1 ? navigate(-1) : navigate("/")), [navigate]);

  if (q.isLoading) return <Frame ground="night" onClose={close} status="Gathering your year" />;
  if (q.isError || !q.data) {
    return (
      <Frame ground="night" onClose={close}>
        <div className="wr-status">
          <p className="wr-line">Couldn't gather your year.</p>
          <button type="button" className="wr-btn" onClick={() => q.refetch()}>
            Try again
          </button>
        </div>
      </Frame>
    );
  }
  return <Story data={q.data} units={units} weightUnit={weightUnit} onClose={close} onHome={() => navigate("/")} />;
}

function Frame({ ground, onClose, status, children }: { ground: string; onClose: () => void; status?: string; children?: ReactNode }) {
  return (
    <div className={`wr-stage wr-ground-${ground}`}>
      <div className="wr-panel">
        <div className="wr-top">
          <span />
          <button type="button" className="wr-close" onClick={onClose} aria-label="Close Wrapped">
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden>
              <path d="M3 3 L13 13 M13 3 L3 13" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        {status ? <p className="wr-status wr-line" role="status">{status}</p> : children}
      </div>
    </div>
  );
}

/** The story itself, given the year (exported for its tests). */
export function WrappedStory(props: Parameters<typeof Story>[0]) {
  return <Story {...props} />;
}

function Story({
  data,
  units,
  weightUnit,
  onClose,
  onHome,
}: {
  data: WrappedDto;
  units: "km" | "mi";
  weightUnit: "kg" | "lb";
  onClose: () => void;
  onHome: () => void;
}) {
  const slides = useMemo(() => wrappedSlides(data, { units, weightUnit }), [data, units, weightUnit]);
  const [at, setAt] = useState(0);
  const slide = slides[Math.min(at, slides.length - 1)]!;
  const next = useCallback(() => setAt((i) => Math.min(slides.length - 1, i + 1)), [slides.length]);
  const prev = useCallback(() => setAt((i) => Math.max(0, i - 1)), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight" || e.key === " " || e.key === "PageDown") {
        e.preventDefault();
        next();
      } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
        e.preventDefault();
        prev();
      } else if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [next, prev, onClose]);

  // The page behind the story keeps its colour in step with the slide (the iPhone's status bar reads it).
  useEffect(() => {
    const meta = document.querySelector('meta[name="theme-color"]');
    const before = meta?.getAttribute("content") ?? null;
    const bg = getComputedStyle(document.querySelector(".wr-panel") ?? document.body).backgroundColor;
    if (meta && bg) meta.setAttribute("content", bg);
    return () => {
      if (meta && before !== null) meta.setAttribute("content", before);
    };
  }, [slide.ground]);

  const touch = useRef<{ x: number; y: number } | null>(null);
  const onTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0];
    if (t) touch.current = { x: t.clientX, y: t.clientY };
  };
  const onTouchEnd = (e: React.TouchEvent) => {
    const start = touch.current;
    touch.current = null;
    const t = e.changedTouches[0];
    if (!start || !t) return;
    const dx = t.clientX - start.x;
    if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(t.clientY - start.y)) {
      e.preventDefault();
      if (dx < 0) next();
      else prev();
    }
  };

  return (
    <div className={`wr-stage wr-ground-${slide.ground}`} onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
      <div className="wr-panel">
        <div className="wr-top">
          <ol className="wr-progress" aria-label={`Slide ${at + 1} of ${slides.length}`}>
            {slides.map((s, i) => (
              <li key={s.id} className={i < at ? "wr-seg wr-seg-done" : i === at ? "wr-seg wr-seg-now" : "wr-seg"} />
            ))}
          </ol>
          <button type="button" className="wr-close" onClick={onClose} aria-label="Close Wrapped">
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden>
              <path d="M3 3 L13 13 M13 3 L3 13" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        <button type="button" className="wr-tap wr-tap-prev" onClick={prev} aria-label="Previous slide" disabled={at === 0} />
        <button type="button" className="wr-tap wr-tap-next" onClick={next} aria-label="Next slide" disabled={at === slides.length - 1} />
        <section key={slide.id} className={`wr-slide wr-slide-${slide.kind}`} aria-live="polite" aria-roledescription="slide">
          <SlideBody slide={slide} onAgain={() => setAt(0)} onHome={onHome} />
        </section>
      </div>
    </div>
  );
}

function Head({ big, line, size }: { big: string; line?: string | null; size?: "xl" | "l" | "m" }) {
  return (
    <header className="wr-head">
      <h1 className={`display wr-big wr-big-${size ?? (big.length > 14 ? "m" : big.length > 8 ? "l" : "xl")}`}>{big}</h1>
      {line ? <p className="wr-line">{line}</p> : null}
    </header>
  );
}

const Foot = ({ text }: { text: string | null }) => (text ? <p className="wr-foot">{text}</p> : null);

function SlideBody({ slide, onAgain, onHome }: { slide: WrappedSlide; onAgain: () => void; onHome: () => void }) {
  switch (slide.kind) {
    case "intro":
      return (
        <>
          <div className="wr-intro">
            {slide.speciesId ? (
              <div className="wr-intro-plant wr-draw wr-rise">
                <SpeciesSpriteCard speciesId={slide.speciesId} />
              </div>
            ) : (
              <Sprout />
            )}
            <h1 className="display wr-year">{slide.year}</h1>
            <p className="wr-line">{slide.line}</p>
          </div>
          <Foot text={slide.foot} />
          <p className="wr-hint">Tap to begin</p>
        </>
      );
    case "ring":
      return (
        <>
          <Head big={slide.big} line={slide.line} />
          <div className="wr-viz">
            <YearRing days={slide.days} daysInYear={slide.daysInYear} year={slide.year} />
          </div>
          <Legend items={slide.legend} />
        </>
      );
    case "months":
      return (
        <>
          <Head big={slide.big} line={slide.line} />
          <div className="wr-viz">
            <MonthColumns hours={slide.hours} peak={slide.peak} />
          </div>
          <Legend items={slide.legend} />
          <Foot text={slide.foot} />
        </>
      );
    case "distance":
      return (
        <>
          <Head big={slide.big} line={slide.line} />
          <div className="wr-viz">
            <Medals marathons={slide.marathons} />
          </div>
          <Foot text={slide.foot} />
        </>
      );
    case "climb":
      return (
        <>
          <Head big={slide.big} line={slide.line} />
          <div className="wr-viz">
            <Mountains everests={slide.everests} />
          </div>
          <Foot text={slide.foot} />
        </>
      );
    case "clock":
      return (
        <>
          <Head big={slide.big} line={slide.line} size="l" />
          <div className="wr-viz">
            <StartClock starts={slide.starts} />
          </div>
          <Legend items={slide.legend} />
          <Foot text={slide.foot} />
        </>
      );
    case "weekdays":
      return (
        <>
          <Head big={slide.big} line={slide.line} />
          <div className="wr-viz">
            <WeekdayBars counts={slide.counts} top={slide.top} />
          </div>
          <Foot text={slide.foot} />
        </>
      );
    case "calendar":
      return (
        <>
          <Head big={slide.big} line={slide.line} />
          <div className="wr-viz">
            <WallCalendar cells={slide.cells} />
          </div>
          <Foot text={slide.foot} />
        </>
      );
    case "records":
    case "races":
      return (
        <>
          <Head big={slide.big} size="l" />
          <dl className="wr-records">
            {slide.rows.map((r, i) => (
              <div key={r.label + r.when} className="wr-record wr-draw wr-fade" style={{ ["--d" as string]: `${0.15 * i}s` }}>
                <dt>{r.label}</dt>
                <dd className="display wr-record-value">{r.value}</dd>
                <dd className="wr-soft">{r.when}</dd>
              </div>
            ))}
          </dl>
        </>
      );
    case "weather":
      return (
        <>
          <Head big={slide.big} line={slide.line} />
          <div className="wr-viz">
            <Thermometer temps={slide.temps} unit={slide.unit} coldest={slide.coldest} hottest={slide.hottest} />
          </div>
          <Foot text={slide.foot} />
        </>
      );
    case "body":
      return (
        <dl className="wr-counters">
          {slide.rows.map((r, i) => (
            <div key={r.label} className="wr-counter wr-draw wr-fade" style={{ ["--d" as string]: `${0.35 * i}s` }}>
              <dt className="display wr-counter-value">{r.value}</dt>
              <dd className="wr-line">{r.label}</dd>
            </div>
          ))}
        </dl>
      );
    case "heart":
      return (
        <>
          <Head big={slide.big} line={slide.line} />
          <div className="wr-viz">
            <HeartLine months={slide.months} />
          </div>
          <Foot text={slide.foot} />
        </>
      );
    case "strength":
      return (
        <>
          <Head big={slide.big} line={slide.line} />
          <div className="wr-viz wr-viz-stack">
            {slide.things ? <Things icon={slide.things.icon} count={slide.things.count} /> : null}
            <TopBars rows={slide.top} />
          </div>
        </>
      );
    case "moves":
      return (
        <>
          <Head big={slide.big} line={slide.line} />
          <div className="wr-viz">
            <WordFlow words={slide.words} />
          </div>
        </>
      );
    case "sleep":
      return (
        <>
          <Head big={slide.big} line={slide.line} />
          <div className="wr-viz">
            <BedtimeStrip bedtimes={slide.bedtimes} usual={slide.usual} />
          </div>
          <Foot text={slide.foot} />
        </>
      );
    case "garden":
      return (
        <>
          <Head big={slide.big} line={slide.line} />
          <div className={`wr-viz${slide.species.length > 6 ? " wr-viz-top" : ""}`}>{slide.species.length > 0 ? <Herbarium species={slide.species} /> : <Sprout />}</div>
          <Foot text={slide.foot} />
        </>
      );
    case "coach":
      return (
        <>
          <Head big={slide.big} line={slide.line} />
          <div className="wr-viz">
            <Bubbles yours={slide.yours} theirs={slide.theirs} />
          </div>
          <Foot text={slide.foot} />
        </>
      );
    case "balance":
      return (
        <>
          <Head big={slide.big} line={slide.line} size="l" />
          <div className="wr-viz">
            <BalanceTriangle shares={slide.shares} />
          </div>
          <Foot text={slide.foot} />
        </>
      );
    case "outro":
      return (
        <div className="wr-outro">
          <Head big={slide.big} line={slide.line} size="l" />
          {slide.stats.length > 0 ? (
            <dl className="wr-stats">
              {slide.stats.map((s) => (
                <div key={s.label}>
                  <dt className="display wr-stat-value">{s.value}</dt>
                  <dd className="wr-soft">{s.label}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          {slide.persona ? <p className="display wr-persona">{slide.persona}</p> : null}
          <div className="wr-actions">
            <button type="button" className="wr-btn" onClick={onHome}>
              Back to the garden
            </button>
            <button type="button" className="wr-btn wr-btn-quiet" onClick={onAgain}>
              Watch again
            </button>
          </div>
        </div>
      );
  }
}

function Sprout() {
  return (
    <svg className="wr-sprout wr-draw wr-rise" viewBox="0 0 60 70" aria-hidden>
      <path d="M30,68 C30,50 30,40 30,30" className="wr-sprout-stem" />
      <path d="M30,38 C22,36 14,30 12,20 C22,20 29,26 30,38 Z" className="wr-sprout-leaf" />
      <path d="M30,30 C36,26 44,18 46,8 C36,10 30,18 30,30 Z" className="wr-sprout-leaf" />
    </svg>
  );
}
