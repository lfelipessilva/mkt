export type SlotStatus =
  | "pending"
  | "running"
  | "awaiting_approval"
  | "done"
  | "failed"
  | "skipped";

export type SlotChannel = "zernio" | "telegram" | "social";

export interface PlannedSlot {
  slot_date: string;
  window_id: string;
  account_id: string;
  account_display_name: string;
  account_enabled: boolean;
  channel: SlotChannel;
  scheduled_at: Date;
  window_end: Date;
}

export interface RoutineSlot {
  id: string;
  slot_date: string;
  window_id: string;
  account_id: string;
  status: SlotStatus;
  attempts: number;
  scheduled_at: Date;
  window_end: Date;
  run_id: string | null;
  last_error: string | null;
  started_at: Date | null;
  approved_at: Date | null;
  finished_at: Date | null;
  created_at: Date;
  updated_at: Date;
}
