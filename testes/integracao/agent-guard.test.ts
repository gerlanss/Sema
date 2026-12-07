// SEMA-GOVERNED: sema.produto.governanca_ia.execucao
// Descrição: Prova as etapas de edição e fechamento com contratos e testes de aplicação reais.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { executarHookCodex } from "../../pacotes/cli/src/agentGuard/codex.js";
import { OpenCodeSema } from "../../pacotes/cli/src/agentGuard/opencode.js";
import { apply as aplicarHarness } from "../../pacotes/cli/src/agentGuard/harness.js";
import { avaliarEventoAgente } from "../../pacotes/cli/dist/agentGuard/runtime.js";

const cli = fileURLToPath(new URL("../../pacotes/cli/dist/bin.js", import.meta.url));
const contrato = "contratos/calculo.sema";
const alvo = "app.js";
const origem = "// SEMA-GOVERNED: laboratorio.calculo\n// Descrição: calcula o total do relatório.\n"
  + "function somar(valor) { return valor + 2; }\nmodule.exports = { somar };\n";
const orientacaoAgente = [
  "# Agent workflow",
  "Read the exact module contract before editing the calculation.",
  "Use the scoped guard to prepare the scaffold and validate impact.",
  "Run the application tests after changes and compare the expected total.",
  "If the reported total differs, revert the scoped edit and rerun the test.",
  "",
].join("\n");
const contratoCalculo = [
  "module laboratorio.calculo {",
  '  docs { resumo: "Calculates the report total maintained in the application." }',
  "  task somar {",
  "    input { valor: Inteiro required }",
  "    output { total: Inteiro }",
  "    guarantees { total existe }",
  "    impl { js: app.somar }",
  '    vinculos { arquivo: "app.js" simbolo: app.somar }',
  "  }",
  "}",
].join("\n");

