// Render Renovate `--report-type=file` JSON into maintenance report:
// summary table and `Library | In use | Available | Note` table per stack.
//
// Env:
//   REPORT_PATH   - Renovate JSON report (may be missing if nothing to check)
//   MARKDOWN_PATH - where to write rendered markdown
//   STACKS        - comma-separated list of checked stacks
//   TITLE         - report title
//   GITHUB_OUTPUT - GitHub Actions outputs file
import crypto from "node:crypto";
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { STACKS } from "./detect_stack.mjs";

const SEVERITY = {
  major: 0,
  minor: 1,
  patch: 2,
  other: 3,
  unchecked: 4,
  latest: 5,
  skipped: 6,
};

// Only skips configured by humans are shown, technical ones (lock file only
// deps, versions with variables like `${{ inputs.version }}`, local paths,
// etc.) are hidden as noise.
// https://docs.renovatebot.com/configuration-options/#skipreason
const SKIP_REASONS = {
  ignored: "Ignored in Renovate config",
  disabled: "Disabled in Renovate config",
};

const managerToStack = Object.fromEntries(
  Object.entries(STACKS).flatMap(([stack, { managers }]) =>
    managers.map((m) => [m, stack]),
  ),
);

const escape = (value) =>
  String(value).replaceAll("|", "\\|").replace(/\s*\n\s*/g, " ");
const code = (value) => `\`${String(value).replaceAll("`", "")}\``;
const clean = (value) => String(value).replace(/^[=~^v ]+/, "");
const shortDigest = (digest) => digest?.replace(/^sha256:/, "").slice(0, 7);
// Renovate returns empty `updates` with `warnings` when lookup fails
// (registry errors, unknown package, no matching versions), such deps are
// not checked and must not be shown as up to date
const isLookupFailed = (dep) =>
  Boolean(dep.lookupFailed) ||
  (!dep.updates?.length && Boolean(dep.warnings?.length));
const warningNotes = (dep) =>
  (dep.warnings ?? []).map((w) => escape(w.message ?? w.topic));
// Reference to a branch or floating tag (`@main`, `:latest`) instead of
// a version, so there is nothing to compare with
const isFloatingRef = (dep) =>
  !dep.updates?.length &&
  !dep.currentDigest &&
  Boolean(dep.currentValue) &&
  !/\d/.test(dep.currentValue);

function libraryCell(dep) {
  const name = escape(dep.depName ?? dep.packageName);
  const url = dep.homepage ?? dep.sourceUrl;
  return url ? `[${name}](${url})` : name;
}

function inUseCell(dep) {
  const version =
    dep.lockedVersion ?? dep.currentVersion ?? dep.currentValue ?? "";
  const digest = shortDigest(dep.currentDigest);
  const value = [version && clean(version), digest].filter(Boolean).join(" ");
  return value ? code(value) : "-";
}

function availableCell(dep) {
  if (dep.skipReason || isLookupFailed(dep) || isFloatingRef(dep)) return "-";
  if (!dep.updates?.length) return inUseCell(dep);
  return dep.updates
    .map((u) => {
      const version = u.newVersion ?? u.newValue;
      const value =
        u.updateType === "digest" ? shortDigest(u.newDigest) : clean(version);
      return code(value);
    })
    .join("<br>");
}

function updateNote(dep, update) {
  const version = clean(update.newVersion ?? update.newValue ?? "");
  const unstable = update.newMajor === 0;
  let note;
  switch (update.updateType) {
    case "major":
      note = `Major update to v${update.newMajor}, check changelog for breaking changes`;
      break;
    case "minor":
      note =
        update.isBreaking || unstable
          ? "Minor update in 0.x, may contain breaking changes"
          : "Minor update, safe";
      break;
    case "patch":
      note = update.isBreaking
        ? "Patch update in 0.x, may contain breaking changes"
        : "Patch update, safe";
      break;
    case "digest":
      note = "New commit available";
      break;
    case "pin":
      note = `Pin version to ${code(version)}`;
      break;
    default:
      note = `${update.updateType} update`;
  }
  if (dep.updates.length > 1) note = `${code(version)}: ${note}`;
  const pending = update.pendingVersions?.at(-1);
  if (pending) {
    note += ` (${code(clean(pending))} is newer, waits for minimum release age)`;
  }
  return note;
}

