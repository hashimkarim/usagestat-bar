# Remote hub source

Status: implemented on a branch, 2026-12-20. Not released: the daemon release comes first.

**Pairing replaced the address and token on 2026-12-20.** The backend's
[slice 7](../../../usagestat/specs/remote-hub/slices/07-pairing.md) owns it. Where the older
slices below speak of a hub URL, a read token, `hub-token` or Test connection, this holds instead:

- Preferences take a pairing code. `usagestat-bar/hubs` (0600) holds this computer's permanent
  ID and the paired hub's ID, token, pin, addresses and last working address. There is no
  `hub-url` setting.
- Entry metadata belongs to a hub ID. Another hub clears the old readings; a new token or address
  of the same hub does not.
- GLib reports certificates through signals, sometimes on a thread where GJS blocks callbacks.
  A pin check there was skipped in some runs. `hub.js` therefore opens pinned connections itself
  and compares the certificate before it writes the request. Do not move this back to Soup.

A computer with only UsageStat Bar installed can display usage held by a hub.
The same client handles hub-owned logins and readings combined from reporting
machines. Local remains the default. Sources are mutually exclusive.

The backend [overview](../../../usagestat/specs/remote-hub/README.md),
[wire contract](../../../usagestat/specs/remote-hub/contract.md),
[bar slice](../../../usagestat/specs/remote-hub/slices/03-bar-hub-mode.md) and
[snapshot fixture](../../../usagestat/specs/remote-hub/fixtures/snapshot.json)
are authoritative. Do not duplicate the wire schema here.

## Scope and assumptions

GNOME and all existing Linux desktop adapters are in scope. Windows and macOS
are deferred by the backend slice. “No daemon” means no usagestat backend daemon:
Linux panels still require the bar's existing GJS desktop companion. The backend slice prohibits
usage CLI or provider command subprocesses; launching the bar
companion, preferences or an explicitly selected browser link remains necessary.
No login, remote configuration editing, multi-hub view or local/hub aggregation.

Keep exact validation, accounting and freshness in code. No model inference is
needed. Retain the existing local behavior and tests.

## Findings against the current code

- `extension.js:366` and `platforms/linux/model.js:153` refresh independently.
  Shared source selection must also cover startup, rendering and preferences:
  `platforms/linux/model.js:119` discovers the CLI and loads config, while
  `extension.js:458` reloads providers during rendering. Merely branching refresh
  would still create local configuration.
- `preferences.js:708`, `:980` and `:1395` load config. Hiding widgets after
  constructing local pages is insufficient. Hub pages must avoid constructing
  those pages, including shared pin and provider customization controls.
- `cli.js:321` chooses local calendar dates; `cli.js:366` drops completeness
  flags and substitutes zero for absent rows. The adapter needs explicit UTC
  selection and must retain unknown/incomplete amounts. An absent provider cost
  summary is unavailable, not zero.
- `platforms/linux/model.js:274` builds a separate desktop view document. Hub
  connection state, entry staleness and machine context need explicit view data;
  wire fields do not automatically reach panel consumers.
- `platforms/plasma/contents/ui/ProviderPage.qml:115` and `:177` hide windows and
  costs on provider error. A connection failure must use a separate warning so
  the last good readings remain visible. Apply the same rule to GNOME and GTK.
- `platforms/linux/model.js:348` allows HTTP links. Hub links must follow the
  contract's HTTPS rule, including metadata fallbacks.
- Existing identity helpers distinguish base IDs and configured keys
  (`config.js:167`, `:173`). Hub entries must preserve the supplied opaque key,
  never reconstruct it from provider IDs or display names.

## Slices

Each slice is independently reviewable; implementation starts only after approval.
Complete 1–3 before 4–5; 6 accepts their integrated result.

### 1. Source boundary and settings

Introduce one source interface used by both refresh loops: obtain entries and
normalized readings, refresh, cancel and dispose. The local adapter wraps the
existing CLI behavior. Select the source before config discovery, config watches,
provider loading, manifest lookup or preference-page construction.

