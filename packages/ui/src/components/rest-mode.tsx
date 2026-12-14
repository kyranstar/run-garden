import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@rg/api-client";
import { Banner, formatDayShort } from "../components.js";

/** The garden payload's rest mode (`GET /api/garden` → `restMode`); off when an old cached payload lacks it. */
export function restModeOf(data: Record<string, unknown> | undefined): { active: boolean; until: string | null } {
  return (data?.restMode as { active: boolean; until: string | null } | undefined) ?? { active: false, until: null };
}

/**
 * Start or end rest mode: one control, in Settings → Garden and in the garden's own drawer, so the words and the
 * call (`POST /api/garden/rest-mode`, `api.gardenRestMode`) can't drift apart. It reads the same `["garden"]` query
 * the garden screen does, and a change refetches it, so the scene's "Rest mode — nothing declines" line follows.
 * `small` draws the buttons at the drawer's size.
 */
export function RestModeControls({ small = false }: { small?: boolean }) {
  const qc = useQueryClient();
  const garden = useQuery({ queryKey: ["garden"], queryFn: api.garden });
  const [untilDate, setUntilDate] = useState("");
  const inputId = useId();
  const rest = restModeOf(garden.data);
  const toggle = useMutation({
    mutationFn: (next: boolean) => api.gardenRestMode(next, next ? untilDate || null : null),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["garden"] }),
  });
  const btn = small ? "btn btn-small" : "btn";
  return rest.active ? (
    <div className="stack">
      <Banner kind="info">
        Rest mode is active — your garden is peacefully dormant and won't decline.
        {rest.until ? ` Until ${formatDayShort(rest.until)}.` : ""}
      </Banner>
      <button type="button" className={btn} disabled={toggle.isPending} onClick={() => toggle.mutate(false)}>
        End rest mode
      </button>
    </div>
  ) : (
    <div className="stack">
      <p className="muted">
        For injury, illness, travel, or a planned break: pause all garden decline. No reasons asked.
      </p>
      <div className="field">
        <label htmlFor={inputId}>Optional end date</label>
        <input id={inputId} type="date" value={untilDate} onChange={(e) => setUntilDate(e.target.value)} />
      </div>
      <button type="button" className={btn} disabled={toggle.isPending} onClick={() => toggle.mutate(true)}>
        Start rest mode
      </button>
    </div>
  );
}