test("native tool decisions require a scoped change, a real scaffold, and current closure evidence", async (t) => {
  const tmp = path.resolve(".tmp");
  await mkdir(tmp, { recursive: true });
  const base = await mkdtemp(path.join(tmp, "agent-gates-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const cwd = path.join(base, "governed");
  await mkdir(path.join(cwd, "contratos"), { recursive: true });
  await writeFile(path.join(cwd, "AGENTS.md"), orientacaoAgente);
  await writeFile(path.join(cwd, "README.md"), "# Local calculation\nThis workspace calculates the report total using the values provided in the source.\nRun the local calculation test when modifying the module and check its documented result.\nA failing application test prevents the current session from closing the change.\n");
  await writeFile(path.join(cwd, "sema.config.json"), JSON.stringify({
    origens: ["./contratos"], diretoriosCodigo: ["."], alvoPadrao: "javascript",
    alvos: ["javascript"], framework: "base", saida: "./.tmp/generated", modoEstrito: true,
  }));
  await writeFile(path.join(cwd, contrato), contratoCalculo);
  await writeFile(path.join(cwd, alvo), origem);
  await writeFile(path.join(cwd, "package.json"), JSON.stringify({ type: "commonjs" }));
  await writeFile(path.join(cwd, "calculo.test.js"), [
    "const { test } = require('node:test');",
    "const assert = require('node:assert/strict');",
    "const { somar } = require('./app.js');",
    "test('real report calculation', () => assert.equal(somar(3), 5));",
  ].join("\n"));

  function sema(...args: string[]) {
    const result = spawnSync(process.execPath, [cli, ...args, "--json"], {
      cwd, encoding: "utf8", windowsHide: true, timeout: 45_000,
    });
    assert.ok(result.stdout, result.stderr || result.error?.message);
    return JSON.parse(result.stdout);
  }
  function aprovado(...args: string[]) {
    const r = sema(...args);
    assert.equal(r.ok, true, JSON.stringify(r.payload));
    return r.payload;
  }

  const aplicarPatch = () => executarHookCodex({
    hook_event_name: "PreToolUse", cwd, session_id: "proof",
    tool_name: "apply_patch", tool_input: { command: "*** Begin Patch\n*** Update File: app.js\n@@\n+// proof\n*** End Patch" },
  });
  const stop = () => executarHookCodex({ hook_event_name: "Stop", cwd, session_id: "proof" });
  const negar = async () => assert.match(JSON.stringify(await aplicarPatch()), /"permissionDecision":"deny"/u);
  await negar();
  const inicio = await avaliarEventoAgente({ cliente: "opencode", cwd, sessao: "proof", fase: "inicio" });
  assert.equal(inicio.ativo, true);
  assert.match(inicio.motivo, /agentes-on/u);
  const shell = (comando: string) => avaliarEventoAgente({
    cliente: "opencode", cwd, sessao: "proof", fase: "shell", comando,
  });
  assert.equal((await shell("sema --version")).permitido, true);
  assert.equal((await shell("sema sync-codex --json")).permitido, true);
  assert.equal((await shell("sema descobrir recomendar --intencao 'validar contrato' --json")).permitido, true);
  assert.equal((await shell("sema diagnosticos contratos/calculo.sema --json")).permitido, true);
  assert.equal((await shell("sema doctor")).permitido, true);
  assert.equal((await shell("sema verificar --help --json")).permitido, true);
  const shellGenerico = await shell("node calculo.test.js");
  assert.equal(shellGenerico.permitido, false);
  assert.match(shellGenerico.motivo, /Próximo passo:.*ferramenta nativa/u);
  const harnessShell = (comando: string) => avaliarEventoAgente({
    cliente: "harness", cwd, sessao: "proof", fase: "shell", comando,
  });
  const intencao = 'sessao "Mini-SaaS de reservas de barbearia em Rust (Axum + SQLite)" --janela-contexto 64000 --json';
  const wrapper = await harnessShell('& "$env:SystemRoot/PowerShell.exe" -File "$HOME/.sema/bin/sema-managed.ps1" ' + intencao);
  assert.equal(wrapper.permitido, false);
  assert.match(wrapper.motivo, /Próximo passo:.*sema sessao/u);
  assert.match(wrapper.motivo, /PATH do cliente/u);
  assert.doesNotMatch(wrapper.motivo, /Mini-SaaS|ExecutionPolicy/u);
  assert.equal((await harnessShell("sema " + intencao)).permitido, true);
  assert.equal((await harnessShell("sema " + intencao + "; pwd")).permitido, false);
  type ContextoHarness = Parameters<typeof aplicarHarness>[0];
  type RespostaHarness = { kind: "allow" | "ask" | "cancel" } | { kind: "deny"; reason: string };
  type HookHarness = (exec: { name: string; arguments: unknown; signal: AbortSignal;
    agent?: { session: { header: { id: string } }; steer: () => unknown } },
  next: () => Promise<RespostaHarness>) => Promise<RespostaHarness>;
  const hooksHarness = new Map<string, HookHarness>();
  const contextoHarness = {
    tools: { guard: () => () => {} },
    workingDirectory: { ensure: async () => cwd },
    logger: { warn: () => {} },
    on: (nome: string, callback: HookHarness) => { hooksHarness.set(nome, callback); },
  } as ContextoHarness;
  aplicarHarness(contextoHarness);
  const pre = hooksHarness.get("tools/pre-execute");
  assert.ok(pre);
  const sessaoHarness = { session: { header: { id: "proof" } }, steer: () => {} };
  const chamada = {
    name: "pwsh", agent: sessaoHarness, signal: new AbortController().signal,
  };
  for (const entrada of [
    { name: "pwsh", arguments: { command: "cargo --version" } },
    { name: "pwsh", arguments: { command: "cargo --version; rustc --version" } },
    { name: "tools_search", arguments: { query: "tools_call terminal shell" } },
  ]) {
    const negada = await pre({ ...chamada, ...entrada }, async () => {
      throw new Error("Denied tools must not reach the runner.");
    });
    assert.equal(negada.kind, "deny");
    if (negada.kind !== "deny") throw new Error("Expected a native Harness denial.");
    assert.match(negada.reason, /ainda não tem mudança vinculada/u);
    assert.match(negada.reason, /sema sessao/u);
    assert.match(negada.reason, /pare e peça autorização.*Não repita/u);
    assert.doesNotMatch(negada.reason, /guard fechar/u);
  }
  const negarWrapper = await pre({
    ...chamada,
    arguments: { command: '& "$env:SystemRoot/PowerShell.exe" -File "$HOME/.sema/bin/sema-managed.ps1" ' + intencao },
  }, async () => { throw new Error("The blocked PowerShell operation must not reach the runner."); });
  assert.equal(negarWrapper.kind, "deny");
  if (negarWrapper.kind !== "deny") throw new Error("Expected Harness to return a tool denial.");
  assert.match(negarWrapper.reason, /Próximo passo:.*sema sessao/u);
  const aceitarDireto = await pre({
    ...chamada, arguments: { command: "sema " + intencao },
  }, async () => ({ kind: "allow" }));
  assert.equal(aceitarDireto.kind, "allow");
  const hooksCarregados = await OpenCodeSema({ directory: cwd });
  await assert.rejects(() => hooksCarregados["tool.execute.before"](
    { tool: "edit", sessionID: "proof" }, { args: { filePath: alvo } },
  ), /vincule a mudança/u);
  assert.equal(await readFile(path.join(cwd, alvo), "utf8"), origem);
  assert.equal((await avaliarEventoAgente({
    fase: "editar", cliente: "opencode", cwd: base, sessao: "other", arquivos: [path.join(cwd, alvo)],
  })).permitido, false);

  const leitura = aprovado("docs-impacto", "--intencao", "Update report calculation", "--arquivo", contrato, "--arquivo", alvo);
  const sessao = "codex:proof";
  assert.equal(sema("guard", "vincular", "--sessao", sessao, "--mudanca-id", leitura.mudancaId).ok, false);
  aprovado(...leitura.proximasChamadas.finalizar.slice(0, -1));
  const preparado = aprovado("guard", "vincular", "--sessao", sessao, "--mudanca-id", leitura.mudancaId);
  assert.ok((await readdir(path.join(cwd, preparado.scaffold))).length > 0);
  for (const fase of ["shell", "desconhecido"] as const) {
    const negada = await avaliarEventoAgente({ cliente: "codex", cwd, sessao: "proof", fase,
      comando: "cargo test", launcherSema: { executavelNode: process.execPath, shell: "pwsh" } });
    assert.equal(negada.permitido, false);
    assert.match(negada.motivo, /sema guard fechar --sessao codex:proof --json/u);
    assert.match(negada.motivo, /bin\.js' guard fechar --sessao codex:proof --json/u);
    assert.doesNotMatch(negada.motivo, /ainda não tem mudança vinculada/u);
  }
  const multiplos = aprovado("guard", "vincular", "--sessao", "codex:multiplos",
    "--mudanca-id", leitura.mudancaId, "--alvo", "js", "--alvo", "python");
  assert.deepEqual(multiplos.alvos, ["javascript", "python"]);
  assert.deepEqual(multiplos.compilacoes.map(({ alvo }: { alvo: string }) => alvo), multiplos.alvos);
  for (const { saida } of multiplos.compilacoes) {
    assert.ok((await readdir(path.join(cwd, saida))).length > 0);
  }
  assert.deepEqual(await aplicarPatch(), {});
  const semRunner = sema("guard", "fechar", "--sessao", sessao);
  assert.equal(semRunner.ok, false);
  assert.match(JSON.stringify(semRunner), /agentes-on/u);
  assert.match(JSON.stringify(await stop()), /agentes-on/u);
  aprovado("guard", "agentes-on", "--teste", JSON.stringify([process.execPath, "--test", "calculo.test.js"]));
  const hooksOpenCode = await OpenCodeSema({ directory: cwd });
  await assert.rejects(() => hooksOpenCode["tool.execute.before"](
    { tool: "edit", sessionID: "proof" }, { args: { filePath: alvo } },
  ));
  await writeFile(path.join(cwd, alvo), origem.replace("+ 2", "+ 3"));
  assert.match(JSON.stringify(await stop()), /"decision":"block"/u);
  assert.equal(sema("guard", "fechar", "--sessao", sessao).ok, false);
  await writeFile(path.join(cwd, alvo), origem + "// verified mutation\n");
  aprovado("guard", "fechar", "--sessao", sessao);
  assert.deepEqual(await stop(), {});
  await writeFile(path.join(cwd, alvo), origem + "// requires new evidence\n");
  assert.match(JSON.stringify(await stop()), /"decision":"block"/u);
  const antesBroker = await readFile(path.join(cwd, alvo));
  const sessaoBroker = "bionic:proof";
  const shaAtual = createHash("sha256").update(antesBroker).digest("hex");
  const proposta = origem + "// approved writer proposal\n";
  const broker = (sha: string) => spawnSync(process.execPath, [cli, "guard", "gravar",
    "--sessao", sessaoBroker, "--arquivo", alvo, "--sha256", sha, "--json"],
  { cwd, input: Buffer.from(proposta), encoding: "utf8", windowsHide: true, timeout: 45_000 });
  assert.equal(broker(shaAtual).status, 1);
  assert.deepEqual(await readFile(path.join(cwd, alvo)), antesBroker);
  aprovado("guard", "vincular", "--sessao", sessaoBroker, "--mudanca-id", leitura.mudancaId);
  assert.equal(broker("0".repeat(64)).status, 1);
  assert.deepEqual(await readFile(path.join(cwd, alvo)), antesBroker);
  const gravacao = broker(shaAtual);
  assert.equal(gravacao.status, 0, gravacao.stdout);
  assert.equal(JSON.parse(gravacao.stdout).payload.gravou, true);
  assert.equal(await readFile(path.join(cwd, alvo), "utf8"), proposta);
  aprovado("guard", "fechar", "--sessao", sessaoBroker);

  const politica = path.join(cwd, ".sema/agentes.json");
  const anterior = JSON.parse(await readFile(politica, "utf8"));
  await writeFile(politica, JSON.stringify({ ...anterior, ativo: false }));
  assert.equal((await shell("node calculo.test.js")).permitido, false);
  assert.match(JSON.stringify(await stop()), /agentes-on/u);
  const nested = path.join(cwd, "nested");
  await mkdir(nested);
  await writeFile(path.join(nested, "sema.config.json"), "{}");
  const reinicio = await avaliarEventoAgente({ cliente: "opencode", cwd: nested, sessao: "nested", fase: "inicio" });
  assert.equal(reinicio.ativo, true);
  assert.equal(reinicio.permitido, true, reinicio.motivo);
  assert.match(reinicio.motivo, /Declare a tecnologia com --alvo/u);
  assert.doesNotMatch(reinicio.motivo, /agentes-on/u);
});

test("Harness and OpenCode run the installed Sema launcher with no sema on PATH", async (t) => {
  const base = await mkdtemp(path.join(process.cwd(), "sema-launcher-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const binVazio = path.join(base, "path-vazio");
  await mkdir(binVazio);
  await mkdir(path.join(base, "contratos"));
  await writeFile(path.join(base, "sema.config.json"), JSON.stringify({
    origens: ["./contratos"], diretoriosCodigo: ["."], alvoPadrao: "javascript",
  }));
  await writeFile(path.join(base, contrato), contratoCalculo);
  await writeFile(path.join(base, alvo), origem);
  const sync = spawnSync(process.execPath, [cli, "sync-codex", "--json"], { cwd: base, encoding: "utf8", timeout: 30_000 });
  assert.equal(sync.status, 0, sync.stdout || sync.stderr);
  const { apply } = await import("../../pacotes/cli/dist/agentGuard/harness.js");
  const { OpenCodeSema: openCodeDist } = await import("../../pacotes/cli/dist/agentGuard/opencode.js");
  type Ctx = Parameters<typeof apply>[0];
  let verificar: Parameters<Ctx["tools"]["guard"]>[0] | undefined;
  type Resposta = { kind: "allow" | "ask" | "cancel" } | { kind: "deny"; reason: string };
  type Execucao = Parameters<Parameters<Ctx["tools"]["guard"]>[0]>[0];
  type PreExecucao = (exec: Execucao, next: () => Promise<Resposta>) => Promise<Resposta>;
  let executar: PreExecucao | undefined;
  apply({
    tools: { guard: (hook) => { verificar = hook; return () => {}; } },
    workingDirectory: { ensure: async () => base },
    logger: { warn: () => {} },
    on: ((evento: string, listener: typeof executar) => {
      if (evento === "tools/pre-execute") executar = listener;
    }) as Ctx["on"],
  }, { executavelNode: process.execPath });
  assert.ok(executar && verificar);
  const signal = new AbortController().signal;
  const agent = { session: { header: { id: "launcher" } }, steer: () => {} };
  const call = (name: "bash" | "pwsh", command: string) => ({
    name, arguments: { command, workdir: base }, signal, agent,
  });
  const windows = process.platform === "win32";
  const shell = windows ? "pwsh" : "bash";
  const absShell = windows ? path.join(process.env.SystemRoot || "C:/Windows",
    "System32", "WindowsPowerShell", "v1.0", "powershell.exe") : "/bin/bash";
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== "path"));
  env.PATH = binVazio;
  const run = (command: string) => spawnSync(absShell, windows
    ? ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command] : ["--noprofile", "--norc", "-c", command],
    { cwd: base, env, encoding: "utf8", timeout: 15_000, windowsHide: true });
  assert.notEqual(run("sema --version").status, 0);
  assert.match(run("sema --version").stderr, /sema/iu);

  const wrapper = '& "$env:SystemRoot/PowerShell.exe" -File "$HOME/.sema/bin/sema-managed.ps1" sessao "teste" --json';
  const negar = await executar(call(shell, wrapper), async () => { assert.fail("wrapper alternativo chegou ao shell"); });
  assert.equal(negar.kind, "deny");
  if (negar.kind !== "deny") assert.fail("wrapper inválido aceito");
  const cliSub = ' sessao "descreva a tarefa" --json';
  const apos = "ou outra operação: ";
  assert.ok(negar.reason.includes(apos), negar.reason);
  const prefixo = negar.reason.split(apos)[1]!.split(cliSub)[0]!;
  assert.ok(prefixo.includes("bin.js"), negar.reason);
  const sessaoArgs = ' sessao "Mini-SaaS de reservas em Rust" --janela-contexto 65000 --json';
  const exata = call(shell, prefixo + sessaoArgs);
  assert.equal((await executar(exata, async () => {
    assert.equal(verificar!(exata), undefined);
    const resultado = run(exata.arguments.command);
    assert.equal(resultado.status, 0, resultado.stderr);
    const json = JSON.parse(resultado.stdout);
    assert.equal(json.schemaVersion, "sema.cli.result/v1");
    assert.equal(json.command, "sessao");
    assert.equal(json.payload.execucaoAutorizada, false);
    return { kind: "allow" };
  })).kind, "allow");
  for (const cmd of [
    prefixo + " --version; pwd",
    prefixo + " guard fechar --sessao harness:outra --json",
    prefixo + " --version extra",
    prefixo.replace("bin.js", "outra.js") + " --version",
  ]) assert.equal((await executar(call(shell, cmd), async () => assert.fail(cmd))).kind, "deny");

  // Exercise the real subprocess path used when OpenCode hosts plugins in Bun.
  const open = await openCodeDist({ directory: base }, { executavelNode: process.execPath });
  const event = { tool: "bash", sessionID: "launcher" };
  const openCall = (command: string) => open["tool.execute.before"](event, { args: { command, workdir: base } });
  await assert.rejects(openCall(wrapper), /launcher oficial deste adaptador/u);
  await openCall(prefixo + sessaoArgs);
  const opc = run(prefixo + sessaoArgs);
  assert.equal(opc.status, 0, opc.stderr);
  assert.equal(JSON.parse(opc.stdout).command, "sessao");
  await assert.rejects(openCall(prefixo + " --version && pwd"), /bloqueou shell genérico/u);
  await assert.rejects(openCall(prefixo.replace("bin.js", "outra.js") + " --version"), /bloqueou shell genérico/u);
  if (windows) {
    await t.test("OpenCode runs the Windows Git Bash launcher with no sema on PATH", async (t) => {
      const candidatos = [
        process.env.OPENCODE_GIT_BASH_PATH,
        ...[process.env.ProgramFiles, process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Programs")]
          .filter((dir): dir is string => Boolean(dir)).map((dir) => path.join(dir, "Git", "bin", "bash.exe")),
      ];
      const gitBash = candidatos.find((argv): argv is string => Boolean(argv && path.isAbsolute(argv) && existsSync(argv)));
      if (!gitBash) return t.skip("Git Bash indisponível");
      const negarOpen = await openCall(wrapper).then(() => assert.fail("wrapper alternativo aceito"),
        (erro: Error) => erro.message);
      assert.ok(negarOpen.includes(" | Bash: "), negarOpen);
      const prefixoBash = negarOpen.split(" | Bash: ")[1]!.split(cliSub)[0]!;
      assert.ok(!prefixoBash.includes("\\"), negarOpen);
      const comandoBash = prefixoBash + sessaoArgs;
      await openCall(comandoBash);
      const resultadoBash = spawnSync(gitBash, ["--noprofile", "--norc", "-c", comandoBash], {
        cwd: base, env, encoding: "utf8", timeout: 15_000, windowsHide: true,
      });
      assert.equal(resultadoBash.status, 0, resultadoBash.stderr);
      assert.equal(JSON.parse(resultadoBash.stdout).command, "sessao");
    });
  }
});

test("Codex admits edits and requires closure in the destination workspace", async (t) => {
  const tmp = path.resolve(".tmp");
  await mkdir(tmp, { recursive: true });
  const base = await mkdtemp(path.join(tmp, "agent-workspaces-"));
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 5 }));
  const cwd = path.join(base, "chat");
  const destino = path.join(base, "destino");
  for (const workspace of [cwd, destino]) {
    await mkdir(path.join(workspace, "contratos"), { recursive: true });
    await writeFile(path.join(workspace, "AGENTS.md"), orientacaoAgente);
    await writeFile(path.join(workspace, "sema.config.json"), JSON.stringify({
      origens: ["./contratos"], diretoriosCodigo: ["."], alvos: ["javascript"], framework: "base",
      saida: "./.tmp/generated", modoEstrito: true,
    }));
    await writeFile(path.join(workspace, contrato), contratoCalculo);
    await writeFile(path.join(workspace, alvo), origem);
    await writeFile(path.join(workspace, "package.json"), JSON.stringify({ type: "commonjs" }));
  }

  const teste = "calculo.test.cjs";
  await writeFile(path.join(destino, teste), [
    "const { test } = require('node:test');",
    "const assert = require('node:assert/strict');",
    "const { somar } = require('./app.js');",
    "test('cálculo no destino', () => assert.equal(somar(3), 5));",
  ].join("\n"));

  const sessao = "codex:cross-root";
  function sema(workspace: string, ...args: string[]) {
    const result = spawnSync(process.execPath, [cli, ...args, "--json"], {
      cwd: workspace, encoding: "utf8", windowsHide: true, timeout: 45_000,
    });
    assert.ok(result.stdout, result.stderr || result.error?.message);
    return JSON.parse(result.stdout);
  }
  function vincular(workspace: string, intencao: string, ...opcoes: string[]) {
    const preparo = sema(workspace, "docs-impacto", "--intencao", intencao, "--arquivo", contrato, "--arquivo", alvo);
    assert.equal(preparo.ok, true, JSON.stringify(preparo.payload));
    const leitura = sema(workspace, ...preparo.payload.proximasChamadas.finalizar.slice(0, -1));
    assert.equal(leitura.ok, true, JSON.stringify(leitura.payload));
    const vinculo = sema(workspace, "guard", "vincular", "--sessao", sessao,
      "--mudanca-id", preparo.payload.mudancaId, "--alvo", "javascript", ...opcoes);
    assert.equal(vinculo.ok, true, JSON.stringify(vinculo.payload));
    return vinculo.payload;
  }

  const hookExe = fileURLToPath(new URL("../../pacotes/cli/dist/agentGuard/codex.js", import.meta.url));
  function hook(evento: "PreToolUse" | "Stop", dados = {}) {
    const result = spawnSync(process.execPath, [hookExe, evento], {
      cwd, input: JSON.stringify({ hook_event_name: evento, cwd, session_id: "cross-root", ...dados }),
      encoding: "utf8", windowsHide: true, timeout: 45_000,
    });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    return JSON.parse(result.stdout);
  }
  const arquivoDestino = path.join(destino, alvo);
  const patch = (...arquivos: string[]) => hook("PreToolUse", {
    tool_name: "apply_patch",
    tool_input: { command: [
      "*** Begin Patch",
      ...arquivos.flatMap((arquivo) => ["*** Update File: " + arquivo, "@@", "+// alteração conferida"]),
      "*** End Patch",
    ].join("\n") },
  });
  const shell = (command: string) => hook("PreToolUse", {
    tool_name: "exec_command", tool_input: { command, workdir: destino },
  });
  const fechar = () => sema(destino, "guard", "fechar", "--sessao", sessao);

  vincular(cwd, "Update the report in the chat workspace");
  assert.match(JSON.stringify(patch(arquivoDestino)), /vincule a mudança/u);
  assert.equal(await readFile(arquivoDestino, "utf8"), origem);
  assert.deepEqual(hook("Stop"), {});

  const preparo = vincular(destino, "Update the report in the destination workspace", "--teste-node", teste);
  assert.deepEqual(preparo.alvos, ["javascript"]);
  assert.ok((await readdir(path.join(destino, preparo.scaffold))).length > 0);
  await assert.rejects(() => readFile(path.join(destino, ".sema/agentes.json")), { code: "ENOENT" });

  assert.match(JSON.stringify(patch(arquivoDestino, alvo)), /uma chamada por workspace/u);
  assert.deepEqual(hook("Stop"), {});
  assert.match(JSON.stringify(shell("node --test")), /"permissionDecision":"deny"/u);
  const comandoFechar = "sema guard fechar --sessao " + sessao + " --json";
  assert.match(JSON.stringify(hook("PreToolUse", {
    tool_name: "exec_command", tool_input: { command: comandoFechar, workdir: path.relative(cwd, destino) },
  })), /"permissionDecision":"deny"/u);
  assert.match(JSON.stringify(patch("../destino/pasta/../app.js")), /"permissionDecision":"deny"/u);
  assert.deepEqual(shell(comandoFechar), {});
  assert.deepEqual(patch(path.relative(cwd, arquivoDestino)), {});

  await writeFile(arquivoDestino, origem.replace("+ 2", "+ 3"));
  const pendente = hook("Stop");
  assert.equal(pendente.decision, "block");
  assert.match(pendente.reason, /destino.*sema guard fechar/u);
  const falhou = fechar();
  assert.equal(falhou.ok, false);
  assert.deepEqual(falhou.payload.cobertura, [{ alvo: "javascript", estado: "falhou", comandos: ["node --test"] }]);
  assert.equal(hook("Stop").decision, "block");

  assert.deepEqual(patch(arquivoDestino), {});
  await writeFile(arquivoDestino, origem + "// alteração conferida\n");
  const fechado = fechar();
  assert.equal(fechado.ok, true, JSON.stringify(fechado.payload));
  assert.deepEqual(fechado.payload.cobertura, [{ alvo: "javascript", estado: "testado", comandos: ["node --test"] }]);
  assert.deepEqual(hook("Stop"), {});
  assert.equal(await readFile(path.join(cwd, alvo), "utf8"), origem);

  await writeFile(arquivoDestino, origem + "// evidência venceu\n");
  assert.equal(hook("Stop").decision, "block");
});

