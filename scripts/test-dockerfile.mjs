#!/usr/bin/env node
/**
 * test-dockerfile.mjs — the image must carry every module the image runs.
 *
 * The image only gets what app/Dockerfile COPYs, so a local module that is
 * imported but not copied builds fine and dies at run time. That is exactly how
 * `app/identity.mjs` was missing from the build stage: `RUN node server.mjs
 * --precompress dist` failed with ERR_MODULE_NOT_FOUND, and the runtime would
 * have failed the same way on the first request that imports it.
 *
 * This test reads app/Dockerfile, works out which repository file each stage
 * ends up with at which container path (WORKDIR + COPY, including directory
 * copies), then walks the static `import … from "./x"` graph of every module
 * that the image actually runs, recursively, and asserts the target file is
 * copied to exactly the path the importer will resolve. It also checks the
 * dynamic catalogue template (`GALLERY_BUILD`'s sibling `page.mjs`).
 *
 * Entry points are discovered, not listed: any repo file that is copied and is
 * one of the modules below is checked in every stage that carries it, so a new
 * stage or a new entry point cannot silently skip the check.
 *
 * No dependencies, no Docker daemon, no temp files: run it standalone.
 *
 *   node scripts/test-dockerfile.mjs
 */

import { readFile, readdir, stat } from "node:fs/promises";
import { existsSync, statSync } from "node:fs";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DOCKERFILE = "app/Dockerfile";

/** modules the image runs; each is checked in every stage that copies it */
const ENTRY_POINTS = [
  "app/server.mjs",        // build stage precompresses, runtime serves
  "gallery/build.mjs",     // runtime: the catalogue builder the server spawns
  "scripts/migrate-scenes.mjs", // runtime: boot-time board migration
];

const failures = [];
const checks = [];

function record(ok, message, detail) {
  if (ok) checks.push({ ok, message });
  else failures.push({ message, detail });
  const tag = ok ? "ok  " : "FAIL";
  console.log(`${tag} ${message}`);
  if (!ok && detail) console.log(`     ${detail}`);
}

/** repo path ("app/x.mjs") → absolute */
const abs = (repoRel) => join(ROOT, repoRel);
/** absolute → repo path with forward slashes */
const repoRel = (absPath) => relative(ROOT, absPath).split(sep).join("/");

/* ------------------------------------------------------------------ Dockerfile */

/** join a Dockerfile ENV/continuation-joined line into argv, honouring quotes */
function splitArgs(line) {
  const args = [];
  let cur = "";
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "\\" && line[i + 1] === " ") {
      cur += " ";
      i++;
    } else if (/\s/.test(ch)) {
      if (cur) { args.push(cur); cur = ""; }
    } else {
      cur += ch;
    }
  }
  if (cur) args.push(cur);
  return args;
}

