import type { Pool } from "pg";
import { getPool } from "../../shared/db/client.js";
import { getAllSettings } from "../settings/store.js";
import { localDateString } from "./time.js";
import {
  loadDailyPlan,
  resolveAutoDispatchEnabled,
  resolvePlannedChannel,
} from "./planner.js";
import { resolveAutomationTimezone } from "./windows.js";
import type {
  PlannedSlot,
  RoutineSlot,
  SlotChannel,
  SlotStatus,
} from "./types.js";

export type {
  PlannedSlot,
  RoutineSlot,
  SlotChannel,
  SlotStatus,
} from "./types.js";

export interface UpdateSlotInput {
  status?: SlotStatus;
  scheduled_at?: Date;
  window_end?: Date;
  attempts?: number;
  run_id?: string | null;
  last_error?: string | null;
  started_at?: Date | null;
  approved_at?: Date | null;
  finished_at?: Date | null;
}

function mapSlotRow(row: any): RoutineSlot {
  let slotDate: string;
  if (typeof row.slot_date === "string") {
    slotDate = row.slot_date.substring(0, 10);
  } else if (row.slot_date instanceof Date) {
    slotDate = row.slot_date.toISOString().substring(0, 10);
  } else {
    slotDate = String(row.slot_date);
  }

  return {
    id: row.id,
    slot_date: slotDate,
    window_id: row.window_id,
    account_id: row.account_id,
    status: row.status,
    attempts: Number(row.attempts),
    scheduled_at: new Date(row.scheduled_at),
    window_end: new Date(row.window_end),
    run_id: row.run_id ?? null,
    last_error: row.last_error ?? null,
    started_at: row.started_at ? new Date(row.started_at) : null,
    approved_at: row.approved_at ? new Date(row.approved_at) : null,
    finished_at: row.finished_at ? new Date(row.finished_at) : null,
    created_at: new Date(row.created_at),
    updated_at: new Date(row.updated_at),
  };
}

/**
 * Lists persisted slots for a given date sorted by scheduled_at ascending.
 */
export async function listSlotsByDate(
  slotDate: string,
  poolInstance?: Pool
): Promise<RoutineSlot[]> {
  const p = poolInstance || getPool();
  const res = await p.query(
    `SELECT * FROM routine_slots
     WHERE slot_date = $1::date
     ORDER BY scheduled_at ASC, id ASC`,
    [slotDate]
  );
  return res.rows.map(mapSlotRow);
}

/**
 * Gets a persisted slot by its primary key ID.
 */
export async function getSlotById(
  id: string,
  poolInstance?: Pool
): Promise<RoutineSlot | null> {
  const p = poolInstance || getPool();
  const res = await p.query(
    `SELECT * FROM routine_slots WHERE id = $1 LIMIT 1`,
    [id]
  );
  if (!res.rows[0]) return null;
  return mapSlotRow(res.rows[0]);
}

/**
 * Updates a persisted slot by ID.
 */
export async function updateSlot(
  id: string,
  updates: UpdateSlotInput,
  poolInstance?: Pool
): Promise<RoutineSlot | null> {
  const p = poolInstance || getPool();
  const setClauses: string[] = ["updated_at = NOW()"];
  const values: any[] = [id];
  let idx = 2;

  if (updates.status !== undefined) {
    setClauses.push(`status = $${idx++}`);
    values.push(updates.status);
  }
  if (updates.scheduled_at !== undefined) {
    setClauses.push(`scheduled_at = $${idx++}`);
    values.push(updates.scheduled_at);
  }
  if (updates.window_end !== undefined) {
    setClauses.push(`window_end = $${idx++}`);
    values.push(updates.window_end);
  }
  if (updates.attempts !== undefined) {
    setClauses.push(`attempts = $${idx++}`);
    values.push(updates.attempts);
  }
  if (updates.run_id !== undefined) {
    setClauses.push(`run_id = $${idx++}`);
    values.push(updates.run_id);
  }
  if (updates.last_error !== undefined) {
    setClauses.push(`last_error = $${idx++}`);
    values.push(updates.last_error);
  }
  if (updates.started_at !== undefined) {
    setClauses.push(`started_at = $${idx++}`);
    values.push(updates.started_at);
  }
  if (updates.approved_at !== undefined) {
    setClauses.push(`approved_at = $${idx++}`);
    values.push(updates.approved_at);
  }
  if (updates.finished_at !== undefined) {
    setClauses.push(`finished_at = $${idx++}`);
    values.push(updates.finished_at);
  }

  const query = `
    UPDATE routine_slots
    SET ${setClauses.join(", ")}
    WHERE id = $1
    RETURNING *
  `;
  const res = await p.query(query, values);
  if (!res.rows[0]) return null;
  return mapSlotRow(res.rows[0]);
}

