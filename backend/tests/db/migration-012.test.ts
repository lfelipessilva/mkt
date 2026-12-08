import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { runMigrations } from '../../src/shared/db/migrate.js';

const { Pool } = pg;

describe('Migration 012: comment_inbox_state', { timeout: 60000 }, () => {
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

  it('applies migration 012 and creates comment_inbox_state with its counters', async () => {
    await runMigrations(pool);

    const tableRes = await pool.query(
      `SELECT to_regclass('public.comment_inbox_state') as tbl;`
    );
    assert.ok(tableRes.rows[0].tbl, 'comment_inbox_state should exist');

    const colsRes = await pool.query<{ column_name: string }>(`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_name = 'comment_inbox_state';
    `);
    const columns = new Set(colsRes.rows.map((row) => row.column_name));
    for (const expected of [
      'account_id',
      'post_id',
      'known_comment_count',
      'seen_comment_count',
      'last_notified_comment_count',
      'last_comment_text',
    ]) {
      assert.ok(columns.has(expected), `comment_inbox_state should have ${expected}`);
    }
  });
});
