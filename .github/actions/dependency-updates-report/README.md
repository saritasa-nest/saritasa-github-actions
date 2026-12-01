# Dependency Updates Report

A GitHub Action that detects project stacks, looks up available dependency updates using [Renovate](https://docs.renovatebot.com/) in dry-run mode and generates a markdown maintenance report.

Nothing is committed and no PRs are created, Renovate is used only for dependency lookups (`--platform=local --dry-run=lookup`).

## Features

- Detects project stacks by dependency files
- Checks only dependency managers related to detected stacks
- Respects Renovate config from the repository (`ignoreDeps`, disabled `packageRules`, `minimumReleaseAge`)
- Generates summary per stack and `Library | In use | Available | Note` table per stack
- Adds report to the job summary and action outputs

## Supported stacks

| Stack            | Detected by                                                                                           | Renovate managers                                                         |
| ---------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `python`         | `pyproject.toml`, `requirements*.txt`, `Pipfile`, `setup.py`, `setup.cfg`                             | `pep621`, `poetry`, `pip_requirements`, `pipenv`, `pip_setup`, `setup-cfg` |
| `node`           | `package.json` (including frontend projects: Angular, React, Vue, etc.)                               | `npm`, `nvm`, `nodenv`                                                    |
| `dotnet`         | `*.csproj`, `*.fsproj`, `*.vbproj`, `Directory.Packages.props`, `Directory.Build.props`, `dotnet-tools.json` | `nuget`                                                             |
| `php`            | `composer.json`                                                                                       | `composer`                                                                |
| `go`             | `go.mod`                                                                                              | `gomod`                                                                   |
| `github-actions` | `.github/workflows/*.yaml`, `action.yaml`                                                             | `github-actions`                                                          |

Directories with dependencies and build output (`node_modules`, `vendor`, `.venv`, `bin`, `obj`, `dist`, etc.) are skipped during detection.

## Report

```markdown
## Dependency updates

Checked stacks: `github-actions`, `python`

Libraries with updates: **19**

### Summary

| Stack          | Libraries | Up to date | Major | Minor | Patch | Other | Skipped |
| -------------- | --------- | ---------- | ----- | ----- | ----- | ----- | ------- |
| github-actions | 3         | 2          |       |       |       | 1     |         |
| python         | 47        | 26         | 4     | 10    | 5     |       | 2       |

### python — `pyproject.toml`

| Library    | In use   | Available            | Note                                                                     |
| ---------- | -------- | -------------------- | ------------------------------------------------------------------------ |
| sentry-sdk | `2.71.0` | `2.77.0`<br>`3.0.1`  | `2.77.0`: Minor update, safe<br>`3.0.1`: Major update to v3, check changelog for breaking changes (`3.0.2` is newer, waits for minimum release age) |
| django     | `6.1.1`  | `6.1.3`              | Patch update, safe                                                       |
| arrow      | `1.4.0`  | `1.4.0`              | Latest version<br>No releases since 2025-10-18, may be abandoned         |
| drf-spectacular | `0.29.0` | -               | Ignored in Renovate config                                               |
```

- Transitive dependencies from lock files are not shown, they are updated by Renovate lock file maintenance
- Dependencies with versions that can't be checked (variables like `${{ inputs.version }}`, local paths) are hidden
- Branch references (`@main`) are shown as `Tracks main, not pinned to a version`
- `Files` column is added when stack has several dependency files

## Inputs

| Input               | Required | Default               | Description                                                              |
| ------------------- | -------- | --------------------- | ------------------------------------------------------------------------ |
| `github-token`      | No       | `${{ github.token }}` | Token used by Renovate for github.com lookups to avoid rate limits       |
| `working-directory` | No       | `.`                   | Directory with the project to check                                      |
| `stacks`            | No       | `auto`                | `auto` to detect stacks or comma-separated list of stacks to check       |
| `use-repo-config`   | No       | `true`                | Respect Renovate config from the repository                              |
| `renovate-version`  | No       | `44.258.3`            | Renovate npm package version                                             |
| `node-version`      | No       | `24`                  | Node.js version used to run Renovate (Renovate requires 24+)             |
| `log-level`         | No       | `info`                | Renovate log level                                                       |
| `title`             | No       | `Dependency updates`  | Report title                                                             |
| `job-summary`       | No       | `true`                | Add report to the job summary                                            |

## Outputs

| Output          | Description                                     |
| --------------- | ----------------------------------------------- |
| `stacks`        | Comma-separated list of checked stacks          |
| `updates-count` | Number of libraries that have available updates |
| `report`        | Markdown report                                 |
| `report-json`   | Path to raw Renovate JSON report                |

> **Note:** the action installs Node.js with `actions/setup-node`, so Node.js version in the job is changed for the next steps.

## Usage

### Reusable workflow

The simplest way is to use `dependency-updates-report.yaml` reusable workflow, it checks out the repository and runs the action:

```yaml
---
name: Dependency updates report

on:
  schedule:
    # Run at 09:00 UTC every Monday https://crontab.guru/#0_9_*_*_1
    - cron: '0 9 * * 1'
  workflow_dispatch:

jobs:
  dependency-updates-report:
    uses: saritasa-nest/saritasa-github-actions/.github/workflows/dependency-updates-report.yaml@v7.1
```

With custom inputs:

```yaml
jobs:
  dependency-updates-report:
    uses: saritasa-nest/saritasa-github-actions/.github/workflows/dependency-updates-report.yaml@v7.1
    with:
      runner: saritasa-rocks-eks
      stacks: node,dotnet
      working_directory: src
      use_repo_config: false
    secrets:
      # Optional, needed when dependencies come from private repositories
      lookup_token: ${{ secrets.LOOKUP_TOKEN }}
```

Reusable workflow outputs: `stacks`, `updates_count`, `report`.

### Composite action

```yaml
steps:
  - name: Checkout code
    uses: actions/checkout@v7
  - name: Generate dependency updates report
    id: report
    uses: saritasa-nest/saritasa-github-actions/.github/actions/dependency-updates-report@v7.1
    with:
      stacks: auto
  - name: Show updates count
    env:
      UPDATES_COUNT: ${{ steps.report.outputs.updates-count }}
    run: echo "Libraries with updates: ${UPDATES_COUNT}"
```

## Private registries

Renovate can't look up packages from private registries (private NuGet feeds, npm registries, etc.) without credentials, such packages won't have updates in the report.