for (const tecnologia of ["rust", "python"] as const) {
  test("the " + tecnologia + " runner closes a change without registration and reports test failures", async (t) => {
    const comando = tecnologia === "rust" ? "cargo" : "pytest";
    const disponibilidade = spawnSync(comando, ["--version"], { windowsHide: true, timeout: 5_000 });
    if (disponibilidade.status !== 0) {
      t.skip(comando + " indisponível");
      return;
    }

    const tmp = path.resolve(".tmp");
    await mkdir(tmp, { recursive: true });
    const cwd = await mkdtemp(path.join(tmp, "agent-auto-"));
    t.after(() => rm(cwd, { recursive: true, force: true, maxRetries: 5 }));
    await mkdir(path.join(cwd, "contratos"));
    await writeFile(path.join(cwd, "AGENTS.md"), orientacaoAgente);
    await writeFile(path.join(cwd, "README.md"), "# Reports\nThe calculation returns a report value used by the test suite.\nRun the tests to verify the application before closing a change.\n");
    await writeFile(path.join(cwd, "sema.config.json"), JSON.stringify({ origens: ["contratos"], diretoriosCodigo: ["."], framework: "base" }));
    await writeFile(path.join(cwd, contrato), contratoCalculo);
    await writeFile(path.join(cwd, alvo), origem);
    const teste = "it_reports_the_right_total";
    const caminhoTeste = tecnologia === "rust" ? "src/lib.rs" : "tests/test_guard.py";
    const programa = (total: number) => tecnologia === "rust"
      ? "#[test]\nfn " + teste + "() { assert_eq!(" + total + ", 5); }\n"
      : "from modelo_relatorio import ESPERADO\n\ndef test_" + teste + "():\n    assert " + total + " == ESPERADO\n";
    if (tecnologia === "rust") {
      await mkdir(path.join(cwd, "src"));
      await writeFile(path.join(cwd, "Cargo.toml"), '[package]\nname = "sema-guard-test"\nversion = "0.1.0"\nedition = "2021"\n');
    }
    if (tecnologia === "python") {
      await mkdir(path.join(cwd, "tests"));
      await mkdir(path.join(cwd, "work", "backup"), { recursive: true });
      await writeFile(path.join(cwd, "modelo_relatorio.py"), "ESPERADO = 5\n");
      await writeFile(path.join(cwd, "work", "backup", "test_arquivado.py"), "raise RuntimeError('teste arquivado')\n");
    }
    await writeFile(path.join(cwd, caminhoTeste), programa(4));

    function chamar(...args: string[]) {
      const r = spawnSync(process.execPath, [cli, ...args, "--json"], {
        cwd, encoding: "utf8", windowsHide: true, timeout: 150_000,
      });
      assert.ifError(r.error);
      return JSON.parse(r.stdout);
    }
    const cliente = tecnologia === "rust" ? "harness" : "codex";
    const sessao = cliente + ":automatico";
    const inicio = await avaliarEventoAgente({ cliente, cwd, sessao: "automatico", fase: "inicio" });
    assert.equal(inicio.ativo, true);
    assert.equal(inicio.permitido, true, inicio.motivo);
    assert.match(inicio.motivo, /Declare a tecnologia com --alvo/u);
    assert.doesNotMatch(inicio.motivo, /agentes-on/u);
    const docs = chamar("docs-impacto", "--intencao", "Verify the application report", "--arquivo", contrato, "--arquivo", alvo);
    assert.equal(docs.ok, true, JSON.stringify(docs.payload));
    const documentacao = chamar(...docs.payload.proximasChamadas.finalizar.slice(0, -1));
    assert.equal(documentacao.ok, true, JSON.stringify(documentacao.payload));
    const vincular = ["guard", "vincular", "--sessao", sessao, "--mudanca-id", docs.payload.mudancaId];
    const semAlvo = chamar(...vincular);
    assert.equal(semAlvo.ok, false, JSON.stringify(semAlvo.payload));
    assert.match(semAlvo.payload.mensagem, /Declare a tecnologia/u);
    const bloqueada = await avaliarEventoAgente({ cliente, cwd, sessao: "automatico", fase: "editar", arquivos: [alvo] });
    assert.equal(bloqueada.permitido, false, bloqueada.motivo);
    const preparado = chamar(...vincular, "--alvo=" + tecnologia);
    assert.equal(preparado.ok, true, JSON.stringify(preparado.payload));
    assert.deepEqual(preparado.payload.alvos, [tecnologia]);
    assert.ok((await readdir(path.join(cwd, preparado.payload.compilacoes[0].saida))).length > 0);
    await assert.rejects(readFile(path.join(cwd, ".sema/agentes.json")), { code: "ENOENT" });

    const editar = await avaliarEventoAgente({ cliente, cwd, sessao: "automatico", fase: "editar", arquivos: [alvo] });
    assert.equal(editar.permitido, true, editar.motivo);
    await writeFile(path.join(cwd, alvo), origem + "// test the updated report\n");
    const parar = () => avaliarEventoAgente({ cliente, cwd, sessao: "automatico", fase: "finalizar" });
    const fechar = () => chamar("guard", "fechar", "--sessao", sessao);
    if (tecnologia === "python") {
      await writeFile(path.join(cwd, caminhoTeste), "import sema_fixture_missing_module\n");
      const coleta = fechar();
      assert.equal(coleta.ok, false);
      assert.match(coleta.payload.mensagem, /ModuleNotFoundError:.*sema_fixture_missing_module/u);
      await writeFile(path.join(cwd, caminhoTeste), programa(4));
    }
    const falha = cliente === "harness" ? (await parar()).motivo : fechar().payload.mensagem;
    assert.match(falha, /Mudança pendente/u);
    assert.match(falha, new RegExp(teste, "u"));
    assert.ok(falha.includes("sema guard fechar --sessao " + sessao + " --json"));
    const registro = path.join(cwd, ".sema/agentes", createHash("sha256").update(sessao).digest("hex") + ".json");
    assert.equal(JSON.parse(await readFile(registro, "utf8")).fechamento, undefined);

    await writeFile(path.join(cwd, caminhoTeste), programa(5));
    if (cliente === "harness") {
      const fechado = await parar();
      assert.equal(fechado.permitido, true, fechado.motivo);
    } else {
      const fechado = fechar();
      assert.equal(fechado.ok, true, JSON.stringify(fechado.payload));
      assert.match(fechado.payload.testes[0], /^(?:python|py) -m pytest tests$/u);
    }
    assert.match(JSON.parse(await readFile(registro, "utf8")).fechamento, /^[a-f0-9]{64}$/u);
  });
}

