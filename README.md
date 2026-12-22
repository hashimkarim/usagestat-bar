# UsageStat Bar

The GNOME extension’s [0.2.0 release](https://github.com/hashimkarim/usagestat-bar/releases/tag/v0.2.0) adds **Preferences → CLI → Provider icons**, with daily updates and manual refresh. Install this bar update once; future icon releases arrive independently. The extension release targets GNOME Shell 50.

AI provider usage in your Linux panel, using the `usagestat` CLI. The existing GNOME extension now has ports for Plasma, Cinnamon, MATE, Xfce, LXQt, Budgie, COSMIC, Waybar and Polybar.

For other Linux desktops, see [installation and desktop checks](docs/LINUX.md) and the [current roadmap and support coverage](docs/ROADMAP.md). The September 27 native results are **388 passed, 0 failed, 5 compatibility skips**; see the [verification report](docs/reports/linux-port-fixes-2026-09-27.md). [Linux release automation](docs/RELEASING.md) builds candidate packages and requires native screenshots, videos and passing scenarios before publication. The native CI runner is awaiting host selection; [v0.1.0-rc.1 is published](https://github.com/hashimkarim/usagestat-bar/releases/tag/v0.1.0-rc.1). Windows and macOS are later ports.

The [September 29 release rehearsal](docs/reports/linux-release-rehearsal-2026-09-29.md) repeated the full native matrix against clean-commit candidate archives, with the same **388 passes / 5 skips**, validated screenshots and twelve decoded videos.

## Install

Desktop store and distro-package readiness is tracked in
[desktop distribution](docs/DISTRIBUTION.md). A built package or an empty
repository is not a published installation channel.

### Step 1 — Install the `usagestat` CLI

**Arch / Manjaro (AUR):**
```bash
yay -S usagestat-bin
```

**Homebrew (any distro):**
```bash
brew install hashim-k/tap/usagestat
```

**Ubuntu / Debian (PPA):**
```bash
sudo add-apt-repository ppa:hashimkarim/usagestat
sudo apt install usagestat
```

**Fedora / RHEL / openSUSE (COPR):**
```bash
sudo dnf copr enable hashimkarim/usagestat
sudo dnf install usagestat
```

**GitHub Release (manual):**
```bash
curl -L -o usagestat https://github.com/Hashim-K/usagestat/releases/latest/download/usagestat-linux-x86_64
chmod +x usagestat
sudo install -Dm755 usagestat /usr/local/bin/usagestat
```

### Step 2 — Install the GNOME extension

**From GNOME Extensions:**

Install from [extensions.gnome.org](https://extensions.gnome.org) once listed, or use the GNOME Extension Manager app.

**Manual:**

```bash
./install.sh
```

Restart GNOME Shell — on X11: `Alt+F2`, `r`, Enter. On Wayland: log out and back in.

Then enable:

```bash
gnome-extensions enable usagestat-bar@hashimkarim
```

If the CLI is in a non-standard location, set `USAGESTAT_CLI=/path/to/usagestat` before GNOME Shell starts.

## Show usage from another computer

A computer without `usagestat` or provider logins can show what a
[usagestat hub](https://github.com/Hashim-K/usagestat/blob/main/docs/remote-hub.md)
has combined; that guide covers the hub side. Skip Step 1 above, then:

1. On the hub, run `usagestat hub pair`. It prints a code that works once, for 10 minutes.
2. Here, open **Preferences → Source**, choose **A hub**, paste the code and press **Pair**.

The code contains the hub's addresses and the fingerprint of its certificate, so there is
no address or token to enter. The bar tries each address, for example at home and over
Tailscale, and talks only to the computer with that certificate.

- The bar reads either this computer or one hub, never both, and does not fall
  back. Pins and window choices of each are kept when you switch.
- Providers are set up on the hub. Here you can only hide them.
- If the hub cannot be reached, the last numbers stay with a warning and their age.
- Costs use UTC days and cover all accounts of a provider. `≥` marks a total
  that misses some usage.
- The connection is stored in `~/.config/usagestat-bar/hubs`, readable only by you.
  **Forget** removes it here; `usagestat hub remove` on the hub withdraws its access.

## What It Does

- Shows a compact panel usage meter with remaining/used modes.
- Supports GNOME panel placement: left, center, right, plus position index.
- Configurable normal, warning, danger, and neutral colors.
- Uses the installed `usagestat` CLI — provider support follows the backend plugin set.
- Toggle and reorder providers from preferences.
- Search the bundled provider/product icon library or use your own image for any provider or account.
- Keeps config private when saving.

Disabled providers are grouped by source: **Bundled** uses the installed CLI's
plugin catalog alongside the app's standard presets, **Third-party extensions**
contains additional providers, and **Custom** contains command-backed sources.
Enabling any source moves it into the same reorderable list; its origin does not
change how tracking works.

### Choose a provider icon

Open **Preferences → Providers**, expand a provider or one of its grouped
sources, and select **Appearance → Icon library → Choose…**. Search by provider or product
name, then select a mark. The picker shows the bundled version and mark count.
The AgenticDriver library works offline;
**Style override** controls its colour or monochrome variant.
Providers using the default automatically adopt matching icons added by later
library updates, including TypeSafe. Custom image and library selections remain
in effect until you clear them.

Use **Custom icon → Browse** to override the icon with a local SVG, PNG, JPEG
or WebP. Keep that file at its selected path. Clearing the image restores the
library choice; **Use default icon** clears both overrides. Missing or invalid
images fall back to the library/default icon. Each source has its own choice,
independent of its provider identity and usage settings.

Custom images appear in graphical panels, trays and popups. Text-only Waybar
and Polybar segments retain their text/glyph presentation; Polybar can use the
selected library mark through its bundled icon font.

## Development

The project includes the [TypeSafe skill and private API-key setup](docs/TYPESAFE.md)
for Jev work and TypeSafe usage diagnostics.

Run the credential-free baseline checks:

```bash
./tests/run.sh       # CLI, usage and config contract checks
./tests/package.sh   # Release archive and isolated install checks
./test-nested.sh     # Isolated GNOME UI checks, logs and screenshots
./dev-shell.sh --fixtures  # Interactive desktop with a fake backend
./tests/linux/run.sh       # Standalone Linux model and rendering checks
bash tests/linux/icon-picker.sh # Isolated icon picker checks and screenshots
./tests/linux/lab.sh plasma # Native desktop check after building the lab image
```

See [testing instructions](docs/TESTING.md), the
[Linux desktop lab](docs/LINUX.md#repeatable-desktop-checks-from-gnome), the
[current-version port baseline](docs/BASELINE.md), and the
[current roadmap](docs/ROADMAP.md).

Link the repo into the extensions directory for live reloading:

```bash
./dev-link.sh
```

Schema changes still need:

```bash
glib-compile-schemas schemas
```

For live development with your normal provider config, open a nested Shell:

```bash
./dev-shell.sh
```

Build the submission zip:

```bash
./build.sh
```

## Donate

If this extension is useful to you:

- [PayPal](https://paypal.me/hashimkarim)
- [GitHub Sponsors](https://github.com/sponsors/Hashim-K)
- [Ko-fi](https://ko-fi.com/hashimkarim)

## Acknowledgements

Inspired by and built on ideas from:

- [CodexBar](https://github.com/steipete/CodexBar) — macOS menu bar app for Codex usage
- [codexbar-gnome](https://github.com/InledGroup/codexbar-gnome) — GNOME port of CodexBar
- [Win-CodexBar](https://github.com/Finesssee/Win-CodexBar) — Windows port of CodexBar
- [openusage](https://github.com/robinebers/openusage) — usage tracking extension
- [crossusage](https://github.com/barramee27/crossusage) — cross-platform fork of openusage

## License

[MIT](LICENSE)

### Shared provider icons

Provider marks and their colour/product alternatives come from
[AgenticDriver provider-icons](https://github.com/agenticdriver/provider-icons).
`assets/provider-icons` is an immutable vendored dependency for GJS/offline
packaging, not a second editable catalogue. A daily workflow refreshes it from
the latest stable release, verifies SHA-256, rebuilds the Polybar font and tests
the result before committing to main. Release builds check freshness again.
See [icon updates](docs/PROVIDER_ICONS.md) for manual refreshes and reproducible
pins. Edit/add artwork in the library repository. Its source receipt and licence
notices ship alongside the SVGs. Dashboard URLs remain app-owned.
