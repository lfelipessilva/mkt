import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { runMigrations } from '../../src/shared/db/migrate.js';

const { Pool } = pg;

describe('Automation schema: routine_slots', { timeout: 60000 }, () => {
  let container: StartedPostgreSqlContainer | null = null;
  let pool: pg.Pool;

  before(async () => {
    let connectionString = process.env.DATABASE_URL;

    if (!connectionString) {
      container = await new PostgreSqlContainer('postgres:16-alpine').start();
      connectionString = container.getConnectionUri();
    }

    pool = new Pool({ connectionString });
  });

  after(async () => {
    if (pool) {
      await pool.end();
    }
    if (container) {
      await container.stop();
    }
  });

  it('creates routine_slots with expected columns, check, indexes, unique and drops legacy schema', async () => {
    await runMigrations(pool);

    const colsRes = await pool.query<{ column_name: string; data_type: string; is_nullable: string }>(`
      SELECT column_name, data_type, is_nullable
      FROM information_schema.columns
      WHERE table_name = 'routine_slots';
    `);
    const cols = new Map(colsRes.rows.map((r) => [r.column_name, r]));

    for (const col of [
      'id',
      'slot_date',
      'window_id',
      'account_id',
      'status',
      'attempts',
      'scheduled_at',
      'window_end',
      'run_id',
      'last_error',
      'started_at',
      'approved_at',
      'finished_at',
      'created_at',
      'updated_at',
    ]) {
      assert.ok(cols.has(col), `routine_slots should have ${col} column`);
    }
    assert.equal(cols.has('channel'), false, 'routine_slots should not store channel');

    assert.equal(cols.get('slot_date')?.is_nullable, 'NO');
    assert.equal(cols.get('window_id')?.is_nullable, 'NO');
    assert.equal(cols.get('account_id')?.is_nullable, 'NO');
    assert.equal(cols.get('status')?.is_nullable, 'NO');
    assert.equal(cols.get('attempts')?.is_nullable, 'NO');
    assert.equal(cols.get('scheduled_at')?.is_nullable, 'NO');
    assert.equal(cols.get('window_end')?.is_nullable, 'NO');
    assert.equal(cols.get('run_id')?.is_nullable, 'YES');

    const indexRes = await pool.query<{ indexname: string }>(`
      SELECT indexname FROM pg_indexes WHERE tablename = 'routine_slots';
    `);
    const indices = new Set(indexRes.rows.map((r) => r.indexname));
    assert.ok(indices.has('routine_slots_status_due'), 'routine_slots_status_due should exist');
    assert.ok(indices.has('routine_slots_date'), 'routine_slots_date should exist');

    const uniqueRes = await pool.query<{ def: string }>(`
      SELECT pg_get_constraintdef(c.oid) AS def
      FROM pg_constraint c
      JOIN pg_class t ON c.conrelid = t.oid
      WHERE t.relname = 'routine_slots' AND c.contype = 'u';
    `);
    assert.ok(
      uniqueRes.rows.some((r) =>
        /\(slot_date,\s*window_id,\s*account_id\)/.test(r.def)
      ),
      'routine_slots should have unique (slot_date, window_id, account_id)'
    );

    const checkRes = await pool.query<{ def: string }>(`
      SELECT pg_get_constraintdef(c.oid) AS def
      FROM pg_constraint c
      JOIN pg_class t ON c.conrelid = t.oid
      WHERE t.relname = 'routine_slots' AND c.contype = 'c';
    `);
    const statusCheck = checkRes.rows.map((r) => r.def).join('\n');
    for (const status of [
      'pending',
      'running',
      'awaiting_approval',
      'done',
      'failed',
      'skipped',
    ]) {
      assert.ok(statusCheck.includes(`'${status}'`), `status check should include ${status}`);
    }

    const legacyTableRes = await pool.query(`
      SELECT to_regclass('public.auto_post_slots') AS tbl;
    `);
    assert.equal(legacyTableRes.rows[0].tbl, null, 'auto_post_slots should not exist');

    const oldRunColRes = await pool.query<{ column_name: string }>(`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_name = 'carousel_runs' AND column_name = 'auto_post_slot_id';
    `);
    assert.equal(oldRunColRes.rows.length, 0, 'carousel_runs.auto_post_slot_id should not exist');
  });
});
