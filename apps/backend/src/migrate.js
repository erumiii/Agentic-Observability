import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import pg from 'pg';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SQL_DIR = path.resolve(__dirname, '../sql');
const MIGRATIONS_DIR = path.join(SQL_DIR, 'migrations');

/**
 * Apply base schema.sql followed by all sorted .sql files in sql/migrations/.
 */
export async function applyMigrations(client) {
  const baseSchema = readFileSync(path.join(SQL_DIR, 'schema.sql'), 'utf8');
  await client.query(baseSchema);

  const files = readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith('.sql'))
    .sort();

  for (const file of files) {
    const sql = readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    await client.query(sql);
  }
}

async function runCli() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    console.error('DATABASE_URL is required to run migrations');
    process.exitCode = 1;
    return;
  }

  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await applyMigrations(client);
    console.log('Migrations applied successfully');
  } finally {
    await client.end();
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  await runCli();
}