test("OpenCode admits scoped tools and Guard runs the Node build and test without registration", async (t) => {
  const npm = spawnSync("npm", ["--version"], { shell: process.platform === "win32", windowsHide: true, timeout: 5_000 });
  if (npm.status !== 0) {
    t.skip("npm indisponível");
    return;
  }

  const tmp = path.resolve(".tmp");
  await mkdir(tmp, { recursive: true });
  const cwd = await mkdtemp(path.join(tmp, "agent-node-"));
  t.after(() => rm(cwd, { recursive: true, force: true, maxRetries: 5 }));
  await mkdir(path.join(cwd, "contratos"));
  await writeFile(path.join(cwd, "AGENTS.md"), orientacaoAgente);
  await writeFile(path.join(cwd, "README.md"), "# Reports\nThe calculation returns a report value used by the test suite.\nRun the tests to verify the application before closing a change.\n");
  await writeFile(path.join(cwd, "sema.config.json"), JSON.stringify({
    origens: ["contratos"], diretoriosCodigo: ["."], alvos: ["javascript", "python"], framework: "base",
  }));
  await writeFile(path.join(cwd, contrato), contratoCalculo);
  await writeFile(path.join(cwd, alvo), origem);
  const manifesto = path.join(cwd, "package.json");
  const pacote = { type: "commonjs", scripts: { build: "node build.cjs", test: "node --test report.test.cjs" } };
  await writeFile(manifesto, JSON.stringify(pacote));
  const build = path.join(cwd, "build.cjs");
  await writeFile(build, "console.error('app.js(1,1): error TS1000: broken report build'); process.exitCode = 1;");
  await writeFile(path.join(cwd, "report.test.cjs"), [
    "const assert = require('node:assert/strict');",
    "const fs = require('node:fs');",
    "const { test } = require('node:test');",
    "test('build precedes the report test', () => {",
    "  assert.equal(fs.readFileSync('build-ok', 'utf8'), 'ok');",
    "  fs.writeFileSync('test-ran', 'ok');",
    "});",
  ].join("\n"));

  function chamar(...args: string[]) {
    const r = spawnSync(process.execPath, [cli, ...args, "--json"], {
      cwd, encoding: "utf8", windowsHide: true, timeout: 150_000,
    });
    assert.ifError(r.error);
    return JSON.parse(r.stdout);
  }
  function aprovado(...args: string[]) {
    const retorno = chamar(...args);
    assert.equal(retorno.ok, true, JSON.stringify(retorno.payload));
    return retorno.payload;
  }
  const docs = aprovado("docs-impacto", "--intencao", "Verify the application report", "--arquivo", contrato, "--arquivo", alvo);
  aprovado(...docs.proximasChamadas.finalizar.slice(0, -1));
  const hooks = await OpenCodeSema({ directory: cwd });
  const executar = (tool: string, args: object) => hooks["tool.execute.before"]({ tool, sessionID: "node" }, { args });
  await assert.rejects(() => executar("edit", { filePath: alvo }), /vincule a mudança/u);
  await assert.rejects(() => executar("bash", { command: "npm test" }), /bloqueou shell/u);
  aprovado("guard", "vincular", "--sessao", "opencode:node", "--mudanca-id", docs.mudancaId);
  await executar("edit", { filePath: alvo });
  await writeFile(path.join(cwd, alvo), origem + "// test the updated report\n");

  const orientacao = { system: [] as string[] };
  await hooks["experimental.chat.system.transform"]({ sessionID: "node" }, orientacao);
  assert.match(orientacao.system.join("\n"), /npm run build e npm test/u);
  assert.doesNotMatch(orientacao.system.join("\n"), /agentes-on/u);
  const sessao = "opencode:node";
  const comando = "sema guard fechar --sessao " + sessao + " --json";
  await executar("bash", { command: comando });
  const falha = chamar("guard", "fechar", "--sessao", sessao);
  assert.equal(falha.ok, false);
  assert.ok(falha.payload.mensagem.includes(comando));
  assert.match(falha.payload.mensagem, /npm run build falhou[\s\S]*broken report build/u);
  await assert.rejects(readFile(path.join(cwd, "test-ran")), { code: "ENOENT" });
  await assert.rejects(readFile(path.join(cwd, ".sema/agentes.json")), { code: "ENOENT" });

  await writeFile(build, "require('node:fs').writeFileSync('build-ok', 'ok');");
  assert.deepEqual(aprovado("guard", "fechar", "--sessao", sessao).testes, ["npm run build", "npm test"]);
  assert.equal(await readFile(path.join(cwd, "test-ran"), "utf8"), "ok");
  await writeFile(manifesto, JSON.stringify({ ...pacote, version: "1.0.1" }));
  const alterado = await avaliarEventoAgente({ cliente: "opencode", cwd, sessao: "node", fase: "finalizar" });
  assert.equal(alterado.permitido, false, alterado.motivo);
  assert.ok(alterado.motivo.includes(comando));

  aprovado("guard", "vincular", "--sessao", "codex:node", "--mudanca-id", docs.mudancaId, "--alvo", "javascript");
  assert.deepEqual(await executarHookCodex({
    hook_event_name: "PreToolUse", cwd, session_id: "node",
    tool_name: "apply_patch", tool_input: { command: "*** Begin Patch\n*** Update File: app.js\n@@\n+// Node\n*** End Patch" },
  }), {});
  const stop = () => executarHookCodex({ hook_event_name: "Stop", cwd, session_id: "node" });
  const pendente = JSON.stringify(await stop());
  assert.match(pendente, /guard fechar --sessao codex:node --json/u);
  assert.doesNotMatch(pendente, /agentes-on/u);
  const repetido = await executarHookCodex({
    hook_event_name: "Stop", cwd, session_id: "node", stop_hook_active: true,
  });
  assert.equal("decision" in repetido, false);
  assert.match(JSON.stringify(repetido), /A mudança continua pendente/u);
  const registroCodex = path.join(cwd, ".sema/agentes", createHash("sha256").update("codex:node").digest("hex") + ".json");
  assert.equal(JSON.parse(await readFile(registroCodex, "utf8")).fechamento, undefined);
  aprovado("guard", "fechar", "--sessao", "codex:node");
  assert.deepEqual(await stop(), {});
});

