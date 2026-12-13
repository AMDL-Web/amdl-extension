import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const AMCORE_COMMIT = "94fa3fc3baa55141a2c61d610ca274c7e8a18d0c";
const AMCORE_TARBALL_URL = `https://codeload.github.com/SyngUp/amcore-hiro-ts/tar.gz/${AMCORE_COMMIT}`;
const AMCORE_TARBALL_SHA256 =
  "41a3d104c06febdffbcf4ee627e116c7a05975dfa87c2c516b614f8ff2862c96";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkgLink = path.join(root, "node_modules", "amcore-hiro-ts");

if (!existsSync(pkgLink)) {
  process.exit(0);
}

const pkgDir = realpathSync(pkgLink);
const distEntry = path.join(pkgDir, "dist", "index.js");
const stampFile = path.join(pkgDir, "dist", ".amcore-commit");
if (
  existsSync(distEntry) &&
  existsSync(stampFile) &&
  // Rebuild if the pinned commit changed
  (await import("node:fs")).readFileSync(stampFile, "utf8").trim() === AMCORE_COMMIT
) {
  process.exit(0);
}

const tscBin = path.join(root, "node_modules", "typescript", "bin", "tsc");

function buildFromSourceDir(srcDir) {
  const tsconfig = path.join(srcDir, "tsconfig.build.json");
  if (!existsSync(tsconfig)) {
    throw new Error(`amcore-hiro-ts source dir missing tsconfig.build.json: ${srcDir}`);
  }
  const outDir = path.join(pkgDir, "dist");
  rmSync(outDir, { recursive: true, force: true });
  const typeRoots = path.join(root, "node_modules", "@types");
  execFileSync(
    process.execPath,
    [
      tscBin,
      "-p",
      tsconfig,
      "--outDir",
      outDir,
      "--typeRoots",
      typeRoots,
    ],
    {
      cwd: srcDir,
      stdio: "inherit",
    },
  );
  writeFileSync(stampFile, `${AMCORE_COMMIT}\n`);
}

const envDir = process.env.AMCORE_HIRO_TS_DIR?.trim();
if (envDir && existsSync(path.join(envDir, "tsconfig.build.json"))) {
  buildFromSourceDir(path.resolve(envDir));
  process.exit(0);
}

if (existsSync(path.join(pkgDir, "tsconfig.build.json"))) {
  buildFromSourceDir(pkgDir);
  process.exit(0);
}

const tmpDir = mkdtempSync(path.join(os.tmpdir(), "amcore-hiro-ts-build-"));
try {
  const resp = await fetch(AMCORE_TARBALL_URL);
  if (!resp.ok) {
    throw new Error(`Failed to fetch ${AMCORE_TARBALL_URL}: HTTP ${resp.status}`);
  }
  const buf = new Uint8Array(await resp.arrayBuffer());
  const actualHash = createHash("sha256").update(buf).digest("hex");
  if (actualHash !== AMCORE_TARBALL_SHA256) {
    throw new Error(
      `SHA-256 mismatch for ${AMCORE_TARBALL_URL}: expected ${AMCORE_TARBALL_SHA256}, got ${actualHash}`,
    );
  }
  const tgzPath = path.join(tmpDir, "amcore.tar.gz");
  const extractDir = path.join(tmpDir, "src");
  mkdirSync(extractDir, { recursive: true });
  writeFileSync(tgzPath, buf);
  execFileSync("tar", ["-xzf", tgzPath, "--strip-components=1", "-C", extractDir], {
    stdio: "inherit",
  });
  buildFromSourceDir(extractDir);
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}
