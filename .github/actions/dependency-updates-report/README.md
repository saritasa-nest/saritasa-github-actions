# Dependency Updates Report

A GitHub Action that detects project stacks, looks up available dependency updates using [Renovate](https://docs.renovatebot.com/) in dry-run mode and generates a markdown maintenance report.

Nothing is committed and no PRs are created, Renovate is used only for dependency lookups (`--platform=local --dry-run=lookup`).

## Features

- Detects project stacks by dependency files
- Checks only dependency managers related to detected stacks
- Respects Renovate config from the repository (`ignoreDeps`, disabled `packageRules`, `minimumReleaseAge`)
- Generates summary per stack and `Library | In use | Available | Note` table per stack
- Adds report to the job summary and action outputs
- Uploads raw Renovate JSON report as a workflow artifact

## Supported stacks

| Stack            | Detected by                                                                                           | Renovate managers                                                         |
| ---------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `python`         | `pyproject.toml`, `requirements*.{txt,in}`, `requirements/*.{txt,in}`, `Pipfile`, `setup.py`, `setup.cfg` | `pep621`, `poetry`, `pip_requirements`, `pipenv`, `pip_setup`, `setup-cfg` |
| `node`           | `package.json` (including frontend projects: Angular, React, Vue, etc.)                               | `npm`, `nvm`, `nodenv`                                                    |
| `dotnet`         | `*.csproj`, `*.fsproj`, `*.vbproj`, `Directory.Packages.props`, `Directory.Build.props`, `dotnet-tools.json` | `nuget`                                                             |
| `php`            | `composer.json`                                                                                       | `composer`                                                                |
| `go`             | `go.mod`                                                                                              | `gomod`                                                                   |

Directories with dependencies and build output (`node_modules`, `vendor`, `.venv`, `bin`, `obj`, `dist`, etc.) are skipped during detection.

## Report

```markdown
## Dependency updates

Checked stacks: `python`

Libraries with updates: **19**

### Summary

| Stack          | Libraries | Up to date | Major | Minor | Patch | Other | Unchecked | Skipped |
| -------------- | --------- | ---------- | ----- | ----- | ----- | ----- | --------- | ------- |
| python         | 47        | 25         | 4     | 10    | 5     |       | 1         | 2       |

### python — `pyproject.toml`

| Library    | In use   | Available            | Note                                                                     |
| ---------- | -------- | -------------------- | ------------------------------------------------------------------------ |
| sentry-sdk | `2.71.0` | `2.77.0`<br>`3.0.1`  | `2.77.0`: Minor update, safe<br>`3.0.1`: Major update to v3, check changelog for breaking changes (`3.0.2` is newer, waits for minimum release age) |
| django     | `6.1.1`  | `6.1.3`              | Patch update, safe                                                       |
| arrow      | `1.4.0`  | `1.4.0`              | Latest version<br>No releases since 2025-10-18, may be abandoned         |
| drf-spectacular | `0.29.0` | -               | Ignored in Renovate config                                               |
| private-lib | `1.2.0` | -                    | Not checked, lookup failed<br>Failed to look up pypi package private-lib |
```

- Transitive dependencies from lock files are not shown, they are updated by Renovate lock file maintenance
- Dependencies with versions that can't be checked (variables like `${{ inputs.version }}`, local paths) are hidden
- Dependencies whose lookup failed (registry errors, private packages without credentials, etc.) are counted as `Unchecked` and shown with Renovate warnings, not as up to date
- Branch or floating tag references (e.g. `main`, `latest`) are shown as `Tracks main, not pinned to a version`
- `Files` column is added when stack has several dependency files

## Inputs

| Input               | Required | Default               | Description                                                              |
| ------------------- | -------- | --------------------- | ------------------------------------------------------------------------ |
| `github-token`      | No       | `${{ github.token }}` | Token used by Renovate for github.com lookups to avoid rate limits       |
| `working-directory` | No       | `.`                   | Directory with the project to check. Renovate config is read from the git root, scan is limited to this directory |
| `stacks`            | No       | `auto`                | `auto` to detect stacks or comma-separated list of stacks to check       |
| `renovate-version`  | No       | `44.258.3`            | Renovate npm package version                                             |
| `node-version`      | No       | `24`                  | Node.js version used to run Renovate (Renovate requires 24+)             |
| `log-level`         | No       | `info`                | Renovate log level                                                       |
| `title`             | No       | `Dependency updates`  | Report title                                                             |
| `job-summary`       | No       | `true`                | Add report to the job summary                                            |
| `upload-artifact`   | No       | `true`                | Upload raw Renovate JSON report as a workflow artifact                   |
| `artifact-name`     | No       | `dependency-updates-report` | Artifact name, must be unique within a workflow run                |
| `artifact-retention-days` | No | -                     | Number of days to keep the artifact, repository default is used if empty |

## Outputs

| Output          | Description                                          |
| --------------- | ---------------------------------------------------- |
| `stacks`        | Comma-separated list of checked stacks               |
| `updates-count` | Number of libraries that have available updates      |
| `report`        | Markdown report                                      |
| `report-json`   | Path to raw Renovate JSON report                     |
| `artifact-id`   | ID of the uploaded artifact with Renovate JSON report |
| `artifact-url`  | URL of the uploaded artifact with Renovate JSON report |

## JSON artifact

Raw Renovate report (`renovate-report.json`, [`--report-type=file`](https://docs.renovatebot.com/self-hosted-configuration/#reporttype)) is uploaded as `dependency-updates-report` artifact. It can be downloaded:

- from the workflow run page
- in the next jobs of the same workflow run with `actions/download-artifact`
- by external services via GitHub API using `artifact-id` output: [Download an artifact](https://docs.github.com/en/rest/actions/artifacts#download-an-artifact)

```yaml
  process-report:
    needs: dependency-updates-report
    runs-on: saritasa-rocks-eks
    steps:
      - name: Download dependency updates report
        uses: actions/download-artifact@v8
        with:
          name: dependency-updates-report
      - name: Process report
        run: jq '.repositories[].packageFiles | keys' renovate-report.json
```

> **Note:** Renovate JSON report format is [experimental](https://docs.renovatebot.com/self-hosted-configuration/#reporttype) and may change between Renovate versions.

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
      artifact_retention_days: "7"
    secrets:
      # Optional, needed when dependencies come from private repositories
      lookup_token: ${{ secrets.LOOKUP_TOKEN }}
      # Optional, raw Renovate JSON report is sent to `report_url` when set
      report_api_key: ${{ secrets.DEPENDENCY_REPORT_API_KEY }}
```

When `report_api_key` secret is set, raw Renovate JSON report is sent as `POST` request to `report_url` input (default `https://api.tessa.saritasa.rocks/api/v1/ai/dependency-reports/process/`) with `X-API-KEY` header and `workflow_run_id` query param (caller workflow run ID).

Reusable workflow artifact inputs: `upload_artifact` (default `true`), `artifact_name` (default `dependency-updates-report`), `artifact_retention_days`.

Reusable workflow outputs: `stacks`, `updates_count`, `report`, `artifact_id`, `artifact_url`.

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

Renovate can't look up packages from private registries (private NuGet feeds, npm registries, etc.) without credentials, such packages are shown as `Unchecked` in the report.
