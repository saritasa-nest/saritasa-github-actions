// Detect project stacks and generate Renovate global config that enables
// only managers related to detected stacks.
//
// Env:
//   INPUT_STACKS  - "auto" or comma-separated list of stacks
//   CONFIG_PATH   - where to write generated Renovate global config
//   GITHUB_OUTPUT - GitHub Actions outputs file
// cspell:ignore gomod nodenv
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

// Default `pip_requirements` pattern doesn't match `requirements/*.txt` and
// `*.in` files, so the same patterns are used both for detection and
// Renovate `managerFilePatterns`
const PIP_REQUIREMENTS_PATTERNS = [
  /(^|\/)requirements[^/]*\.(txt|in)$/,
  /(^|\/)requirements\/[^/]+\.(txt|in)$/,
];

// Stack -> Renovate managers, extra managers config and file matchers used
// for detection
// https://docs.renovatebot.com/modules/manager/
export const STACKS = {
  python: {
    managers: [
      "pep621",
      "poetry",
      "pip_requirements",
      "pipenv",
      "pip_setup",
      "setup-cfg",
    ],
    config: {
      pip_requirements: {
        managerFilePatterns: PIP_REQUIREMENTS_PATTERNS.map(
          (re) => `/${re.source}/`,
        ),
      },
    },
    match: (rel, name) =>
      ["pyproject.toml", "Pipfile", "setup.py", "setup.cfg"].includes(name) ||
      PIP_REQUIREMENTS_PATTERNS.some((re) => re.test(rel)),
  },
  // Includes frontend projects (Angular, React, Vue, etc.) since all of them are
  // managed by `package.json`
  node: {
    managers: ["npm", "nvm", "nodenv"],
    match: (rel, name) => name === "package.json",
  },
  dotnet: {
    managers: ["nuget"],
    match: (rel, name) =>
      /\.(cs|fs|vb)proj$/.test(name) ||
      [
        "Directory.Packages.props",
        "Directory.Build.props",
        "dotnet-tools.json",
      ].includes(name),
  },
  php: {
    managers: ["composer"],
    match: (rel, name) => name === "composer.json",
  },
  go: {
    managers: ["gomod"],
    match: (rel, name) => name === "go.mod",
  },
};

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  ".venv",
  "venv",
  "vendor",
  "dist",
  "build",
  "__pycache__",
  ".terraform",
  // .NET build output
  "bin",
  "obj",
  // Frontend caches and build output
  ".angular",
  ".next",
  ".nuxt",
  "coverage",
]);
const MAX_DEPTH = 6;

function* walk(dir, root, depth = 0) {
  if (depth > MAX_DEPTH) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!IGNORED_DIRS.has(entry.name)) yield* walk(full, root, depth + 1);
    } else if (entry.isFile()) {
      yield path.relative(root, full).split(path.sep).join("/");
    }
  }
}

export function detectStacks(root) {
  const found = {};
  for (const rel of walk(root, root)) {
    const name = path.posix.basename(rel);
    for (const [stack, { match }] of Object.entries(STACKS)) {
      if (match(rel, name)) (found[stack] ??= []).push(rel);
    }
  }
  return found;
}

// Renovate `local` platform treats current directory as repository root, so
// it's run from git root (to find repository Renovate config) and scan is
// limited to the project directory with `includePaths`
export function getRenovateRoot(cwd) {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return cwd;
  }
}

function setOutput(name, value) {
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
  }
}

function main() {
  const input = (process.env.INPUT_STACKS || "auto").trim();
  let stacks;
  if (input === "auto") {
    const found = detectStacks(process.cwd());
    for (const [stack, files] of Object.entries(found)) {
      console.log(`Detected ${stack}: ${files.join(", ")}`);
    }
    stacks = Object.keys(found);
  } else {
    stacks = input.split(",").map((s) => s.trim()).filter(Boolean);
    const unknown = stacks.filter((s) => !STACKS[s]);
    if (unknown.length) {
      console.error(
        `::error::Unknown stacks: ${unknown.join(", ")}. ` +
          `Supported: ${Object.keys(STACKS).join(", ")}`,
      );
      process.exit(1);
    }
  }

  const managers = stacks.flatMap((s) => STACKS[s].managers);
  const config = Object.assign(
    { enabledManagers: managers },
    ...stacks.map((s) => STACKS[s].config ?? {}),
  );
  const root = getRenovateRoot(process.cwd());
  const projectDir = path
    .relative(fs.realpathSync(root), fs.realpathSync(process.cwd()))
    .split(path.sep)
    .join("/");
  if (projectDir) config.includePaths = [`${projectDir}/**`];
  fs.writeFileSync(process.env.CONFIG_PATH, JSON.stringify(config, null, 2));

  console.log(`Stacks: ${stacks.join(", ") || "none"}`);
  console.log(`Managers: ${managers.join(", ") || "none"}`);
  console.log(`Renovate root: ${root}`);
  if (projectDir) console.log(`Include paths: ${config.includePaths}`);
  setOutput("stacks", stacks.join(","));
  setOutput("managers", managers.join(","));
  setOutput("renovate-root", root);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href
) {
  main();
}
