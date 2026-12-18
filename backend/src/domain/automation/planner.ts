import crypto from "node:crypto";
import type { Pool } from "pg";
import { getPool } from "../../shared/db/client.js";
import { getAllSettings } from "../settings/store.js";
import { localDateString, zonedTimeToUtc } from "./time.js";
import {
  resolveAutomationTimezone,
  resolvePostCountPerDay,
  resolvePostWindows,
  type PostWindow,
} from "./windows.js";
import type { PlannedSlot, SlotChannel } from "./types.js";

interface AccountRow {
  id: string;
  display_name?: string | null;
  enabled: boolean;
  auto_post_enabled?: boolean;
  external_account_id?: string | null;
  social_provider?: string | null;
}

export function resolveAutoDispatchEnabled(
  settings?: Record<string, any> | null
): boolean {
  const autoDispatchVal = settings?.auto_dispatch_enabled;
  if (typeof autoDispatchVal === "boolean") {
    return autoDispatchVal;
  }
  if (typeof autoDispatchVal === "string") {
    return autoDispatchVal.toLowerCase() === "true";
  }
  if (
    typeof autoDispatchVal === "object" &&
    autoDispatchVal !== null &&
    "enabled" in autoDispatchVal
  ) {
    return Boolean(autoDispatchVal.enabled);
  }
  if (autoDispatchVal) {
    return Boolean(autoDispatchVal);
  }
  return false;
}

/**
 * Resolves the planned channel for an account:
 * - 'zernio' if external_account_id is present and provider is 'zernio'
 * - 'social' if external_account_id is present and provider is 'postforme'
 * - 'telegram' otherwise
 */
export function resolvePlannedChannel(account: {
  external_account_id?: string | null;
  social_provider?: string | null;
}): SlotChannel {
  const extId = account.external_account_id?.trim();
  if (extId) {
    const provider = account.social_provider?.trim().toLowerCase();
    if (provider === "zernio") return "zernio";
    if (provider === "postforme") return "social";
  }
  return "telegram";
}

/**
 * Deterministically picks a minute inside [windowStart, windowEnd - 1min]
 * based on date, window, account and window boundaries.
 */
export function deterministicSlotTime(input: {
  date: string;
  windowId: string;
  accountId: string;
  windowStart: Date;
  windowEnd: Date;
}): Date {
  const payload = `${input.date}|${input.windowId}|${input.accountId}|${input.windowStart.toISOString()}|${input.windowEnd.toISOString()}`;
  const hash = crypto.createHash("sha256").update(payload).digest();
  const frac = hash.readUInt32BE(0) / 0x100000000;

  const start = input.windowStart.getTime();
  const end = input.windowEnd.getTime() - 60_000;
  const raw = start + Math.floor(frac * (end - start));
  const floored = Math.floor(raw / 60_000) * 60_000;
  return new Date(Math.min(floored, end));
}

export function buildDailyPlan(input: {
  date: string;
  timezone: string;
  enabled: boolean;
  windows: PostWindow[];
  countPerDay: number;
  accounts: Array<{
    id: string;
    display_name?: string | null;
    enabled: boolean;
    auto_post_enabled?: boolean;
    external_account_id?: string | null;
    social_provider?: string | null;
  }>;
}): PlannedSlot[] {
  if (!input.enabled) return [];

  const windows = input.windows.slice(0, input.countPerDay);
  const slots: PlannedSlot[] = [];

  for (const win of windows) {
    const windowStart = zonedTimeToUtc(input.date, win.start, input.timezone);
    const windowEnd = zonedTimeToUtc(input.date, win.end, input.timezone);

    for (const account of input.accounts) {
      const scheduledAt = deterministicSlotTime({
        date: input.date,
        windowId: win.id,
        accountId: account.id,
        windowStart,
        windowEnd,
      });

      slots.push({
        slot_date: input.date,
        window_id: win.id,
        account_id: account.id,
        account_display_name:
          account.display_name && account.display_name !== ""
            ? account.display_name
            : account.id,
        account_enabled: Boolean(account.enabled),
        channel: resolvePlannedChannel(account),
        scheduled_at: scheduledAt,
        window_end: windowEnd,
      });
    }
  }

  slots.sort((a, b) => {
    const timeDiff = a.scheduled_at.getTime() - b.scheduled_at.getTime();
    if (timeDiff !== 0) return timeDiff;
    return a.account_id.localeCompare(b.account_id);
  });

  return slots;
}

export async function loadDailyPlan(options: {
  date?: string;
  pool?: Pool;
  now?: Date;
} = {}): Promise<{
  date: string;
  timezone: string;
  enabled: boolean;
  slots: PlannedSlot[];
}> {
  const p = options.pool || getPool();
  const now = options.now || new Date();
  const allSettings = await getAllSettings(p);
  const timezone = resolveAutomationTimezone(allSettings);
  const date = options.date || localDateString(now, timezone);
  const enabled = resolveAutoDispatchEnabled(allSettings);
  const windows = resolvePostWindows(allSettings);
  const countPerDay = resolvePostCountPerDay(allSettings);

  let accounts: AccountRow[] = [];
  if (enabled) {
    const res = await p.query<AccountRow>(
      `SELECT id, display_name, enabled, auto_post_enabled, external_account_id, social_provider
       FROM accounts
       WHERE enabled = true
         AND auto_post_enabled = true
       ORDER BY created_at ASC, id ASC`
    );
    accounts = res.rows;
  }

  const slots = buildDailyPlan({
    date,
    timezone,
    enabled,
    windows,
    countPerDay,
    accounts,
  });

  return { date, timezone, enabled, slots };
}