test("mixed targets require coverage and Codex operator grants are exact and single-use", async (t) => {
  const python = spawnSync("python", ["-m", "pytest", "--version"], { windowsHide: true, timeout: 10_000 });
  if (python.status !== 0) {
    t.skip("Python com pytest indisponível");
    return;
  }
  const tmp = path.resolve(".tmp");
  await mkdir(tmp, { recursive: true });
  const cwd = await mkdtemp(path.join(tmp, "agent-concessoes-"));
  t.after(() => rm(cwd, { recursive: true, force: true, maxRetries: 5 }));
  for (const pasta of ["contratos", "tests", "work"]) await mkdir(path.join(cwd, pasta));
  await writeFile(path.join(cwd, "AGENTS.md"), orientacaoAgente);
  await writeFile(path.join(cwd, "README.md"), "# Reports\nThe calculation returns a report value used by the test suite.\nRun the tests to verify the application before closing a change.\n");
  await writeFile(path.join(cwd, "sema.config.json"), JSON.stringify({
    origens: ["contratos"], diretoriosCodigo: ["."], alvos: ["python", "javascript"], framework: "base",
  }));
  const fonte = path.join(cwd, contrato);
  const contratoCom = (vinculos: string) => contratoCalculo.replace("  task somar {", "  vinculos { " + vinculos + " }\n  task somar {");
  await writeFile(fonte, contratoCalculo);
  await writeFile(path.join(cwd, alvo), origem);
  await writeFile(path.join(cwd, "tests/test_report.py"), "def test_report():\n    assert True\n");
  await writeFile(path.join(cwd, "tests/goals.test.cjs"), "require('node:test').test('goals', () => {});\n");
  await writeFile(path.join(cwd, "tests/yoy.test.cjs"), "require('node:test').test('yoy', () => require('node:fs').writeFileSync('yoy-ran', 'ok'));\n");
  const script = path.join(cwd, "work/release.py");
  const dependencia = path.join(cwd, "work/dependencia.txt");
  const resumoAudit = {
    baseline_files: 2, package: ["work/report.py"], new_file: "work/report.py",
    dependencies_checked: 1, preserved_installed: ["work/keep.py"],
    installer_for_full_install: "ops/install_dashboard.sh",
  };
  await writeFile(script, [
    "import sys",
    "from pathlib import Path",
    "if Path('falhar-release').exists():",
    "    raise LookupError('mensagem interna de teste')",
    "Path('fase-executada').write_text(sys.argv[1], encoding='utf-8')",
    "if sys.argv[1] == 'audit':",
    "    print(" + JSON.stringify(JSON.stringify({ ...resumoAudit, env: "valor interno de teste" })) + ")",
    "",
  ].join("\n"));
  await writeFile(dependencia, "revisao inicial\n");

  function chamar(...args: string[]) {
    const r = spawnSync(process.execPath, [cli, ...args, "--json"], {
      cwd, encoding: "utf8", windowsHide: true, timeout: 150_000,
    });
    assert.ifError(r.error);
    return JSON.parse(r.stdout);
  }
  function aprovado(...args: string[]) {
    const r = chamar(...args);
    assert.equal(r.ok, true, JSON.stringify(r.payload));
    return r.payload;
  }
  const sessao = "codex:concessoes";
  const docs = aprovado("docs-impacto", "--intencao", "Verify report runner coverage and one-time local fixture",
    "--arquivo", contrato, "--arquivo", alvo);
  const declararLeituras = () => aprovado(...docs.proximasChamadas.finalizar.slice(0, -1));
  const vincular = (...mais: string[]) => aprovado("guard", "vincular", "--sessao", sessao,
    "--mudanca-id", docs.mudancaId, "--alvo", "python", "--alvo", "javascript", ...mais);
  const fechar = () => chamar("guard", "fechar", "--sessao", sessao);
  const estado = (r: ReturnType<typeof chamar>, linguagem: string) =>
    r.payload.cobertura.find((item: { alvo: string }) => item.alvo === linguagem)?.estado;
  const hook = (tool_name: string, tool_input: object) => executarHookCodex({
    hook_event_name: "PreToolUse", cwd, session_id: "concessoes", tool_name, tool_input,
  });
  const cua = (code: string, title?: string) => hook("mcp__cua_repl__js", title === undefined ? { code } : { code, title });
  const negada = async (prova: Promise<object>) => assert.match(JSON.stringify(await prova), /"permissionDecision":"deny"/u);

  const semVinculo = JSON.stringify(await cua("await cua.rewriteDocumentation()"));
  assert.match(semVinculo, /"permissionDecision":"deny"/u);
  assert.match(semVinculo, /sema docs-impacto/u);
  assert.match(semVinculo, /sema guard vincular --sessao codex:concessoes/u);
  declararLeituras();
  vincular();
  const parcial = fechar();
  assert.equal(parcial.ok, false, JSON.stringify(parcial.payload));
  assert.equal(estado(parcial, "python"), "testado", JSON.stringify(parcial.payload));
  assert.equal(estado(parcial, "javascript"), "sem_runner");
  assert.ok(parcial.payload.testes.some((nome: string) => nome.includes("pytest")));
  const registro = path.join(cwd, ".sema/agentes", createHash("sha256").update(sessao).digest("hex") + ".json");
  const reciboParcial = JSON.parse(await readFile(registro, "utf8"));
  assert.equal(reciboParcial.fechamento, undefined);
  assert.deepEqual(reciboParcial.cobertura, parcial.payload.cobertura);

  await writeFile(fonte, contratoCom('arquivo: "tests/goals.test.cjs"'));
  declararLeituras();
  assert.deepEqual(vincular().testesNode, ["tests/goals.test.cjs"]);
  const goals = path.join(cwd, "tests/goals.test.cjs");
  await writeFile(goals, "require('node:test').test('goals regression', () => { throw new Error('fixture failure'); });\n");
  const falhaNode = fechar();
  assert.equal(falhaNode.ok, false, JSON.stringify(falhaNode.payload));
  assert.equal(estado(falhaNode, "javascript"), "falhou");
  assert.equal(estado(falhaNode, "python"), "nao_executado");
  assert.match(falhaNode.payload.mensagem, /not ok 1 - goals regression/u);
  assert.ok(falhaNode.payload.mensagem.includes("sema guard fechar --sessao " + sessao + " --json"));
  assert.equal(JSON.parse(await readFile(registro, "utf8")).fechamento, undefined);
  await writeFile(goals, "require('node:test').test('goals', () => {});\n");
  const porContrato = fechar();
  assert.equal(porContrato.ok, true, JSON.stringify(porContrato.payload));
  assert.equal(estado(porContrato, "javascript"), "testado");
  assert.ok(porContrato.payload.testes.includes("node --test"));
  await assert.rejects(readFile(path.join(cwd, "yoy-ran")), { code: "ENOENT" });
  assert.deepEqual(vincular("--teste-node", "tests/yoy.test.cjs").testesNode, ["tests/goals.test.cjs", "tests/yoy.test.cjs"]);
  const completo = fechar();
  assert.equal(completo.ok, true, JSON.stringify(completo.payload));
  assert.equal(estado(completo, "python"), "testado");
  assert.equal(estado(completo, "javascript"), "testado");
  assert.equal(await readFile(path.join(cwd, "yoy-ran"), "utf8"), "ok");

  const solicitacao = { code: "await cua.getState() /* fixture-nao-ecoar */", title: "Inventário de teste", timeout_ms: 6000 };
  const ferramenta = "mcp__cua_repl__js";
  const bloqueio = await hook(ferramenta, solicitacao);
  const motivo = (bloqueio as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } }).hookSpecificOutput;
  assert.equal(motivo.permissionDecision, "deny");
  assert.match(motivo.permissionDecisionReason, /1\. Agente:.*JSON UTF-8/u);
  assert.match(motivo.permissionDecisionReason, /2\. Operador:.*próprio terminal/u);
  assert.match(motivo.permissionDecisionReason, /3\. Agente:.*Reenvie a mesma chamada uma vez/u);
  assert.doesNotMatch(motivo.permissionDecisionReason, /fixture-nao-ecoar|Inventário de teste/u);
  const comandoMostrado = motivo.permissionDecisionReason.match(/sema guard aprovar-navegador --sessao codex:concessoes --mudanca-id (\S+) --artefato-arquivo (sema-cua-[a-f0-9]{16}\.json) --json/u);
  assert.ok(comandoMostrado);
  assert.equal(comandoMostrado[1], docs.mudancaId);
  await negada(cua("await cua.rewriteDocumentation(); await cua.getState()"));
  await negada(hook("exec_command", { command: comandoMostrado[0] }));
  const arquivoPedido = path.join(cwd, comandoMostrado[2]);
  await assert.rejects(readFile(arquivoPedido), { code: "ENOENT" });
  await writeFile(arquivoPedido, JSON.stringify(solicitacao));
  aprovado(...comandoMostrado[0].split(" ").slice(1, -1));
  await negada(hook(ferramenta, { ...solicitacao, timeout_ms: 6001 }));
  assert.deepEqual(await hook(ferramenta, solicitacao), {});
  const reutilizada = JSON.stringify(await hook(ferramenta, solicitacao));
  assert.match(reutilizada, /"permissionDecision":"deny"/u);
  assert.match(reutilizada, /já foi consumida/u);
  assert.match(JSON.stringify(await hook(ferramenta, { ...solicitacao, extra: true })), /payload não é válido/u);
  assert.deepEqual(await cua("await cua.rewriteDocumentation()"), {});
  await negada(cua("await cua.getState()"));
  const consulta = "await tab.playwright.domSnapshot()";
  await negada(cua(consulta, "Checking report"));
  await writeFile(path.join(cwd, "chamada.json"), JSON.stringify({ code: consulta, title: "Checking report" }));
  const aprovar = "sema guard aprovar-navegador --sessao " + sessao + " --mudanca-id " + docs.mudancaId
    + " --artefato-arquivo chamada.json --json";
  await negada(hook("exec_command", { command: aprovar }));
  aprovado("guard", "aprovar-navegador", "--sessao", sessao, "--mudanca-id", docs.mudancaId,
    "--artefato-arquivo", "chamada.json");
  await negada(cua(consulta, "Different title"));
  const concorrentes = await Promise.all([cua(consulta, "Checking report"), cua(consulta, "Checking report")]);
  assert.equal(concorrentes.filter((r) => Object.keys(r).length === 0).length, 1);
  await negada(cua(consulta, "Checking report"));

  const argumentosAprovacao = (fase: string, sessaoDaConcessao = sessao) => ["guard", "aprovar-release", "--sessao", sessaoDaConcessao,
    "--mudanca-id", docs.mudancaId, "--arquivo", "work/release.py", "--fase", fase, "--dependencia", "work/dependencia.txt"];
  await negada(hook("exec_command", { command: "sema " + argumentosAprovacao("audit").join(" ") + " --json" }));
  assert.match(chamar(...argumentosAprovacao("audit", "codex:sem-vinculo")).payload.mensagem, /Vincule a mudança/u);
  const { concessao: audit } = aprovado(...argumentosAprovacao("audit"));
  const executar = (id: string) => ["guard", "executar-release", "--sessao", sessao, "--concessao", id];
  const arquivoConcessao = (id: string) => path.join(cwd, ".sema/agentes/concessoes", id + ".json");
  const reciboAudit = JSON.parse(await readFile(arquivoConcessao(audit), "utf8"));
  assert.ok(path.isAbsolute(reciboAudit.acao.python));
  assert.equal(reciboAudit.acao.pythonHash, createHash("sha256").update(await readFile(reciboAudit.acao.python)).digest("hex"));
  assert.equal(chamar(...executar(audit), "--fase", "publish").ok, false);
  assert.deepEqual(await hook("exec_command", { command: "sema " + executar(audit).join(" ") + " --json" }), {});
  const relatorioAudit = aprovado(...executar(audit));
  assert.equal(relatorioAudit.fase, "audit");
  assert.equal(relatorioAudit.concessao, audit);
  assert.deepEqual(relatorioAudit.auditoria, resumoAudit);
  assert.equal(await readFile(path.join(cwd, "fase-executada"), "utf8"), "audit");
  assert.match(chamar(...executar(audit)).payload.mensagem, /já consumida/u);

  const { concessao: interpretadorAlterado } = aprovado(...argumentosAprovacao("verify"));
  const reciboVerify = JSON.parse(await readFile(arquivoConcessao(interpretadorAlterado), "utf8"));
  reciboVerify.acao.pythonHash = "0".repeat(64);
  await writeFile(arquivoConcessao(interpretadorAlterado), JSON.stringify(reciboVerify));
  assert.match(chamar(...executar(interpretadorAlterado)).payload.mensagem, /executável Python aprovado mudou/u);
  assert.equal(await readFile(path.join(cwd, "fase-executada"), "utf8"), "audit");

  const { concessao: verify } = aprovado(...argumentosAprovacao("verify"));
  await writeFile(dependencia, "revisao modificada\n");
  assert.match(chamar(...executar(verify)).payload.mensagem, /dependência mudou/u);
  const { concessao: novoVerify } = aprovado(...argumentosAprovacao("verify"));
  assert.equal(aprovado(...executar(novoVerify)).fase, "verify");
  await writeFile(path.join(cwd, "falhar-release"), "");
  const { concessao: falhaVerify } = aprovado(...argumentosAprovacao("verify"));
  const falhaRelease = chamar(...executar(falhaVerify));
  assert.equal(falhaRelease.ok, false);
  assert.match(falhaRelease.payload.mensagem, /código 1, LookupError/u);
  assert.doesNotMatch(JSON.stringify(falhaRelease.payload), /mensagem interna de teste/u);
  assert.match(chamar(...executar(falhaVerify)).payload.mensagem, /já consumida/u);
  const { concessao: publish } = aprovado(...argumentosAprovacao("publish"));
  await writeFile(script, (await readFile(script, "utf8")) + "# arquivo alterado\n");
  assert.match(chamar(...executar(publish)).payload.mensagem, /script ou uma dependência mudou/u);
  assert.equal(await readFile(path.join(cwd, "fase-executada"), "utf8"), "verify");
});