function noteCell(dep) {
  if (dep.skipReason) return SKIP_REASONS[dep.skipReason];
  if (isLookupFailed(dep)) {
    return ["Not checked, lookup failed", ...warningNotes(dep)].join("<br>");
  }
  if (isFloatingRef(dep)) {
    return `Tracks ${code(dep.currentValue)}, not pinned to a version`;
  }
  const notes = dep.updates?.length
    ? dep.updates.map((u) => updateNote(dep, u))
    : ["Latest version"];
  notes.push(...warningNotes(dep));
  if (dep.isAbandoned) {
    const last = dep.mostRecentTimestamp?.slice(0, 10);
    notes.push(`No releases since ${last}, may be abandoned`);
  }
  if (dep.updates?.length && dep.changelogUrl) {
    notes.push(`[changelog](${dep.changelogUrl})`);
  }
  return notes.join("<br>");
}

function status(dep) {
  if (dep.skipReason) return "skipped";
  if (isLookupFailed(dep)) return "unchecked";
  if (isFloatingRef(dep)) return "other";
  if (!dep.updates?.length) return "latest";
  const types = dep.updates.map((u) => u.updateType);
  return ["major", "minor", "patch"].find((t) => types.includes(t)) ?? "other";
}

// Collect deps grouped by stack. Same library with the same version used in
// several files (or dependency groups) is shown once with list of files.
function collectStacks(report) {
  const stacks = new Map();
  for (const repo of Object.values(report.repositories ?? {})) {
    for (const [manager, packageFiles] of Object.entries(
      repo.packageFiles ?? {},
    )) {
      const stack = managerToStack[manager] ?? manager;
      if (!stacks.has(stack)) stacks.set(stack, new Map());
      const deps = stacks.get(stack);
      for (const file of packageFiles) {
        for (const dep of file.deps ?? []) {
          if (dep.skipReason && !SKIP_REASONS[dep.skipReason]) continue;
          if (!dep.depName && !dep.packageName) continue;
          const depStatus = status(dep);
          // Same library may have different lookup results in different
          // files (e.g. disabled by `packageRules` only in one of them), so
          // such occurrences are shown separately
          const key = JSON.stringify([
            dep.depName ?? dep.packageName,
            dep.packageName,
            dep.datasource,
            dep.currentValue,
            dep.lockedVersion,
            dep.currentVersion,
            dep.currentDigest,
            dep.skipReason,
            depStatus,
            (dep.updates ?? []).map((u) => [
              u.updateType,
              u.newVersion ?? u.newValue,
              u.newDigest,
              u.pendingVersions?.at(-1),
            ]),
          ]);
          if (!deps.has(key)) {
            deps.set(key, { ...dep, status: depStatus, files: new Set() });
          }
          deps.get(key).files.add(file.packageFile);
        }
      }
    }
  }
  return new Map(
    [...stacks]
      .map(([stack, deps]) => [
        stack,
        [...deps.values()].sort(
          (a, b) =>
            SEVERITY[a.status] - SEVERITY[b.status] ||
            String(a.depName).localeCompare(String(b.depName)),
        ),
      ])
      .filter(([, deps]) => deps.length),
  );
}

function collectProblems(report) {
  return [
    ...(report.problems ?? []),
    ...Object.values(report.repositories ?? {}).flatMap((r) => r.problems ?? []),
  ];
}

function renderSummary(byStack) {
  const lines = [
    "| Stack | Libraries | Up to date | Major | Minor | Patch | Other | Unchecked | Skipped |",
    "|---|---|---|---|---|---|---|---|---|",
  ];
  for (const [stack, deps] of byStack) {
    const n = (s) => deps.filter((d) => d.status === s).length || "";
    lines.push(
      `| ${[
        stack,
        deps.length,
        n("latest"),
        n("major"),
        n("minor"),
        n("patch"),
        n("other"),
        n("unchecked"),
        n("skipped"),
      ].join(" | ")} |`,
    );
  }
  return lines.join("\n");
}