Add the source, URL and hidden-entry settings described by the backend slice.
Keep local defaults for configured installations. On a clean install, present
source selection before any local config creation, including extension/companion
startup and preference construction; defer local initialization until selected.
Store the token and its bound address in `usagestat-bar/hub-token` under
`XDG_CONFIG_HOME` (the standard user config directory when unset), with
0600 file permissions and a private parent directory; never serialize it into
settings, desktop view documents, diagnostics or command arguments. Replacement
must not expose a partially written token.

Keep preferences keyed by the exact entry key. Preserve inactive and unknown
keys in existing pin/window/customization maps; filtering for display must not
rewrite stored lists. Source switching cancels timers and in-flight work, clears
visible data from the old source and resets notification baselines. A generation
check prevents late replies from repopulating the new view. Changing hub URL
also invalidates retained readings from the old endpoint and requires a newly
entered token. Never send the previous address’s token to the new address. Watch
token replacement/deletion across processes and immediately cancel old requests,
reload credentials and refresh or show setup; do not wait for the interval.

Verify: both engines and preferences start in hub mode with an empty isolated
home and a CLI spy that fails on invocation. No local usagestat directory is
created. Switch both directions with delayed requests and confirm independent
pins and window choices survive. Verify token permissions and redacted failures.

### 2. Hub transport and validation

Use the existing Soup 3 approach with contract-compliant origin/path-prefix
handling, certificate validation, no redirects and HTTP only for literal
`127.0.0.1` and `[::1]`. Enforce
15-second timeout and an 8 MiB response limit while reading, not only after
allocating the full response. Reject malformed required structure, duplicate
entry keys and unsupported schemas; ignore unknown optional fields.

One snapshot GET per scheduled refresh, regardless of provider count. Coalesce
overlapping refreshes. Manual refresh is labelled “Refresh from hub” and reads
only the snapshot again; it does not request probes from the hub or agents.
Test connection uses this transport and reports hub name/version, machines and
entry count without persisting an unvalidated draft token or changing the active
view. There are no hub icon requests or remote refresh POSTs.

Classify HTTP 502, 503 and 504 as temporarily unreachable before parsing the
body, including HTML or empty proxy responses. Retain data with its age and retry
at the next interval. Distinguish invalid token, wrong role, disabled hub,
wrong endpoint, unreachable transport, malformed document and unsupported schema.
Never fall back to local. Never print raw response bodies or authorization data.

Verify with a local fixture server: request counts, path prefixes, cancellation,
timeout, response size, redirect refusal, bad certificates, every status and
schema error, and token absence from diagnostics. No live credentials required.

### 3. Snapshot and cost adaptation

Build entries in hub order with `key` as identity and `providerId` for artwork
and cost lookup. Normalize each backend snapshot once; attach the corresponding
provider-wide log estimate without summing it across accounts. These estimates
cover the contract’s LocalSource providers; real billing remains in each entry
and must never be merged into log costs. Preserve the
entry's display name, machine membership, stale flag and supplied safe links.
Missing-auth readings direct the user to setup on the hub or reporting machine,
not local provider login controls. In both engines classify errors from
`snapshot.state`, never source strings or badge colors. Show every text line
received from the hub; bypass `isCostTextMetric` only for hub normalization.

Preserve each progress metric’s stable `id` through normalization, window choices,
panel selection and notifications; never use primary/secondary position or label
as identity in hub mode. On receipt and clock ticks, including offline, remove
windows whose resetsAt has passed, clear pace and display the awaiting-reading
message from `resetWindows`, including locally expired labels. Do not shift saved
window choices when an earlier window disappears.

