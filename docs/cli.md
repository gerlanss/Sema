# Sema CLI

Sema is a local-first CLI distribution, proven with Claude, Codex, zCode (GLM) and Kimi. The public package reads the
workspace on the user's machine, validates `.sema` contracts, checks drift,
maps impact, and generates code without login, user authorization, license
activation, tokens, credits, billing services, a control panel, or external
service credentials.

Support: suporte@otimitare.com

## Install

```bash
npm install -g @semacode/cli
sema --version
sema skill status --json
```

The global install bundles the portable Sema skill and creates a launcher under
`~/.sema/bin` with absolute Node.js and CLI paths. If the npm shim is absent
from `PATH`, run `~/.sema/bin/sema` on macOS/Linux. On Windows, PowerShell
resolves `sema.ps1` from `PATH`, while `cmd.exe` resolves `sema.cmd`; invoke the
managed fallback through the absolute system executable:

```powershell
& "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$HOME\.sema\bin\sema-managed.ps1" --version
```

Use `sema skill sync --json` to repair an installation performed with lifecycle
scripts disabled.

For development inside this repository:

```bash
npm install
npm run build
node pacotes/cli/dist/bin.js --help
```

## Side-Effect-Free Help

`--help` and `-h` take precedence wherever they appear in argv, including after
an unknown command or option. The CLI exits with status `0` before command
runtime import, command dispatch, or handler resolution. Help does not inspect or mutate the workspace,
home, user cache, or plugin cache, start a subprocess, or make a network call.

`dist/bin.js` is the executable bootstrap and imports the operational runtime
only after these control paths finish. `dist/index.js` remains the package API
entrypoint and is not an executable alias.

```bash
sema iniciar --help
sema formatar --help
sema sync-codex --help
sema skill sync --help
sema unknown --option value --help
```

## Public JSON Output

`sema --version` (and its version aliases) prints one plain exact SemVer string.
It is intentionally not wrapped in JSON.

### Help and command control

Adding `--json` to help or a command-control failure emits exactly one JSON
document on stdout and keeps stderr empty:

```json
{
  "schemaVersion": "sema.cli.control/v1",
  "ok": true,
  "kind": "HELP",
  "code": "CLI_HELP",
  "message": "Sema CLI help",
  "exitCode": 0
}
```

The envelope contains exactly `schemaVersion`, `ok`, `kind`, `code`, `message`,
and `exitCode`. Supported control kinds are `HELP`, `UNKNOWN_COMMAND`,
`ARGUMENT_ERROR`, and `FATAL_ERROR`. Help uses exit code `0`; failures preserve
a non-zero process status equal to `exitCode`. Failure messages are public and
redacted: they do not include stacks, absolute paths, raw argv, or internal
causes.

Command-control failures are unknown top-level commands or subcommands, missing
or invalid required CLI arguments/options rejected before valid dispatch, and
uncaught runtime exceptions. An uncaught exception uses the redacted
`FATAL_ERROR` control envelope. `sema.cli.control/v1` is never nested inside a
command result.

### Valid command results

In 3.0.0, every syntactically valid command invoked with `--json` emits exactly
one `sema.cli.result/v1` document on stdout with empty stderr:

```json
{
  "schemaVersion": "sema.cli.result/v1",
  "ok": true,
  "kind": "SUCCESS",
  "command": "resumo",
  "code": "CLI_SUCCESS",
  "message": null,
  "exitCode": 0,
  "payload": {
    "comando": "resumo",
    "sucesso": true
  }
}
```

The result envelope contains exactly `schemaVersion`, `ok`, `kind`, `command`,
`code`, `message`, `exitCode`, and `payload`; extra or missing fields are
invalid, and `data` is not an alias for `payload`. `command` is the canonical
top-level command name. `payload` is always present and may be any JSON value,
including an object, array, scalar, or `null`.

- `SUCCESS` requires `ok: true`, `code: "CLI_SUCCESS"`, `message: null`, and
  `exitCode: 0`.
- `DOMAIN_ERROR` requires `ok: false`, `code: "CLI_DOMAIN_ERROR"`, a non-empty
  safe public `message`, and a positive `exitCode` equal to the process status.

The envelope describes the CLI result transport and classification. It does
not replace the command's domain model: consumers must unwrap `payload` and
evaluate fields such as `payload.sucesso`, `payload.aprovado`,
`payload.bloqueado`, or another command-specific verdict separately. A
syntactically valid operation that returns a structured domain failure uses
`DOMAIN_ERROR`; it does not fall back to `sema.cli.control/v1`.

### Stable drift fields and session context

From CLI 4.2.9, drift JSON with or without `--pacote` has identical `status` and
`counts` blocks inside `payload`. Read `payload.status.success`,
`payload.status.score`, and `payload.counts.validImplementations` in either form.
Compact output uses `payload.schema: "sema.ai.drift-pack/v1"`; full output uses
`payload.schema: "sema.drift/v1"` and preserves every legacy field, including
`sucesso`, `resumo_operacional`, `tasks` and implementation/link arrays.

