#!/usr/bin/env node
/**
 * scripts/test-migrate-upgrade.mjs — booting on a database that is missing the
 * newest migrations.
 *
 * The server runs `prisma migrate deploy` at boot when a table is missing. The
 * schema engine needs the database to itself, so the parent must close its
 * Prisma connection first; otherwise the child fails with "database is locked"
 * and the API exits.
 *
 *   node scripts/test-migrate-upgrade.mjs
 */

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const HERE = resolve(fileURLToPath(import.meta.url), "..");
const ROOT = resolve(HERE, "..");
const SERVER = join(ROOT, "app", "server.mjs");
const PRISMA = join(ROOT, "app", "prisma");
const PRISMA_CLI = join(ROOT, "app", "node_modules", "prisma", "build", "index.js");
const NEW_MIGRATIONS = new Set(["20261212130000_room_status", "20261212140000_board_status_required"]);

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

function freePort() {
  return new Promise((ok, no) => {
    const probe = createServer();
    probe.on("error", no);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => ok(port));
    });
  });
}

let passed = 0;
const failures = [];
async function step(name, fn) {
  try {
    await fn();
    passed += 1;
    process.stdout.write(`  ✓ ${name}\n`);
  } catch (error) {
    failures.push({ name, error });
    process.stdout.write(`  ✗ ${name}\n    ${error?.message || error}\n`);
  }
}

const root = await mkdtemp(join(tmpdir(), "boards-migrate-upgrade-"));
const cleanups = [];

/** Build a database at the schema just before the two newest migrations. */
async function makeOldDatabase(dataDir) {
  const prismaDir = join(root, "prisma");
  await mkdir(join(prismaDir, "migrations"), { recursive: true });
  await cp(join(PRISMA, "schema.prisma"), join(prismaDir, "schema.prisma"));
  await cp(join(PRISMA, "migrations", "migration_lock.toml"), join(prismaDir, "migrations", "migration_lock.toml"));
  const entries = await readdir(join(PRISMA, "migrations"), { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || NEW_MIGRATIONS.has(entry.name)) continue;
    await cp(join(PRISMA, "migrations", entry.name), join(prismaDir, "migrations", entry.name), { recursive: true });
  }
  await mkdir(dataDir, { recursive: true });
  execFileSync(

    process.execPath,
    [PRISMA_CLI, "migrate", "deploy", "--schema", join(prismaDir, "schema.prisma")],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        DATABASE_URL: `file:${join(dataDir, "boards.db")}`,
        PRISMA_HIDE_UPDATE_MESSAGE: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
    },
  );
  // a deployed database has been through init(), so it is in WAL mode
  const db = new DatabaseSync(join(dataDir, "boards.db"));
  db.exec("PRAGMA journal_mode=WAL");
  db.close();
}

async function bootServer(dataDir) {
  const port = await freePort();
  const env = { ...process.env };
  for (const key of ["AUTH_MODE", "AUTH_REQUIRED", "AUTH_HEADER_ID", "ALLOWED_ORIGINS", "DATABASE_URL"]) delete env[key];
  const child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env: {
      ...env,
      AUTH_MODE: "none",
      GALLERY_BUILD: "",
      PORT: String(port),
      DATA_DIR: dataDir,
      APP_DIR: join(dataDir, "app"),
      GALLERY_DIR: join(dataDir, "gallery"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const logs = [];
  child.stdout.on("data", (chunk) => logs.push(String(chunk)));
  child.stderr.on("data", (chunk) => logs.push(String(chunk)));
  let exited = false;
  child.once("exit", () => {
    exited = true;
  });
  const stop = async () => {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await Promise.race([new Promise((ok) => child.once("exit", ok)), sleep(2000)]);
      if (child.exitCode === null) child.kill("SIGKILL");
    }
  };
  cleanups.push(stop);
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 600; i += 1) {
    if (exited) break;
    try {
      if ((await fetch(`${base}/api/health`)).ok) return { base, logs, child, exited: () => exited };
    } catch {
      /* booting */
    }
    await sleep(100);
  }
  throw new Error(`server did not boot:\n${logs.join("")}`);
}

try {
  await step("a database missing the newest migrations boots and migrates", async () => {
    const dataDir = join(root, "data");
    await makeOldDatabase(dataDir);

    const db = new DatabaseSync(join(dataDir, "boards.db"));
    const status = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='Status'").get();
    db.close();
    assert.equal(status, undefined, "Status table must not exist before the server starts");

    const { base, logs, exited } = await bootServer(dataDir);
    assert.equal(exited(), false, "server must stay up after migrating");
    assert.doesNotMatch(logs.join(""), /database is locked/, "migration must not hit a locked database");

    const boards = await fetch(`${base}/api/boards`);
    assert.equal(boards.status, 200, `GET /api/boards: ${await boards.text()}`);

    const db2 = new DatabaseSync(join(dataDir, "boards.db"));
    const migrated = db2.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='Status'").get();
    db2.close();
    assert.ok(migrated, "Status table exists after boot");
  });

  process.stdout.write(`\n${passed} passed, ${failures.length} failed\n`);
  if (failures.length) {
    for (const failure of failures) process.stdout.write(`\n✗ ${failure.name}\n${failure.error?.stack || failure.error}\n`);
    process.exitCode = 1;
  }
} finally {
  for (const cleanup of cleanups.reverse()) await cleanup();
  await rm(root, { recursive: true, force: true });
}