Extend normalization to select UTC Today/Yesterday in hub mode while leaving
local mode unchanged. Preserve per-day and total completeness flags and label
lower-bound money and token amounts visibly. Preserve uncertain zero through
both `hasCostData` (`cli.js:356`) and `_costSummaryHasData`
(`extension.js:1649`); their positive-value checks currently hide an all-zero
incomplete summary. Preserve a valid known-zero summary; unavailable
cost data must not acquire invented totals. Per the contract, an absent daily row
means no recorded usage and renders as zero. Uncertain days have an explicit row
with `costKnown: false`, even when the amount is zero; preserve that distinction.
A provider absent from `costs` remains unavailable.

Use reading fetchedAt for entry age and separately track last successful receipt
and generatedAt for connection state. Failed refreshes cannot reset freshness.
Suppress threshold notifications for stale data and initial source loads; maintain
age/staleness while offline even if no new response arrives.

Verify the supplied fixture at a fixed clock on 19 December 2026 in UTC and a
zone on a different calendar day. Check both Claude identities, the single shared
Claude cost, incomplete Codex cost, stale Copilot and OpenRouter missing-auth.
Add known-zero, absent-day, explicit uncertain-zero, missing-provider-cost,
malformed and empty-provider cases. Test duplicate window labels with distinct
IDs, expiry while offline, surviving window choices, all received billing text,
and provider states with absent or misleading badge colors/source strings.

### 4. Preferences and safe actions

Provide source choice, URL, masked token entry, Test connection and per-entry
visibility. Keep appearance, pins, thresholds and windows available for hub
entries. Do not construct local login, CLI, plugin or custom-command controls in
hub mode. Disable local dashboard actions and local setup shortcuts at dispatch
as well as hiding them. Switching source must rebuild the appropriate controls.
`fillPreferencesWindow` currently constructs ProvidersPage first
(`preferences.js:3491`), which calls loadConfig at line 1395; AppearancePage does
so at line 708. Branch before constructing these local dependencies.
BehaviourPage’s construction runs CLI/plugin checks (`preferences.js:453`, `:591`);
exclude those parts and MaintenancePage’s local tools in hub mode.

GNOME preferences have no access to the extension’s in-memory entries (`prefs.js`).
Use an endpoint-scoped, non-secret entry cache containing keys, names, base IDs
and window IDs/labels for customization; never tokens or full readings. Missing
cache shows setup/Test connection, not local config. Test connection can populate
entry metadata. Refresh the metadata when a valid snapshot changes entries and
ignore metadata from another endpoint. Both preference hosts must notice changes.
Test separate-process preferences and token replacement while requests are active.

Use only the bar’s bundled/updated artwork and a generic icon for unknown
providers. No hub icon fetching or cache is needed. Use only HTTPS external hub
links, including fallbacks.

Verify preferences in isolation without a backend installation, successful and
failed connection tests, entry visibility, generic icon fallback and action routing.
No token may appear in screenshots or recordings.

### 5. Desktop view and rendering

Add source-level connection warning and success age separately from provider
errors. Preserve good windows and costs during hub failures; show stale age and
dimming without hiding numbers. Render explicit initial setup, no providers,
all entries hidden and initial failure states. Distinguish hub connectivity from
provider service status. Include machine context without adding another data
fetch or attempting client-side aggregation.

Carry these fields through the Linux view protocol, GTK details and generated
panel assets. Review Cinnamon and Plasma's independent view consumers, along
with Waybar, Polybar, XFCE, MATE, Budgie, LXQt, COSMIC and tray launch/adapters.
Native adapters continue consuming the companion's view rather than calling the
hub themselves. Update Plasma's error visibility logic where needed so retained
usage remains visible. Panel tooltips must expose warning/age even when collapsed.

Verify view contracts for all consumers, including unknown fields and empty views.
Run GNOME and one real GJS panel session with fixture-backed success, offline,
stale and auth-failure states in light and dark. Follow the backend slice's
screenshot-critique and compare-screenshots review requirements at implementation
time; no visual verification is claimed by this specification.

### 6. Packaging, acceptance and guide

