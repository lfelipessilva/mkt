import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { runMigrations } from '../../src/shared/db/migrate.js';

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, '../../migrations');

const RUN_WITH_BODY = '00000000-0000-0000-0000-000000000101';
const RUN_WITH_SEED = '00000000-0000-0000-0000-000000000102';
const SLOT_DONE = '00000000-0000-0000-0000-000000000201';
const SLOT_RUNNING = '00000000-0000-0000-0000-000000000202';
const SLOT_RETRY = '00000000-0000-0000-0000-000000000203';
const SLOT_PENDING = '00000000-0000-0000-0000-000000000204';
const SLOT_SKIPPED = '00000000-0000-0000-0000-000000000205';
const MEDIA_ASSET = '00000000-0000-0000-0000-000000000301';
const TIKTOK_POST = '00000000-0000-0000-0000-000000000401';

describe('Legacy data migration (001-011 -> 016)', { timeout: 60000 }, () => {
  let container: StartedPostgreSqlContainer | null = null;
  let pool: pg.Pool;
  let tempRoot: string;

  before(async () => {
    let connectionString = process.env.TEST_DATABASE_URL;

    if (!connectionString) {
      container = await new PostgreSqlContainer('postgres:16-alpine').start();
      connectionString = container.getConnectionUri();
    }

    pool = new Pool({ connectionString });

    const allFiles = (await fs.readdir(migrationsDir))
      .filter((file) => file.endsWith('.sql'))
      .sort((a, b) => a.localeCompare(b));

    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'legacy-migrations-'));
    const dir011 = path.join(tempRoot, 'dir011');
    const allDir = path.join(tempRoot, 'all');
    await fs.mkdir(dir011);
    await fs.mkdir(allDir);

    for (const file of allFiles) {
      await fs.copyFile(path.join(migrationsDir, file), path.join(allDir, file));
      if (file < '012') {
        await fs.copyFile(path.join(migrationsDir, file), path.join(dir011, file));
      }
    }

    await runMigrations(pool, dir011);

    // Legacy content tables (archetypes with duplicates across scopes, baits
    // including a duplicate body within the same scope and a family value).
    await pool.query(`
      INSERT INTO accounts (id, persona, role) VALUES ('acc-1', 'persona', 'single_man');
    `);
    await pool.query(`
      INSERT INTO archetypes (scope, title, sort_order) VALUES
        ('shared', 'Arquétipo A', 1),
        ('listo', 'Arquétipo B', 2);
    `);
    await pool.query(`
      INSERT INTO baits (scope, body, sort_order, family) VALUES
        ('shared', 'Bait repetido', 1, NULL),
        ('shared', 'Bait repetido', 2, NULL),
        ('listo', 'Bait com família', 1, 'tempo');
    `);

    // Runs: one with bait_body, another with only bait_seed/bait_family.
    await pool.query(
      `INSERT INTO carousel_runs
        (id, account_id, account_role, archetype_title, bait_body, legenda, status)
       VALUES ($1, 'acc-1', 'single_man', 'Arquétipo A', 'Bait legado', 'Legenda 1', 'dispatched')`,
      [RUN_WITH_BODY]
    );
    await pool.query(
      `INSERT INTO carousel_runs
        (id, account_id, account_role, archetype_title, bait_body, bait_seed, bait_family, legenda, status)
       VALUES ($1, 'acc-1', 'single_man', 'Arquétipo A', NULL, 'seed curado', 'tempo', 'Legenda 2', 'generating')`,
      [RUN_WITH_SEED]
    );

    // Legacy auto_post_slots in all relevant states/modes.
    await pool.query(
      `INSERT INTO auto_post_slots
        (id, slot_date, window_id, account_id, channel, scheduled_at, window_end, status, attempts, run_id)
       VALUES
        ($1, '2026-12-01', 'w-done', 'acc-1', 'telegram', '2026-12-01T10:00:00Z', '2026-12-01T11:00:00Z', 'done', 1, $6),
        ($2, '2026-12-01', 'w-running', 'acc-1', 'telegram', '2026-12-01T11:00:00Z', '2026-12-01T12:00:00Z', 'running', 1, NULL),
        ($3, '2026-12-01', 'w-retry', 'acc-1', 'telegram', '2026-12-01T12:00:00Z', '2026-12-01T13:00:00Z', 'pending', 1, NULL),
        ($4, '2026-12-01', 'w-pending', 'acc-1', 'telegram', '2026-12-01T13:00:00Z', '2026-12-01T14:00:00Z', 'pending', 0, NULL),
        ($5, '2026-12-01', 'w-skipped', 'acc-1', 'telegram', '2026-12-01T14:00:00Z', '2026-12-01T15:00:00Z', 'skipped', 0, NULL)`,
      [SLOT_DONE, SLOT_RUNNING, SLOT_RETRY, SLOT_PENDING, SLOT_SKIPPED, RUN_WITH_BODY]
    );
    // Running slot linked only by the reverse carousel_runs.auto_post_slot_id.
    await pool.query(
      `UPDATE carousel_runs SET auto_post_slot_id = $1 WHERE id = $2`,
      [SLOT_RUNNING, RUN_WITH_SEED]
    );

    // Legacy metrics/usage rows to be dropped.
    await pool.query(
      `INSERT INTO media_assets (id, scope, category, storage_path, filename)
       VALUES ($1, 'shared', 'random', 'random/a.jpg', 'a.jpg')`,
      [MEDIA_ASSET]
    );
    await pool.query(
      `INSERT INTO media_usage (media_id, run_id) VALUES ($1, $2)`,
      [MEDIA_ASSET, RUN_WITH_BODY]
    );
    await pool.query(
      `INSERT INTO tiktok_posts (id, run_id, tracking_mode)
       VALUES ($1, $2, 'manual')`,
      [TIKTOK_POST, RUN_WITH_BODY]
    );
    await pool.query(
      `INSERT INTO tiktok_metrics (tiktok_post_id, views) VALUES ($1, 10)`,
      [TIKTOK_POST]
    );

    await runMigrations(pool, allDir);
  });

  after(async () => {
    if (pool) {
      await pool.end();
    }
    if (container) {
      await container.stop();
    }
    if (tempRoot) {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  });

  it('migrates archetypes and baits into deduplicated content_items without legacy columns', async () => {
    const archetypes = await pool.query<{ text: string }>(
      `SELECT text FROM content_items WHERE kind = 'archetype' ORDER BY text`
    );
    assert.deepEqual(
      archetypes.rows.map((r) => r.text),
      ['Arquétipo A', 'Arquétipo B']
    );

    const baits = await pool.query<{ text: string; scope: string }>(
      `SELECT text, scope FROM content_items WHERE kind = 'bait' ORDER BY text`
    );
    assert.deepEqual(
      baits.rows.map((r) => r.text),
      ['Bait com família', 'Bait repetido']
    );
    assert.deepEqual(
      baits.rows.map((r) => r.scope),
      ['listo', 'shared']
    );

    const legacyCols = await pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'content_items' AND column_name IN ('family', 'theme')`
    );
    assert.equal(legacyCols.rows.length, 0, 'content_items must not have family/theme columns');
  });

  it('drops legacy tables and columns after final migration', async () => {
    for (const droppedTable of [
      'archetypes',
      'baits',
      'media_usage',
      'tiktok_metrics',
      'auto_post_slots',
    ]) {
      const res = await pool.query<{ tbl: string | null }>(
        `SELECT to_regclass('public.' || $1) AS tbl`,
        [droppedTable]
      );
      assert.equal(res.rows[0].tbl, null, `Table ${droppedTable} should not exist`);
    }

    const runCols = await pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'carousel_runs'
         AND column_name IN ('bait_seed', 'bait_family', 'auto_post_slot_id')`
    );
    assert.equal(runCols.rows.length, 0, 'carousel_runs legacy columns should be dropped');
  });

  it('preserves bait_body and copies bait_seed into it for runs without body', async () => {
    const runs = await pool.query<{ id: string; bait_body: string | null }>(
      `SELECT id, bait_body FROM carousel_runs ORDER BY id`
    );
    const byId = new Map(runs.rows.map((r) => [r.id, r.bait_body]));

    assert.equal(byId.get(RUN_WITH_BODY), 'Bait legado');
    assert.equal(byId.get(RUN_WITH_SEED), 'seed curado');
  });

  it('migrates only relevant auto_post_slots into routine_slots', async () => {
    const slots = await pool.query<{
      window_id: string;
      status: string;
      attempts: number;
      run_id: string | null;
    }>(
      `SELECT window_id, status, attempts, run_id FROM routine_slots ORDER BY window_id`
    );

    assert.equal(slots.rows.length, 3, 'only done, reverse-linked running and retry slots should migrate');
    const byWindow = new Map(slots.rows.map((r) => [r.window_id, r]));

    assert.deepEqual(byWindow.get('w-done'), {
      window_id: 'w-done',
      status: 'done',
      attempts: 1,
      run_id: RUN_WITH_BODY,
    });
    assert.deepEqual(byWindow.get('w-running'), {
      window_id: 'w-running',
      status: 'running',
      attempts: 1,
      run_id: RUN_WITH_SEED,
    });
    assert.deepEqual(byWindow.get('w-retry'), {
      window_id: 'w-retry',
      status: 'pending',
      attempts: 1,
      run_id: null,
    });

    assert.equal(byWindow.has('w-pending'), false);
    assert.equal(byWindow.has('w-skipped'), false);
  });
});