/**
 * Expires persisted pending slots (including retry rows) that can no longer be
 * claimed: closed windows and windows with less than 5 minutes remaining.
 */
export async function expirePendingSlots(
  options: { now: Date; slotDate?: string },
  poolInstance?: Pool
): Promise<number> {
  const p = poolInstance || getPool();
  const params: any[] = [options.now];
  let dateFilter = "";
  if (options.slotDate) {
    params.push(options.slotDate);
    dateFilter = " AND slot_date = $2::date";
  }
  const res = await p.query(
    `UPDATE routine_slots
     SET status = 'skipped',
         last_error = CASE
           WHEN window_end <= $1::timestamptz THEN 'janela encerrada'
           ELSE 'janela sem tempo hábil'
         END,
         finished_at = $1::timestamptz,
         updated_at = $1::timestamptz
     WHERE status = 'pending'
       AND window_end < $1::timestamptz + interval '5 minutes'${dateFilter}`,
    params
  );
  return res.rowCount ?? 0;
}

/**
 * Claims the next due slot from the derived daily plan, persisting state only
 * when a slot is actually claimed (pending retry row or new running row).
 * Persisted pending retry rows outside the current plan (removed/changed
 * windows or accounts disabled after the retry was persisted) are also
 * eligible and expire when their window closes or runs out of time.
 */
export async function claimNextSlot(
  options: { now: Date; plan: PlannedSlot[]; slotDate: string },
  poolInstance?: Pool
): Promise<RoutineSlot | null> {
  const p = poolInstance || getPool();
  const now = options.now;
  const slotDate = options.slotDate;

  await expirePendingSlots({ now, slotDate }, p);

  const persisted = await listSlotsByDate(slotDate, p);
  const existingByKey = new Map<string, RoutineSlot>();
  for (const row of persisted) {
    existingByKey.set(`${row.window_id}|${row.account_id}`, row);
  }

  const candidates: Array<{
    planned?: PlannedSlot;
    existing?: RoutineSlot;
    account_id: string;
    window_id: string;
    effectiveTime: Date;
  }> = [];
  const planKeys = new Set<string>();

  for (const planned of options.plan) {
    const key = `${planned.window_id}|${planned.account_id}`;
    planKeys.add(key);
    const existing = existingByKey.get(key);
    if (existing && existing.status !== "pending") continue;
    candidates.push({
      planned,
      existing,
      account_id: planned.account_id,
      window_id: planned.window_id,
      effectiveTime: existing ? existing.scheduled_at : planned.scheduled_at,
    });
  }

  for (const row of persisted) {
    if (row.status !== "pending") continue;
    const key = `${row.window_id}|${row.account_id}`;
    if (planKeys.has(key)) continue;
    candidates.push({
      existing: row,
      account_id: row.account_id,
      window_id: row.window_id,
      effectiveTime: row.scheduled_at,
    });
  }

  candidates.sort((a, b) => {
    const timeDiff = a.effectiveTime.getTime() - b.effectiveTime.getTime();
    if (timeDiff !== 0) return timeDiff;
    const accountDiff = a.account_id.localeCompare(b.account_id);
    if (accountDiff !== 0) return accountDiff;
    return a.window_id.localeCompare(b.window_id);
  });

  for (const candidate of candidates) {
    const { planned, existing } = candidate;

    if (existing) {
      if (existing.scheduled_at.getTime() > now.getTime()) continue;
      if (existing.window_end.getTime() - now.getTime() < 5 * 60 * 1000) {
        continue;
      }

      const res = await p.query(
        `UPDATE routine_slots
         SET status = 'running',
             attempts = attempts + 1,
             started_at = $1,
             updated_at = $1
         WHERE id = $2
           AND status = 'pending'
           AND scheduled_at <= $1
           AND window_end - $1 >= interval '5 minutes'
         RETURNING *`,
        [now, existing.id]
      );
      if (res.rows[0]) return mapSlotRow(res.rows[0]);
      continue;
    }

    if (!planned) continue;

    if (planned.scheduled_at.getTime() > now.getTime()) continue;
    if (planned.window_end.getTime() - now.getTime() < 5 * 60 * 1000) {
      continue;
    }

    const res = await p.query(
      `INSERT INTO routine_slots (
         slot_date, window_id, account_id, status, attempts,
         scheduled_at, window_end, started_at, updated_at
       ) VALUES ($1, $2, $3, 'running', 1, $4, $5, $6, $6)
       ON CONFLICT (slot_date, window_id, account_id) DO NOTHING
       RETURNING *`,
      [
        slotDate,
        planned.window_id,
        planned.account_id,
        planned.scheduled_at,
        planned.window_end,
        now,
      ]
    );
    if (res.rows[0]) return mapSlotRow(res.rows[0]);
  }

  return null;
}

