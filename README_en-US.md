<div align="center">

# dsh-system-monitor-plugin

![Version](https://img.shields.io/badge/version-0.4.2-2f6feb)
![License](https://img.shields.io/badge/license-Apache--2.0-3c8d40)

[简体中文](README.md) | **[English]**

</div>

dsh-system-monitor-plugin is a system monitoring plugin for DeepSeek Harness (dsh). It adds a System Monitor tab to the conversation area, collects CPU and memory usage for the dsh process tree and handles reported by agents, and presents it in four dimensions: current session, processes, sessions, and subagents. It also shows whole-machine shares for Others and Idle.

## Features

- Collects CPU and memory usage for the dsh process tree and agent-reported handles; CPU usage is derived from the cumulative CPU time delta between consecutive samples.
- Shows resource usage in four dimensions: current session, processes, sessions, and subagents; attributes processes to sessions and shows subagent cost separately.
- Provides CPU and memory share bars for each dimension and detail tables sortable by CPU, memory, or name.
- Supports hiding optional columns, row retention, manual row removal, browser-local preferences, and snapshot export.
- Provides the `system_monitor_report` tool for agents to report process handles.
- On a query or snapshot request failure, the last successful snapshot is kept and the panel shows "Monitoring source unavailable"; it also shows that status if sampling has never succeeded. "Degraded" is used when the query source falls back to a secondary command, unreadable processes exist, or the sample looks suspicious.
- Collects processes on Windows, Linux (including WSL), macOS, and other Unix-like platforms.

## Compatibility

| Item | Description |
|:---:|:---:|
| dsh version | `>=0.4.0-rc.1 <0.4.1-0 \|\| >=0.3.0-rc.1 <0.4.0-0` |
| Supported profiles | `web`, `desktop`; both use the same plugin package |
| Node.js | `>=20` |
| UI languages | Simplified Chinese and English; other host languages fall back along the host language chain and ultimately to English |

### dsh version range

- `0.3.0` line: starts at `0.3.0-rc.1`, upper bound `<0.4.0-0`; covers versions from rc.1 on the `0.3.0` line and later `0.3` stable releases.
- `0.4.0` line: starts at `0.4.0-rc.1`, upper bound `<0.4.1-0`; covers the `0.4.0` line and excludes `0.4.1` and its prereleases.
- Under standard SemVer matching, prereleases of `0.3.0` and `0.4.0` themselves and stable releases on both lines are in range; prereleases of `0.3.1` and later `0.3` revisions are accepted only when the host matches with `includePrerelease`.
- The same range is used by `engines.dsh` and by the `@deepseek-ai/dsh-tools` peer dependency.

## Installation

You need dsh installed and a target profile. Install from npm into the `web` profile:

```sh
dsh plugin --profile web add dsh-system-monitor-plugin
```

Install from a local tarball:

```sh
dsh plugin --profile web add ./release/dsh-system-monitor-plugin-0.4.2.tgz
```

`dsh plugin --profile <name> <args...>` forwards to pnpm inside that profile directory. On first use it initializes the profile and adds plugin packages that declare `dsh.bundle` to the profile bundle list. For the `desktop` profile, replace `web` with `desktop`.

Uninstall:

```sh
dsh plugin --profile web remove dsh-system-monitor-plugin
```

## Usage

Start dsh and open a session. In the conversation area tab bar, select the System Monitor tab. The client polls the same-origin endpoint serially, waiting 1000 ms after each request finishes before the next one. The panel shows:

- After a snapshot is available, the top summary shows the monitored process count and a status badge (Normal, Degraded, or Monitoring source unavailable).
- Four resource cards: Current Session Process Resources, Process Resources, Session Resources, and Subagent Resources.
- Each card header shows its count and CPU and memory totals for the dimension, followed by CPU and memory share bars, a legend, and a detail table.
- A system information row: sampled at, platform, poll interval, logical cores, total memory, dsh process ID, other application process count, plus container quota and unreadable process count when present. The raw collection failure reason is given only in exported text when an older snapshot is available.
- CPU or memory usage at or above 90% is highlighted.

"Current Session Process Resources" groups processes of the current session and its spawned subagent sessions; its header also shows a "Subagent processes" total. "Session Resources" merges sessions attributed to subagents into one "Subagent" row. "Subagent Resources" lists each subagent individually; subagents spawned by the current session are marked "Current session".

Each card header is also a collapse toggle and is expanded by default; the collapsed state is stored in the browser. The action column at the end of each detail table can remove all rows for an identity: processes by name and sessions by session ID. Removal applies only to the current page and is not written to storage; the identity is restored after it has been absent for one round and then appears again.

### Share bars and reading the numbers

- Each share bar has three fixed-width lanes: Others 20%, dsh and its subprocesses 60%, and Idle 20%. Lane widths do not change with actual usage; values are given by the labels below the segments and by tooltips. The middle lane distributes width by member usage weight, with floor, largest-member cap, and fallback rules.
- CPU collection and deltas always use whole-machine percentages. The denominator is the effective CPU quota cores (which may be fractional, for example 1.5 cores); when there is no effective quota it is the available logical processor count. The available logical processor count is bounded by affinity/cpuset: Linux reads `Cpus_allowed_list` from `/proc/self/status`; other platforms use `os.availableParallelism()`. On Linux, a failed read falls back to the online logical processor count. Linux does not use the rounded-down `os.availableParallelism()` result as its core count.
- A cgroup CPU quota takes effect when it is greater than 0 and not greater than the available logical processor count. The panel can switch to a single-core display: single-core value = whole-machine value × scope core count (effective quota cores if present, otherwise the available logical processor count). Multithreaded processes may exceed 100%; high-load warnings are always judged on a whole-machine basis.
- Memory adapts its unit between KB, MB, and GB by magnitude; exact zero is shown as `0 B`. Percentages use three tiers: exact zero as `0%`, non-zero below 0.01% as `<0.01%`, and otherwise two decimal places.
- Row retention: rows for an identity (process by name, session by ID) remain visible with zeroed values while unsampled, and are removed after `retainRounds` rounds. Default 10, range 5 to 60.
- On Linux, container CPU and memory quotas are read from cgroup v2 or v1 visible to the current runtime environment; the host is not penetrated. A CPU quota takes effect when it is greater than 0 and not greater than the available logical processor count; a memory quota takes effect when it is less than visible physical memory.

### Panel settings

The Settings button at the top right of the panel opens the settings subpage, which replaces the four resource cards. Press ESC or Close to collapse it. Settings include:

- Names inside lanes
- CPU scope: Whole machine or Single core
- Columns per view: Single column or Two columns
- Table sort: Default, CPU, Memory, or Name
- Visible columns: PID, Parent, Session, Memory %
- Row retention rounds: 5 to 60
- Lane color strategy: Cycle through existing colors or Auto-append midpoints
- Lane color pool: 10 to 64 colors
- Snapshot export: Copy snapshot

Except for snapshot export, these settings are written to browser-local preferences and affect only the current browser; plugin configuration is used when no local preference has been changed. Snapshot export is triggered explicitly by the user; the text is written only to the local clipboard, does not go through dsh channels, and is not written back to the collector. Each value line in the exported snapshot carries its own CPU and memory labels.

The panel uses its own blue and white palette and adapts to the host light and dark themes; typography follows the host content font size setting. Card header rows carry `aria-expanded` and can be collapsed from the keyboard; status changes are announced via `aria-live`; focus moves into the settings subpage when it opens and returns to the entry button after ESC closes it; share bars and value columns provide screen-reader descriptions.

## Configuration

Set options in the `config` of the plugin row `system-monitor` in the host plugin settings or profile configuration. The configuration is validated and filled with defaults by the Schemastery schema at plugin load; invalid or out-of-range values fail plugin loading. Later configuration layers replace the entire `config` value rather than deep-merging keys, so restate the full object when overriding.

| Option | Type | Default | Range | Description |
|:---:|:---:|:---:|:---:|:---:|
| `pollInterval` | number | `1000` | `250` to `60000` | Resource collection polling interval in milliseconds; integer |
| `laneNames` | boolean | `true` | - | Whether to show names inside share-bar lanes; when off, only tooltips remain |
| `columns` | number | `1` | `1` or `2` | Number of panel view columns; falls back to one column when available width is below 720 pixels |
| `cpuScope` | string | `machine` | `machine` or `core` | CPU display scope: whole machine or single core; collection scope is unchanged |
| `retainRounds` | number | `10` | `5` to `60` | Consecutive unsampled rounds before the rows for an identity are removed; values are zeroed meanwhile |
| `laneColorPool` | string[] | 16-color default pool | 10 to 64 colors | Color pool used in order by ordinary processes and sessions; hex colors |
| `laneColorStrategy` | string | `cycle` | `cycle` or `midpoint` | Color strategy when members exceed the pool capacity: cycle or auto-append midpoints |

The default 16 colors of `laneColorPool` are `#3d7ea6`, `#12a3b4`, `#6d5bd6`, `#1f9d5b`, `#d9822b`, `#cf4a63`, `#4a63b8`, `#0f9b9b`, `#8d5bd6`, `#5aa02c`, `#e0a12b`, `#c2417a`, `#3b82a0`, `#158f7a`, `#8a6a3b`, and `#6b7a99`. The pool is normalized on read: invalid or duplicate colors are dropped and the default pool tops up a short pool. Colors added by `midpoint` are appended to the end of the pool; when all candidates are taken or the pool reaches 64 colors, the strategy falls back to cycling.

Except for `pollInterval`, these display options can be overridden by browser-local preferences from the panel settings subpage. Table sorting, hidden columns, and collapsed card state exist only in browser-local preferences and are not plugin configuration.

## Agent process handle reporting

The plugin monitors the dsh process tree and reported handles and attributes as many of those processes to sessions as it can. For process handles it cannot identify on its own (for example a subagent process outside the tree), an agent can call the `system_monitor_report` tool in a session. Reported handles are combined with the process tree for collection.

### Input

`handles` (required) is an array of process handles. Fields per item:

| Field | Type | Required | Constraints | Description |
|:---:|:---:|:---:|:---:|:---:|
| `pid` | number | Yes | safe integer, `1` to `2147483647` | Process ID |
| `name` | string | No | non-blank, at most 120 characters | Readable name; overrides the panel display name when provided |
| `parentPid` | number | No | safe integer, `1` to `2147483647`, must not equal `pid` | Parent process ID; overrides the displayed parent when provided |
| `sessionId` | string | No | non-blank, at most 200 characters | Session attribution; defaults to the session that made the call |

Elements of `handles` that are not objects are also rejected per item without affecting other handles in the batch. Extra fields are ignored. Example:

```json
{
  "handles": [
    { "pid": 12345, "name": "worker", "sessionId": "session-abc" },
    { "pid": 12346, "parentPid": 12345 }
  ]
}
```

### Receipt and rules

The tool returns a JSON string with this structure:

| Field | Type | Description |
|:---:|:---:|:---:|
| `accepted` | number | Number of handles actually added to monitoring by this call |
| `rejected` | array | List of `{ pid, reason }` for per-item validation failures; `pid` is `0` when it is not a finite number |
| `message` | string | Summary text including the accepted count and, when non-zero, the rejected count, merged duplicates, and overflow count |

- Per-item validation runs before deduplication. Among valid items with the same `pid`, only the first is accepted; the rest count toward the duplicate count in `message`. Repeated invalid items for the same positive numeric `pid` record one rejection reason.
- At most 256 handles are accepted per call. Items over the limit are not placed in `rejected`; their actual count is written to `message`. Invalid and duplicate items do not consume slots.
- The total number of stored reported handles is also capped at 256. When a new `pid` arrives at capacity, the earliest reported handle is evicted.
- If an accepted handle cannot be read in the current collection round, it enters a 3-round grace period. It is retried each round while its reported session attribution is retained; it is removed from the set once the grace period is exceeded.
- The receipt reflects per-item validation and acceptance by this call only; it does not promise that a handle will be visible in the panel. A `pid` that the platform cannot enumerate or that cannot be read will not appear.
- The tool name, tool description, and receipt text are model-facing and do not switch with the host UI language.

## Permissions and data boundary

- Monitoring data is used only for the plugin panel, which reads it through the anonymous, read-only, same-origin endpoint `GET /api/system-monitor/snapshot` of the host webserver. The endpoint accepts only `GET` and `HEAD`; other methods return `405` with `Allow: GET, HEAD`.
- The endpoint is declared anonymous. Any process that can reach the dsh web port can read the snapshot, including process names, PIDs, parents, CPU and memory usage, and session attribution. Do not expose the dsh web service to untrusted networks.
- Monitoring data is not registered as dsh tool output, events, or model context; agents only receive the `system_monitor_report` receipt.
- Snapshot export writes to the local clipboard only after an explicit user click; it does not pass through dsh channels or write back to the collector.
- To attribute sessions, the plugin reads the host session list, session titles, terminal snapshots, and the `subprocess` spawn entry. The spawn wrapper only passes calls through and observes the child process ID for that spawn; it is restored when the plugin unloads.
- Local writes are limited to two kinds: browser-local preferences under the storage key `dsh-system-monitor:preferences`, and the Linux clock-tick cache `$DSH_HOME/system-monitor-plugin/env.json` (when `DSH_HOME` is unset, `.dsh/system-monitor-plugin/env.json` under the user home directory). The plugin does not send monitoring data to external networks.

## Supported platforms and known limits

### Platform support

| Platform | Collection method | Notes |
|:---:|:---:|:---:|
| Windows | PowerShell: `Get-CimInstance Win32_Process`; falls back to `Get-Process` on failure | The fallback has no parent relationship; the query process spawned each round is excluded from results. The primary source excludes its whole subtree; the fallback excludes only the process itself |
| Linux (including WSL) | `/proc` | Distribution name comes from `/etc/os-release`; a successfully probed clock tick is cached |
| macOS | `ps` with the full field set; falls back to simplified fields on failure | The fallback has no parent relationship or cumulative CPU time |
| FreeBSD, OpenBSD, NetBSD, SunOS, AIX | `ps` | Field arguments are assembled per platform |
| Other platforms | Placeholder query | The plugin still loads; queries fail and the panel shows Monitoring source unavailable |

### Known limits

- Windows and macOS cannot read process environments, so the `DSH_SESSION_ID` source is absent. Terminal mapping, the host spawn anchor, and explicit reporting still work; remaining processes go to dsh host or Unattributed. Linux and WSL can read this source via `/proc/<pid>/environ`.
- A `pid` that the platform cannot enumerate or that cannot be read does not appear in the panel; report receipts only perform per-item validation and do not guarantee visibility.
- On a query or snapshot request failure, the last successful snapshot is kept and the panel shows "Monitoring source unavailable"; the same status appears if sampling has never succeeded. "Degraded" is shown when the query source falls back successfully, unreadable processes exist, or the sample looks suspicious; the unreadable process count is also shown in the system information row.
- On Linux, container CPU and memory quotas are read only from cgroup v2 or v1 limits visible to the current environment; the host is not penetrated. A CPU quota greater than the available logical processor count is treated as invalid; a memory quota greater than or equal to visible physical memory is treated as invalid; in those cases the available logical processor count and visible physical memory are used instead.
- Panel text is available only in Simplified Chinese and English; other built-in host languages (`de`, `es`, `fr`, `ja`, `pt`, `ru`) fall back along the host language chain and ultimately use English. Collection failure reasons are server diagnostic text and are not localized; they appear in exported snapshot text only when an older snapshot is available for export.
- The segmented controls in the settings subpage keep the host `SegmentedControl` tablist semantics, but the panel nodes that their `aria-controls` attributes point to are not rendered, so screen readers encounter tabs without corresponding panels.

## Language support

- Panel text follows the host UI language (not the browser language) and provides only Simplified Chinese (`zh`) and English (`en`) dictionaries.
- Other built-in host languages (`de`, `es`, `fr`, `ja`, `pt`, `ru`) have no plugin dictionary and fall back along the host language chain, ultimately to English.
- The tab label and panel text switch with the host UI language; the tool name `system_monitor_report`, tool description, and receipt text are model-facing and do not switch with the UI language.
- Adding a UI language requires both a translation file and a client dictionary; adding only a translation file will not add the language to the UI.

## How it works

- The plugin runs as a Cordis plugin in dsh, registers under the name `dsh-system-monitor-plugin`, and exports a `Config` schema.
- The collector reads the OS process table at the polling interval, merges agent-reported handles, and computes CPU and memory usage; CPU uses the cumulative CPU time delta between consecutive samples and memory uses the working set.
- Session attribution is merged from the terminal service mapping, a wrapper on the host `subprocess` spawn entry, explicit `sessionId` from the report tool, and the child process environment (`DSH_SESSION_ID`). Session lineage comes from host session headers.
- The plugin registers the snapshot endpoint on the host webserver and registers a tab in the `conversation.view` slot with id `system-monitor` and order 30; the client polls that endpoint same-origin.
- The plugin registers `system_monitor_report` with the dsh tools service; on unload it unregisters the tool, removes the route, and restores the `subprocess` wrapper.
- Cordis, dsh-tools, and client UI modules are provided by the host or profile at runtime; `@deepseek-ai/schemastery` is installed as a package dependency.

## Development

The project uses TypeScript (ESM), tsdown, and pnpm, and requires Node.js `>=20`.

```sh
pnpm install
pnpm build
pnpm check
pnpm typecheck
pnpm pack
```

| Script | Purpose |
|:---:|:---:|
| `pnpm build` | Build with tsdown |
| `pnpm dev` | Watch source changes with tsdown and rebuild |
| `pnpm typecheck` | Type-check with `tsc --noEmit` |
| `pnpm check` | Run source syntax, package manifest, and translation consistency checks plus client artifact structure validation; requires `pnpm build` first |
| `pnpm pack` | Create a tarball and place it in `release/`; post-pack scripts clean old version tarballs and update the `latest` alias |
| `pnpm prepare` | Run `pnpm build` automatically |
| `pnpm prepublishOnly` | Run `pnpm build`, `pnpm check`, and `pnpm typecheck` in order |

You can also run `node scripts/check-official-docs.mjs` to check the included official development docs against upstream.

## Copyright and license

Copyright (c) 2026 [JularDepick](https://github.com/JularDepick).

This project is licensed under the [Apache License 2.0](LICENSE). See [LICENSE](LICENSE) for the full terms and [COPYRIGHT](COPYRIGHT) for copyright information.

## Related links

- [GitHub repository](https://github.com/JularDepick/dsh-system-monitor-plugin)
- [Issues](https://github.com/JularDepick/dsh-system-monitor-plugin/issues)
- [GitHub Releases](https://github.com/JularDepick/dsh-system-monitor-plugin/releases)
- [npm package](https://www.npmjs.com/package/dsh-system-monitor-plugin)
- [DeepSeek Harness official repository](https://github.com/deepseek-ai/deepseek-harness)
- [DeepSeek Harness official plugin development docs](https://github.com/deepseek-ai/deepseek-harness/tree/master/docs/user/develop)