function renderTable(deps) {
  const allFiles = new Set(deps.flatMap((d) => [...d.files]));
  const withFiles = allFiles.size > 1;
  const lines = [
    `| Library | In use | Available | Note |${withFiles ? " Files |" : ""}`,
    `|---|:---:|:---:|---|${withFiles ? "---|" : ""}`,
  ];
  for (const dep of deps) {
    const cells = [
      libraryCell(dep),
      inUseCell(dep),
      availableCell(dep),
      noteCell(dep),
    ];
    if (withFiles) cells.push([...dep.files].map(code).join("<br>"));
    lines.push(`| ${cells.join(" | ")} |`);
  }
  return lines.join("\n");
}

export function render(report, stacks, title) {
  const out = [`## ${title}`, ""];
  if (!stacks.length) {
    out.push("No supported stacks detected, nothing to check.");
    return { markdown: out.join("\n") + "\n", count: 0 };
  }

  const grouped = report ? collectStacks(report) : new Map();
  const byStack = [...new Set([...stacks, ...grouped.keys()])]
    .filter((s) => grouped.has(s))
    .map((s) => [s, grouped.get(s)]);
  const allDeps = byStack.flatMap(([, deps]) => deps);
  const outdated = allDeps.filter(
    (d) => d.updates?.length && !d.skipReason,
  ).length;
  const unchecked = allDeps.filter((d) => d.status === "unchecked").length;
  // Up to date only when at least one library was looked up and all looked
  // up libraries are on the latest version
  const allLatest =
    allDeps.some((d) => d.status === "latest") &&
    allDeps.every((d) => ["latest", "skipped"].includes(d.status));

  out.push(`Checked stacks: ${stacks.map(code).join(", ")}`, "");
  if (outdated) {
    out.push(`Libraries with updates: **${outdated}**`, "");
  } else if (!allDeps.length) {
    out.push("No dependencies found to check.", "");
  } else {
    out.push(
      allLatest ? "All libraries are up to date." : "No available updates found.",
      "",
    );
  }
  if (unchecked) {
    out.push(
      `Libraries not checked (lookup failed): **${unchecked}**`,
      "",
    );
  }
  if (byStack.length) out.push("### Summary", "", renderSummary(byStack), "");

  for (const [stack, deps] of byStack) {
    const files = [...new Set(deps.flatMap((d) => [...d.files]))];
    const title = files.length === 1 ? `${stack} — ${code(files[0])}` : stack;
    out.push(`### ${title}`, "", renderTable(deps), "");
  }

  const problems = report ? collectProblems(report) : [];
  if (problems.length) {
    out.push("<details><summary>Renovate problems</summary>", "");
    for (const p of problems) {
      out.push(`- **${p.level ?? "warn"}**: ${p.message ?? p.msg}`);
    }
    out.push("", "</details>", "");
  }

  return { markdown: out.join("\n"), count: outdated };
}

function setOutput(name, value) {
  if (!process.env.GITHUB_OUTPUT) return;
  const delimiter = `EOF_${crypto.randomUUID()}`;
  fs.appendFileSync(
    process.env.GITHUB_OUTPUT,
    `${name}<<${delimiter}\n${value}\n${delimiter}\n`,
  );
}

function main() {
  const reportPath = process.env.REPORT_PATH;
  const report =
    reportPath && fs.existsSync(reportPath)
      ? JSON.parse(fs.readFileSync(reportPath, "utf8"))
      : null;
  const stacks = (process.env.STACKS ?? "").split(",").filter(Boolean);
  const { markdown, count } = render(
    report,
    stacks,
    process.env.TITLE || "Dependency updates",
  );

  fs.writeFileSync(process.env.MARKDOWN_PATH, markdown);
  console.log(markdown);
  setOutput("report", markdown);
  setOutput("updates-count", count);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href
) {
  main();
}
