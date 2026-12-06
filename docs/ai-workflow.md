<!-- sema:agent-entrypoint:start -->
# Practical Codex + Sema Workflow

This is the minimum workflow for Codex in a local workspace.

1. Read `SEMA_BOOT.md`.
2. Run `sema --version`. If the shell cannot find it, use `$HOME/.sema/bin/sema` on macOS/Linux. On Windows, PowerShell resolves `sema.ps1` from PATH and cmd.exe resolves `sema.cmd`; use `& "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$HOME\.sema\bin\sema-managed.ps1" --version` as the absolute fallback. Only then declare the CLI unavailable.
3. Run `sema sessao "<intenção>" --json`; then `sema resumo <contrato> --micro --drift none --json` only for the selected contract.
4. Run `sema docs-impacto --intencao "<change>" --arquivo <contract> --json` and retain mudancaId. After compaction, resume `sema sessao --mudanca-id <id> --json`: use recompiled `estadoAtual` and returned gates instead of old conclusions in the conversation summary. If the protocol is stale, synchronize it, reread SEMA_BOOT.md and resume the same id.
5. Read every required document returned by the command.
6. Consult command help or the relevant section of `docs/commands.md` when syntax, a gate or `--saida` is unclear.
7. If the right capability is unclear, run `sema descobrir recomendar --intencao "<goal>" --json`; do not auto-run ambiguous recommendations.
8. Use `exemplos/` and `docs/syntax.md` before creating or editing a contract.
9. Run `sema drift <contract> --cache fresh --pacote --json` and `sema impacto` before editing existing code.
10. For a new module, plan each task's `impl` and `vinculos` before code. Validate, scaffold with `sema compilar <contract> --alvo <default target>`, then implement those symbols and files. Pending references become verified only after fresh drift; a `SEMA-GOVERNED` header alone does not link a task. Test the application and run `sema verificar`.
11. Run `sema formatar` and `sema validar` after changing a `.sema` contract.
12. Run `sema finalizar-mudanca --mudanca-id <id> --doc-lida <doc> --json`, repeating --doc-lida for actual readings. The id preserves intention and files; declarations expire when hashes change. This checks documentation, not comprehension or behavior; validation, drift and tests remain separate.

Contract edit rule: `.sema` has its own size budget. Above 300 lines, plan a split by domain/capability; above 500, do not create or edit before splitting. Do not use parte_1/parte_2 and do not force a 1:1 contract-to-file relationship; several contracts can govern the same file through `vinculos`.

Closing rule: the `payload` of `sema drift --cache fresh --json` must return `sucesso:true`. If it reports `sucesso:false`, `vinculos_quebrados`, `rotas_divergentes`, or `impls_quebrados`, the task is still blocked. Passing unit tests or a cache hit do not replace fresh green drift. `vinculos_fora_do_escopo` is informational: the file exists in the workspace outside the configured `diretoriosCodigo`, and each entry carries a `diretorioSugerido` to add to `sema.config.json`; it does not block closure. In 3.0.0, `ok` describes the CLI result path and never replaces a command-specific domain verdict.

Historical migration rule: Historical migrations (including Prisma migrations/<timestamp>_<name>/migration.sql) retain their SQL bytes and contract links. Do not add headers, reformat SQL or remove a binding just to pass a gate. The path proves neither application nor checksum: check the project runbook and database migration history. Change behavior through a new migration and current schema/code bindings, preserving relevant historical references.

Focused drift rule: file and module scopes plan their physical file set before cataloging. They never fall back to a whole-project walk when no safe anchor exists. All indexers and semantic-budget checks reuse the same in-memory source read; a global walk is reserved for explicit `--escopo projeto`. Code discovery is deferred until that plan exists, homonymous candidates fail as ambiguous, and configured contract origins or code roots resolving outside the workspace are rejected before enumeration. `inspecionar`, `impacto`, and `renomear-semantico` preserve the same directed boundary. Missing unambiguous local dependencies make coverage partial and block success. In Python, an unresolved `name` from `from module import name` is not itself a missing file after `module` resolves: it may be an exported symbol, while a real child module is still included whenever its file exists.

Cache rule: a closure gate should use `sema drift <contrato> --escopo modulo --cache fresh --json`. `--cache none` executes the same analysis without persistent-cache I/O, while `--cache cache` may reuse only extraction data whose schema, workspace identity, Git HEAD, plan, configuration, contracts, member paths, and strong content digests all match. Cache objects are stored in the operating system's user-cache directory, never below the workspace. A hit is acceleration, not evidence: final links, diagnostics, score, and success are always recalculated. Corruption or an unavailable cache degrades to an in-memory calculation.

Query honesty rule: `resumo` and `inspecionar` default to `--drift none`. When analysis is skipped, score, confidence, implementation, routes, and other unobserved code claims inside the command payload must be `null` or explicitly marked not evaluated; zero is not a substitute for absent evidence.

UI rule: if the task involves an interface, minimum evidence includes desktop and mobile. On a narrow viewport such as 390px, `document.documentElement.scrollWidth <= document.documentElement.clientWidth` must pass; horizontal scroll blocks closure.

## Codex Context Capacity

All capacities use AGENTS.md -> SEMA_BOOT.md -> the contract returned by `sema sessao`.
The first session asks for the configured token window; declare `--janela-contexto <tokens> --salvar-perfil`.
Use `--orcamento-contexto` and `--reserva-saida` to allocate space. Counts use characters / 4, not the model tokenizer.
The CLI reads SEMA_INDEX.json internally. Do not load the full index, global pack, or unrelated modules.
An explicit `--arquivo` selects its contract and declared dependencies. Word matches are optional references.

## When to Generate Code

If the delivery includes code derived from a contract, run `sema compilar`.

```bash
sema compilar contratos/orders.sema --alvo javascript --saida ./generated/javascript
```

Replace `javascript` with `typescript`, `python`, `php`, `dart`, `lua`, `html`, `css`, `dotnet`, `cpp` or `rust` when appropriate.

## Fail Closed

- If the local CLI is unavailable, stop before editing governed code or contracts and ask for `@semacode/cli` installation.
- If the applicable contract or semantic link is missing, create or repair it before code.
- If validation or drift reports failure, broken links, divergent routes, or broken implementations, fix the evidence and run the gate again.
- A local timeout is not authorization to skip Sema; retry with a larger timeout or a narrower scope.
<!-- sema:agent-entrypoint:end -->