export async function expireAwaitingApprovalSlots(
  options: { now: Date },
  poolInstance?: Pool
): Promise<number> {
  const p = poolInstance || getPool();
  const res = await p.query(
    `UPDATE routine_slots
     SET status = 'skipped',
         last_error = 'aprovação expirada',
         finished_at = $1,
         updated_at = $1
     WHERE status = 'awaiting_approval'
       AND window_end < $1`,
    [options.now]
  );
  return res.rowCount ?? 0;
}

/**
 * Recovers stuck running slots.
 * - If isBoot: marks all running slots as failed ('processo reiniciou durante a execução').
 * - Otherwise: marks running slots older than timeoutMinutes as failed ('execução travada').
 */
export async function failStaleRunningSlots(
  options: { timeoutMinutes?: number; isBoot?: boolean; now?: Date },
  poolInstance?: Pool
): Promise<number> {
  const p = poolInstance || getPool();
  const now = options.now || new Date();
  if (options.isBoot) {
    const res = await p.query(
      `UPDATE routine_slots
       SET status = 'failed',
           last_error = 'processo reiniciou durante a execução',
           finished_at = $1,
           updated_at = $1
       WHERE status = 'running'`,
      [now]
    );
    return res.rowCount ?? 0;
  }

  const timeoutMinutes = options.timeoutMinutes ?? 15;
  const cutoff = new Date(now.getTime() - timeoutMinutes * 60 * 1000);
  const res = await p.query(
    `UPDATE routine_slots
     SET status = 'failed',
         last_error = 'execução travada',
         finished_at = $1,
         updated_at = $1
     WHERE status = 'running'
       AND started_at < $2`,
    [now, cutoff]
  );
  return res.rowCount ?? 0;
}

/**
 * Gets a persisted slot linked to a carousel run via routine_slots.run_id.
 */
export async function getSlotByRunId(
  runId: string,
  poolInstance?: Pool
): Promise<RoutineSlot | null> {
  const p = poolInstance || getPool();
  const res = await p.query(
    `SELECT * FROM routine_slots
     WHERE run_id = $1
     LIMIT 1`,
    [runId]
  );
  if (!res.rows[0]) return null;
  return mapSlotRow(res.rows[0]);
}

/**
 * Handles retry for a slot:
 * - If attempts < 2 and now + 5min < window_end: sets pending, scheduled_at = now + 5min.
 * - Otherwise: sets failed, finished_at = now.
 */
export async function handleSlotRetry(
  slot: RoutineSlot,
  errorMessage: string,
  now: Date,
  poolInstance?: Pool
): Promise<void> {
  const p = poolInstance || getPool();
  const retryTime = new Date(now.getTime() + 5 * 60 * 1000);
  if (slot.attempts < 2 && retryTime.getTime() < slot.window_end.getTime()) {
    await updateSlot(
      slot.id,
      {
        status: "pending",
        scheduled_at: retryTime,
        last_error: errorMessage,
      },
      p
    );
  } else {
    await updateSlot(
      slot.id,
      {
        status: "failed",
        last_error: errorMessage,
        finished_at: now,
      },
      p
    );
  }
}

export interface AutomationScheduleSlot {
  id: string;
  window_id: string;
  account_id: string;
  account_display_name: string;
  account_enabled: boolean;
  channel: SlotChannel;
  scheduled_at: string;
  window_end: string;
  status: SlotStatus;
  attempts: number;
  run_id: string | null;
  run_status: string | null;
  post_status: string | null;
  last_error: string | null;
}

export interface AutomationScheduleResponse {
  date: string;
  timezone: string;
  enabled: boolean;
  slots: AutomationScheduleSlot[];
}