```javascript
const response = JSON.parse(stdout);
if (response.command !== "drift" || !response.payload?.status || !response.payload?.counts) {
  throw new Error("Unexpected drift response; inspect the CLI version and payload schema.");
}
const { status, counts } = response.payload;
console.log(status.success, status.score, counts.validImplementations);
```

A `TypeError` while reading a property after `JSON.parse` succeeds is a schema
access error. Inspect the fields instead of treating the document as invalid JSON.
Keep stderr separate from JSON stdout and do not cut the response by line count.

Session context configuration is in `payload.perfil.janelaTokens`,
`payload.perfil.orcamentoTokens` and `payload.perfil.reservaSaidaTokens`.
`payload.orcamento` describes delivery estimates; it is not the saved profile.
`sem_correspondencia` means the supplied intention/file found no matching
contract; it does not mean documentation was finalized. Resume a known change
using `sessao --mudanca-id <id> --json`.

## Codex Setup

`AGENTS.md` is the official Sema entrypoint for Codex. Create or refresh it from
the local CLI:

```bash
sema sync-codex --json
```

Codex automatically loads `AGENTS.md` as repository guidance. Sema is an
independent product and is not affiliated with or endorsed by OpenAI.

## Agent enforcement

The global npm lifecycle prepares integrations for detected Codex, OpenCode,
DeepSeek Harness and Claude Code installations. Open a fresh agent session after installation. Review the hook in
Codex using Settings → Hooks or /hooks. Codex CLI 0.173.0 introduced blocking
when a supported hook itself fails to launch or run. The installer reports
configuration and trust status separately from verified enforcement.

Once the client loads the hook, enforcement applies automatically in each
workspace with a Sema configuration. The Guard selects build and test steps
for the bound technologies. Node uses the root package scripts, Rust runs
`cargo test`, and Python runs pytest. If a Node project has no test script,
the Guard can run literal `*.test.js`, `*.test.cjs` and `*.test.mjs` files linked
to the contract or selected with repeatable `--teste-node` flags at binding time.
Python projects with a root `tests`
directory and no pytest configuration use that directory by default.

A missing runner or failed step leaves the change pending. An operator can
configure a custom runner in the workspace root as a JSON array containing an
absolute executable and its arguments.

    sema guard agentes-on --teste <json-array-of-executable-and-arguments> --json
    sema docs-impacto --intencao <change> --arquivo <contract> --arquivo <target> --json
    sema finalizar-mudanca --mudanca-id <id> --doc-lida <read-document> --json
    sema guard vincular --sessao <id-reported-by-hook> --mudanca-id <id> --alvo <technology> --json
    sema guard fechar --sessao <id-reported-by-hook> --json

Repeat the file and reading arguments for each scoped target and required document.
Repeat `--alvo` for each selected technology, or use technologies declared in
`sema.config.json`. Binding runs validation, fresh drift, impact and scaffold
generation for the affected contracts and selected targets. The scaffold stays
under the managed state directory. Native edits have to match the bound files.
The finish gate verifies documentation, fresh drift and the applicable build
and tests. It reports each target as tested, failed, not run or missing a
runner. A missing test for an explicitly selected executable target keeps the
change pending. Successful evidence is tied to the current scoped files. The
shell hook accepts supported literal read and governance commands inside an active
workspace. After a `Stop` continuation in Codex, a still-pending change is
reported without starting another continuation in the same turn.

A Codex session based in a governed workspace can edit another governed
workspace using the same session ID and that destination's own bound change.
Set the shell tool's working directory to the destination's absolute path for
scoped Sema commands. Use a separate patch for each workspace. The Codex hook checks that
each edited workspace has current closure evidence before the session can stop.
Codex still applies its native permissions to the tool call.

For a blocked browser call, the Guard reports why, provides a workspace-relative
filename, and prints the approval command with the actual session and change IDs.

1. The agent prepares the UTF-8 JSON file in the workspace root, or hands the
   complete JSON to the operator if the agent cannot write it. Preserve the exact
   `code` and include `title` and `timeout_ms` only if supplied in the call. Do not
   put credentials in the file or commit it.
2. The operator reviews the URL, action and exact payload, then runs the displayed
   command from their own terminal in the workspace root. Chat approval alone
   does not issue an approval receipt.
3. On success the agent submits the exact same call once. The grant expires
   after 15 minutes, is single-use, and does not apply to a different payload.
   The literal CUA documentation query is available to a bound session.

    sema guard aprovar-navegador --sessao <id> --mudanca-id <change-id> --artefato-arquivo <call.json> --json

The operator approves each release phase independently. Bind the relative path
of `release.py`, its reviewed dependencies and the exact phase. The Guard pins
those inputs and the Python executable. An agent can execute only the phase
identified by the single-use grant. The `audit` result includes its filtered
package summary.

    sema guard aprovar-release --sessao <id> --mudanca-id <change-id> --fase audit --arquivo <release.py> --dependencia <reviewed-file> --json
    sema guard executar-release --sessao <id> --concessao <grant-id> --json

