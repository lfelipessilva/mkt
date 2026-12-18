import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { runMigrations } from '../../src/shared/db/migrate.js';

const { Pool } = pg;

describe('Migration 004: auto_post_schedule remnants after 016', { timeout: 60000 }, () => {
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

  it('keeps account auto_post_enabled and tiktok_posts.notified_at, and drops legacy slot table/column', async () => {
    await runMigrations(pool);

    // 1. Verify accounts has auto_post_enabled
    const accountColsRes = await pool.query<{ column_name: string; column_default: string }>(`
      SELECT column_name, column_default
      FROM information_schema.columns
      WHERE table_name = 'accounts' AND column_name = 'auto_post_enabled';
    `);
    assert.equal(accountColsRes.rows.length, 1, 'accounts should have auto_post_enabled column');

    // 2. Verify tiktok_posts has notified_at
    const postColsRes = await pool.query<{ column_name: string }>(`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_name = 'tiktok_posts' AND column_name = 'notified_at';
    `);
    assert.equal(postColsRes.rows.length, 1, 'tiktok_posts should have notified_at column');

    // 3. Legacy materialized slot table and run link are gone after 016
    const legacyTableRes = await pool.query(`
      SELECT to_regclass('public.auto_post_slots') AS tbl;
    `);
    assert.equal(legacyTableRes.rows[0].tbl, null, 'auto_post_slots should not exist');

    const runColsRes = await pool.query<{ column_name: string }>(`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_name = 'carousel_runs' AND column_name = 'auto_post_slot_id';
    `);
    assert.equal(runColsRes.rows.length, 0, 'carousel_runs should not have auto_post_slot_id');
  });
});