export function isValidDateString(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const parts = s.split("-").map(Number);
  const year = parts[0];
  const month = parts[1];
  const day = parts[2];
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

const MIN_CLAIM_MARGIN_MS = 5 * 60 * 1000;

function withPendingWindowState(
  slot: AutomationScheduleSlot,
  now: Date
): AutomationScheduleSlot {
  if (slot.status !== "pending") return slot;
  const remainingMs = new Date(slot.window_end).getTime() - now.getTime();
  if (remainingMs <= 0) {
    return { ...slot, status: "skipped", last_error: "janela encerrada" };
  }
  if (remainingMs < MIN_CLAIM_MARGIN_MS) {
    return { ...slot, status: "skipped", last_error: "janela sem tempo hábil" };
  }
  return slot;
}

export async function getAutomationSchedule(
  options: { date?: string; pool?: Pool; now?: Date } = {}
): Promise<AutomationScheduleResponse> {
  const p = options.pool || getPool();
  const now = options.now || new Date();
  const allSettings = await getAllSettings(p);

  const tz = resolveAutomationTimezone(allSettings);
  const enabled = resolveAutoDispatchEnabled(allSettings);

  const today = localDateString(now, tz);
  const dateStr = options.date || today;

  const persistedRes = await p.query(
    `SELECT
       s.id,
       s.window_id,
       s.account_id,
       COALESCE(NULLIF(a.display_name, ''), a.id, s.account_id) AS account_display_name,
       COALESCE(a.enabled, true) AS account_enabled,
       a.external_account_id,
       a.social_provider,
       s.scheduled_at,
       s.window_end,
       s.status,
       s.attempts,
       s.run_id,
       r.status AS run_status,
       tp.publish_status AS post_status,
       s.last_error
     FROM routine_slots s
     LEFT JOIN accounts a ON a.id = s.account_id
     LEFT JOIN carousel_runs r ON r.id = s.run_id
     LEFT JOIN tiktok_posts tp ON tp.run_id = s.run_id
     WHERE s.slot_date = $1::date
     ORDER BY s.scheduled_at ASC, s.id ASC`,
    [dateStr]
  );

  const persistedSlots: AutomationScheduleSlot[] = persistedRes.rows.map(
    (row) => ({
      id: row.id,
      window_id: row.window_id,
      account_id: row.account_id,
      account_display_name: row.account_display_name,
      account_enabled: Boolean(row.account_enabled),
      channel: resolvePlannedChannel({
        external_account_id: row.external_account_id,
        social_provider: row.social_provider,
      }),
      scheduled_at: new Date(row.scheduled_at).toISOString(),
      window_end: new Date(row.window_end).toISOString(),
      status: row.status,
      attempts: Number(row.attempts),
      run_id: row.run_id ?? null,
      run_status: row.run_status ?? null,
      post_status: row.post_status ?? null,
      last_error: row.last_error ?? null,
    })
  );

  // Past dates return only persisted state; never recalculate history with
  // the current configuration.
  if (dateStr < today) {
    return {
      date: dateStr,
      timezone: tz,
      enabled,
      slots: persistedSlots,
    };
  }

  const dailyPlan = await loadDailyPlan({ date: dateStr, pool: p, now });

  const persistedByKey = new Map<string, AutomationScheduleSlot>();
  for (const slot of persistedSlots) {
    persistedByKey.set(`${slot.window_id}|${slot.account_id}`, slot);
  }

  const slots: AutomationScheduleSlot[] = [];
  const usedPersistedKeys = new Set<string>();

  for (const planned of dailyPlan.slots) {
    const key = `${planned.window_id}|${planned.account_id}`;
    const existing = persistedByKey.get(key);
    if (existing) {
      slots.push(withPendingWindowState(existing, now));
      usedPersistedKeys.add(key);
      continue;
    }

    let status: SlotStatus = "pending";
    let lastError: string | null = null;
    const remainingMs = planned.window_end.getTime() - now.getTime();
    if (remainingMs <= 0) {
      status = "skipped";
      lastError = "janela encerrada";
    } else if (remainingMs < MIN_CLAIM_MARGIN_MS) {
      status = "skipped";
      lastError = "janela sem tempo hábil";
    }

    slots.push({
      id: `planned:${dateStr}:${planned.window_id}:${planned.account_id}`,
      window_id: planned.window_id,
      account_id: planned.account_id,
      account_display_name: planned.account_display_name,
      account_enabled: planned.account_enabled,
      channel: planned.channel,
      scheduled_at: planned.scheduled_at.toISOString(),
      window_end: planned.window_end.toISOString(),
      status,
      attempts: 0,
      run_id: null,
      run_status: null,
      post_status: null,
      last_error: lastError,
    });
  }

  for (const slot of persistedSlots) {
    const key = `${slot.window_id}|${slot.account_id}`;
    if (!usedPersistedKeys.has(key)) {
      slots.push(withPendingWindowState(slot, now));
    }
  }

  slots.sort((a, b) => {
    const timeDiff =
      new Date(a.scheduled_at).getTime() - new Date(b.scheduled_at).getTime();
    if (timeDiff !== 0) return timeDiff;
    return a.id.localeCompare(b.id);
  });

  return {
    date: dateStr,
    timezone: tz,
    enabled,
    slots,
  };
}