Include new source modules and schema keys in GNOME and Linux packages. Verify
Soup availability in target packages; do not make a local usagestat installation
a requirement for hub mode. Document token-file setup, source switching, UTC
cost dates, provider-wide costs and troubleshooting. Preserve unrelated ongoing
distribution work.

Run `bash tests/run.sh` and `bash tests/linux/run.sh` from the bar repository,
plus the new isolated hub contract suite and relevant package checks. Record
exact commands, failures by name and live desktop evidence. Backend acceptance
requires the agreed contract revision and a real hub; CI remains the release
arbiter. Do not publish without authorization.

## Backend decisions

Confirmed in the authoritative contract and bar slice on 2026-12-19. No additional
snapshot fields or outstanding contract changes are needed.

1. An absent daily row means no recorded usage and renders as zero. Uncertainty
   is represented by an explicit `costKnown: false` row, including a zero amount.
   A provider absent from `costs` means unavailable. `cli.js:366` must retain
   completeness flags so uncertain zero is distinguishable from known zero.
2. Hub mode prohibits CLI and provider commands; the bar's desktop companion is
   allowed. `platforms/linux/main.js:28` owns the shared model and
   `platforms/plasma/contents/ui/main.qml:18` identifies its launcher. Existing
   desktop ports remain consumers of the companion's view.
3. HTTP 502, 503 and 504 mean temporarily unreachable regardless of response body;
   retain the last data with its age and retry at the next interval.
4. The revised contract removes remote refresh and hub icons, introduces stable
   window IDs and resetWindows, and keeps real billing text separate from log
   estimates. Slices above reflect these decisions.
5. Token storage follows XDG_CONFIG_HOME and binds credentials to the address;
   first-run source selection precedes local config creation. Separate-process
   preferences use non-secret entry metadata and token changes take effect at once.
6. The hub always sends `state`. A missing or unknown `state` counts as `ready`.
   `no-data` and `unsupported` are neutral messages, not errors.

## Evidence and what is left

`hub/` owns the source choice, transport, validation and retained readings;
`prefs/sourcePage.js` is the Source page. Both refresh loops consume them.

| Command | Covers |
|---|---|
| `bash tests/run.sh` | Transport, every response state, normalization |
| `bash tests/linux/run.sh` | Companion model in an empty home with a CLI spy |
| `USAGESTAT_TEST_HUB=1 bash tests/gnome-session.sh` | Real GNOME popup, alerts and preferences; GTK preferences and details window |
| `bash tests/gnome-session.sh` | Local mode is unchanged |
| `bash tests/package.sh` | Archive contents |
| `python3 tests/linux/system-package.py` | Distribution staging |

The companion also read a real hub daemon running in temporary folders, and kept
its numbers after the token was removed and after the daemon stopped.

On 2026-12-26 commit `7720627` and the real daemon (usagestat `d71abf2`) ran in separate
containers on two networks without internet, with made-up data. A one-off script covered:

- pairing from another computer, also through the Caddy example of the usagestat guide;
- used and expired codes, removal, and Preferences pairing, checking and forgetting;
- moving between two networks (one 3-second try of the old address), a hub restart, and
  another device at the hub's address, which received no request;
- costs of two computers added up.

Hub mode also ran in real XFCE, MATE, LXQt, Budgie, Cinnamon, Waybar (Sway) and Polybar (i3)
panels against the fixture hub: online, unreachable, removed and back. They kept the numbers
and never ran the CLI. Tooltips and popups were not opened there.

Left before release:

- Plasma, COSMIC, Hyprland, bspwm and the tray in hub mode. Plasma's own shell crashed in the
  lab image, also without the bar.
- Two physical computers, a tailnet between them, and a hub's firewall.
- Known display limits, also in local mode: popup tab meters fill by use while the
  main meters follow the chosen meaning; long account names are cut in tabs. In the
  GTK window the dashboard icon is missing from Adwaita's theme, and tab icons keep the old
  colour until the next update after a light/dark switch.
- An old reading keeps its green service dot and states its age twice.
