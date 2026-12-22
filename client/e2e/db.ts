import { createHash } from 'node:crypto';
import type { Page } from '@playwright/test';
import pg from 'pg';

/** One statement against the database the e2e server uses (E2E_PG). */
export async function sql(text: string, values: unknown[] = []) {
  const db = new pg.Client({ connectionString: process.env.E2E_PG });
  await db.connect();
  try {
    return await db.query(text, values);
  } finally {
    await db.end();
  }
}

/** A question to Terje on a record, as `pm ask` makes one: the importer takes no questions. */
export const ask = (slug: string, key: string, on: string, text: string, at: string) =>
  sql(
    `INSERT INTO questions (id, board_id, key, record_id, text, author, created_at)
     SELECT gen_random_uuid(), r.board_id, $2, r.id, $3, 'claude', $4
     FROM records r JOIN boards b ON b.id = r.board_id WHERE b.slug = $1 AND r.key = $5`,
    [slug, key, text, at, on],
  );

/** The e2e board with one question on SB-002, for this page only: /needs answers with it. */
export async function withQuestion(page: Page) {
  await page.route('**/api/boards/e2e/needs', async (route) => {
    const needs = await (await route.fetch()).json();
    const q = { id: 'Q-001', on: 'SB-002', onTitle: '[grill] Rule on the widget', text: 'Round or square?', author: 'claude', createdAt: '2026-11-03T10:00:00.000Z' };
    await route.fulfill({ json: { ...needs, questions: [...needs.questions, q] } });
  });
}

/** The headers of a write to the real API: a token of its own, as `token create` stores one (its hash). */
export async function writer() {
  const token = 'pmb_e2e-writer';
  await sql(`INSERT INTO users (id, name, created_at) SELECT gen_random_uuid(), 'e2e', now() WHERE NOT EXISTS (SELECT 1 FROM users WHERE name = 'e2e')`);
  await sql(
    `INSERT INTO tokens (id, user_id, name, hash, created_at)
     SELECT gen_random_uuid(), id, 'e2e', $1, now() FROM users WHERE name = 'e2e' AND NOT EXISTS (SELECT 1 FROM tokens WHERE hash = $1)`,
    [createHash('sha256').update(token).digest()],
  );
  return { Authorization: `Bearer ${token}` };
}