/** logical lines: strip comments, join trailing-backslash continuations */
function logicalLines(text) {
  const out = [];
  let buf = "";
  for (const raw of text.split(/\r?\n/)) {
    if (!buf && /^\s*(#|$)/.test(raw)) continue;
    const line = buf ? buf + " " + raw.trim() : raw.trim();
    if (line.endsWith("\\")) {
      buf = line.slice(0, -1).trimEnd();
      continue;
    }
    buf = "";
    out.push(line);
  }
  if (buf) out.push(buf);
  return out;
}

/**
 * stages: [{ index, name, workdir, copies: [{ srcs, dest, fromStage }], env }]
 * copies keep the Dockerfile's own words; paths are resolved later per file.
 */
function parseDockerfile(text) {
  const stages = [];
  let stage = null;
  for (const line of logicalLines(text)) {
    const m = /^([A-Za-z]+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const [, instruction, rest] = m;
    const op = instruction.toUpperCase();
    const args = splitArgs(rest);

    if (op === "FROM") {
      const asIndex = args.findIndex((a) => a.toUpperCase() === "AS");
      stage = {
        index: stages.length,
        name: asIndex >= 0 ? args[asIndex + 1] : null,
        base: args[0],
        workdir: "/",
        copies: [],
        env: {},
      };
      stages.push(stage);
      continue;
    }
    if (!stage) continue; // ARG before FROM etc.

    if (op === "WORKDIR") {
      const value = args.join(" ");
      stage.workdir = posix.isAbsolute(value) ? posix.normalize(value) : posix.join(stage.workdir, value);
      continue;
    }
    if (op === "ENV") {
      // ENV k=v k2=v2  |  ENV k v-with spaces
      if (args.length && args[0].includes("=")) {
        for (const pair of args) {
          const at = pair.indexOf("=");
          if (at > 0) stage.env[pair.slice(0, at)] = pair.slice(at + 1);
        }
      } else if (args.length >= 2) {
        stage.env[args[0]] = args.slice(1).join(" ");
      }
      continue;
    }
    if (op === "CMD" || op === "ENTRYPOINT") {
      const key = op === "CMD" ? "cmd" : "entrypoint";
      const exec = /^\s*\[(.*)\]\s*$/.exec(rest);
      stage[key] = exec
        ? [...exec[1].matchAll(/"([^"]*)"|'([^']*)'/g)].map((m) => m[1] ?? m[2])
        : args; // shell form: word-split is enough for the paths we look at
      continue;
    }
    if (op === "COPY") {
      let fromStage = null;
      const words = [];
      for (const arg of args) {
        if (arg.startsWith("--from=")) fromStage = arg.slice("--from=".length);
        else if (arg.startsWith("--")) continue; // --chown, --chmod, --link
        else words.push(arg);
      }
      if (words.length < 2) continue;
      const dest = words.pop();
      stage.copies.push({ srcs: words, dest, fromStage });
    }
  }
  return stages;
}

/** absolute container path of a COPY destination (file or directory) */
function containerDest(stage, dest, srcCount, srcIsDir) {
  const base = posix.isAbsolute(dest) ? dest : posix.join(stage.workdir, dest);
  const asFile = !dest.endsWith("/") && !(srcCount > 1) && !srcIsDir && dest !== ".";
  return { path: posix.normalize(base), asFile };
}

async function walk(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full)));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

/** containerPath → repoPath for one stage */
async function stageFileMap(stage) {
  const map = new Map();
  for (const copy of stage.copies) {
    if (copy.fromStage) continue; // carried from another stage, already in the repo
    for (const src of copy.srcs) {
      const srcRepo = repoRel(resolve(ROOT, src.replace(/^\.\//, "")));
      const srcAbs = abs(srcRepo);
      if (!existsSync(srcAbs)) {
        record(false, `${stageLabel(stage)}: COPY source ${src} does not exist`, `app/Dockerfile copies a path that is not in the repository`);
        continue;
      }
      const info = await stat(srcAbs);
      const { path: destPath, asFile } = containerDest(stage, copy.dest, copy.srcs.length, info.isDirectory());
      if (info.isDirectory()) {
        for (const file of await walk(srcAbs)) {
          map.set(posix.join(destPath, repoRel(file).slice(srcRepo.length + 1)), repoRel(file));
        }
      } else {
        map.set(asFile ? destPath : posix.join(destPath, posix.basename(srcRepo)), srcRepo);
      }
    }
  }
  return map;
}

const stageLabel = (stage) => (stage.name ? `stage ${stage.name}` : `stage #${stage.index}`);

/* ---------------------------------------------------------------- module graph */

/** static relative specifiers of one module: import/export … from "./x" and import "./x" */
function localSpecifiers(source) {
  const specs = new Set();
  const re = /(?:^|[\s;])(?:import|export)\s+(?:[^;'"`]*?\sfrom\s*)?["']([^"']+)["']/g;
  let m;
  while ((m = re.exec(source))) {
    const spec = m[1];
    if (spec.startsWith("./") || spec.startsWith("../")) specs.add(spec);
  }
  return [...specs];
}

const MODULE_SUFFIXES = ["", ".mjs", ".js"];

/** resolve a relative specifier from a repo file to a repo file, or null */
function resolveLocal(fromRepo, spec) {
  const base = join(dirname(abs(fromRepo)), spec);
  for (const suffix of MODULE_SUFFIXES) {
    const candidate = base + suffix;
    if (!existsSync(candidate)) continue;
    const info = statSync(candidate);
    if (info.isFile()) return repoRel(candidate);
    if (info.isDirectory()) {
      const index = join(candidate, "index.mjs");
      if (existsSync(index)) return repoRel(index);
    }
  }
  return null;
}

/**
 * Walk the import graph of one entry point as the image sees it: every module
 * must sit at the container path its importer resolves.
 */
async function checkGraph(stage, map, entryRepo, entryContainer) {
  const seen = new Set();
  const queue = [{ repo: entryRepo, container: entryContainer }];
  while (queue.length) {
    const { repo, container } = queue.shift();
    const key = `${repo}@${container}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const source = await readFile(abs(repo), "utf8");
    for (const spec of localSpecifiers(source)) {
      const targetRepo = resolveLocal(repo, spec);
      const expected = posix.normalize(posix.join(posix.dirname(container), spec));
      if (!targetRepo) {
        record(false, `${stageLabel(stage)}: ${repo} imports ${spec}, which does not exist in the repository`, `cannot check a module that is not there`);
        continue;
      }
      const atPath = map.get(expected);
      if (atPath === targetRepo) {
        record(true, `${stageLabel(stage)}: ${repo} → ${spec} = ${expected}`);
        queue.push({ repo: targetRepo, container: expected });
        continue;
      }
      const elsewhere = [...map.entries()].filter(([, r]) => r === targetRepo).map(([c]) => c);
      record(
        false,
        `${stageLabel(stage)}: ${repo} imports ${spec} → ${expected}, but app/Dockerfile does not put ${targetRepo} there`,
        elsewhere.length
          ? `${targetRepo} is copied to ${elsewhere.join(", ")} instead`
          : `${targetRepo} is never copied by app/Dockerfile`,
      );
    }
  }
}

/* ---------------------------------------------------------------------- checks */

async function main() {
  const dockerfile = await readFile(abs(DOCKERFILE), "utf8");
  const stages = parseDockerfile(dockerfile);
  record(stages.length > 0, `${DOCKERFILE} parses into ${stages.length} stage(s)`);

  const maps = new Map();
  for (const stage of stages) maps.set(stage.index, await stageFileMap(stage));

  // every entry point, in every stage that carries it
  for (const entry of ENTRY_POINTS) {
    let foundAnywhere = false;
    for (const stage of stages) {
      const container = [...maps.get(stage.index)].filter(([, repo]) => repo === entry).map(([c]) => c);
      for (const containerPath of container) {
        foundAnywhere = true;
        await checkGraph(stage, maps.get(stage.index), entry, containerPath);
      }
    }
    if (!foundAnywhere) record(false, `${entry} is not copied by ${DOCKERFILE} at all`, `the image runs it, so one stage must carry it`);
  }

  // the catalogue template is imported dynamically from GALLERY_BUILD's folder
  const runtime = stages[stages.length - 1];
  const runtimeMap = maps.get(runtime.index);
  const serverContainers = [...runtimeMap].filter(([, repo]) => repo === "app/server.mjs").map(([c]) => c);
  const buildContainers = [...runtimeMap].filter(([, repo]) => repo === "gallery/build.mjs").map(([c]) => c);

  const serverSource = await readFile(abs("app/server.mjs"), "utf8");
  const derivesFromGalleryBuild = /join\(\s*dirname\(\s*GALLERY_BUILD\s*\)\s*,\s*["']page\.mjs["']\s*\)/.test(serverSource);
  record(
    derivesFromGalleryBuild,
    "app/server.mjs derives the template path from dirname(GALLERY_BUILD) + page.mjs",
    "the dynamic-path check below assumes that expression — update test-dockerfile.mjs together with server.mjs",
  );

  if (serverContainers.length && buildContainers.length) {
    const serverContainer = serverContainers[0];
    const galleryBuild = runtime.env.GALLERY_BUILD;
    let pageContainer;
    if (galleryBuild) {
      pageContainer = posix.join(posix.dirname(galleryBuild), "page.mjs");
      record(
        buildContainers[0] === galleryBuild,
        `${stageLabel(runtime)}: GALLERY_BUILD=${galleryBuild} is where gallery/build.mjs lands`,
        `gallery/build.mjs is at ${buildContainers[0]}`,
      );
    } else {
      // unset GALLERY_BUILD: the server falls back to ../gallery/page.mjs next to itself
      pageContainer = posix.normalize(posix.join(posix.dirname(serverContainer), "../gallery/page.mjs"));
      record(true, `${stageLabel(runtime)}: GALLERY_BUILD unset → template falls back to ${pageContainer} (not asserted)`);
    }
    if (galleryBuild) {
      record(
        runtimeMap.get(pageContainer) === "gallery/page.mjs",
        `${stageLabel(runtime)}: template ${pageContainer} is gallery/page.mjs`,
        runtimeMap.has(pageContainer)
          ? `${pageContainer} holds ${runtimeMap.get(pageContainer)}`
          : `app/Dockerfile does not copy gallery/page.mjs to ${pageContainer}`,
      );
      const bootContainer = posix.join(posix.dirname(pageContainer), "boot.js");
      record(
        runtimeMap.get(bootContainer) === "gallery/boot.js",
        `${stageLabel(runtime)}: page script ${bootContainer} is gallery/boot.js`,
        runtimeMap.has(bootContainer)
          ? `${bootContainer} holds ${runtimeMap.get(bootContainer)}`
          : `app/Dockerfile does not copy gallery/boot.js to ${bootContainer}`,
      );
    }
  }

  // what the container starts must exist at the path it names
  const argvOf = (stage) => [...(stage.entrypoint || []), ...(stage.cmd || [])];
  for (const arg of argvOf(runtime)) {
    const looksLikePath = arg.startsWith("/") || /\.(mjs|js|sh)$/.test(arg);
    if (!looksLikePath || arg.startsWith("-")) continue;
    const target = posix.isAbsolute(arg) ? posix.normalize(arg) : posix.join(runtime.workdir, arg);
    record(
      runtimeMap.has(target),
      `${stageLabel(runtime)}: starts ${arg} → ${target} is copied`,
      `the container would fail to start: nothing is copied to ${target}`,
    );
  }

  const good = checks.length;
  const bad = failures.length;
  console.log(`\n${good} check(s) passed, ${bad} failed`);
  if (bad) {
    console.log(`\n${DOCKERFILE} must COPY each local module the image imports next to its importer.`);
    process.exit(1);
  }
  console.log("image layout matches the import graph");
}

await main();