Repeat `--dependencia` for each reviewed dependency. Approve `verify` and
`publish` independently when required.

Claude Code uses `SessionStart`, `PreToolUse` and `Stop` in user settings.
The installer preserves existing settings and hooks. Open a new Claude Code
session to load the hooks.

OpenCode 1.14 uses the native tool hook for writes. Its chat termination has no
supported interception point. Harness uses its final ToolGuard for tool calls
and can request another agent step while closing. The Bionic installer status
reports the absence of a public hook for native vetoes. Protecting the same
files from tools outside these hooks requires a process or OS sandbox.

For a client confined to a read-only workspace, a separate writer process can
accept UTF-8 proposals on standard input with

    sema guard gravar --sessao bionic:<id> --arquivo <target> --sha256 <expected> --json

Bind that isolated session with the same scope and gates before calling the
writer. The expected hash is the SHA-256 of the bytes that the agent read.
Run the writer separately with exclusive access to the writable workspace.
The read-only client must have no writable alias to those files. The writer
has no network listener and leaves the client’s chat completion under its
native control. Run the finish gate separately on the written result.

## Required Local Flow

Codex and humans should use the same local sequence before changing governed
code, contracts, workflows, release scripts, or operational docs:

```bash
sema --version
sema sessao "describe the change" --json
sema resumo --drift none
sema docs-impacto --intencao "describe the change" --json
sema inspecionar contratos/example.sema --drift none --json
sema drift contratos/example.sema --escopo modulo --cache fresh --json
sema impacto contratos/example.sema --alvo sema.example.target --mudanca "describe the change" --json
```

Commands run directly against the local workspace. If `sema --version` fails,
try the managed absolute launcher before declaring the CLI unavailable. If both
fail, install or repair the npm package; there is no separate authorization
gate.

## Core Commands

- `sema sessao`: open a governed session; one envelope with workspace identity, artifact freshness, intent-specific blocking docs, gates, and next steps.
- `sema iniciar`: create a governed starting point.
- `sema validar`: validate `.sema` contracts.
- `sema inspecionar`: inspect the applicable contract surface; add `--drift cache|fresh` to request code evidence.
- `sema drift`: compare contracts and implementation with `--cache none|cache|fresh` (default `fresh`).
- `sema impacto`: map the blast radius of a planned change.
- `sema docs-impacto`: identify docs that must be read or updated.
- `sema finalizar-mudanca`: check reading declarations and hashes for the scope saved by `docs-impacto`; use `--mudanca-id`. Does not run or replace validation, drift or application tests.
- `sema compilar`: generate code from contracts.
- `sema testar`: generate, compile, and execute local contract tests, including `dotnet`, `cpp` and `rust`.
- `sema verificar`: run the final local verification bundle.
- `sema contexto-ia`: build local AI context from a contract.
- `sema sync-codex`: create or refresh the official `AGENTS.md` entrypoint.
- `sema skill status|sync`: inspect or repair the managed launcher and bundled
  global skill without touching plugin caches or workspace files.

`resumo` and `inspecionar` default to `--drift none`, so they do not fabricate
scores or implementation evidence. In this mode those fields inside `payload`
are `null` or explicitly not evaluated. `sema drift --cache none` still runs
the analysis but does not touch persistent cache. `cache` reuses only a validated extraction hit;
`fresh` ignores hits and republishes recalculated extraction data. Cache objects
live in the operating system's user-cache directory outside the workspace, and
the final links, diagnostics, score, and success decision are always recomputed.

Generation targets are `typescript`, `python`, `php`, `dart`, `lua`,
`javascript`, `html`, `css`, `dotnet`, `cpp` and `rust`. `cs` and `csharp`
select `dotnet`. `c++`, `cxx` and `cc` select `cpp`. `rs` selects `rust`.

Use `sema compilar contratos/app.sema --alvo rust --saida .tmp/app-rust`
to generate a Cargo crate. `sema testar` and `sema verificar` execute its
contract tests with local Cargo. Generated contracts can validate inputs and
outputs. Implement the remaining behavior in `src/implementacao.rs` and run `cargo test` in the crate you edited.

`sema iniciar --template rust-axum-api` sets Rust as the default target and
puts the runnable Axum crate in `exemplos/templates/rust-axum-api`. Run
`cargo test` or `cargo run` from that directory. The main project starts
with its own empty contract directory.

`sema importar rust` scans common function signatures and literal Axum routes,
including locally composed `nest` and `merge` routers. Drift checks Rust
implementation links and the HTTP method and path independently. Signature
equivalence, macro expansion, Cargo feature selection and dynamic router
construction still need checks with the Rust toolchain and application tests.
Native targets are opt-in in `sema.config.json.alvos` for project-wide
verification because they require local compiler toolchains.

## Public Boundary

Do not publish private or sensitive operational material in public Sema
artifacts.
