// SEMA-GOVERNED: sema.produto.governanca_ia.execucao
// Descrição: Prova as etapas de edição e fechamento com contratos e testes de aplicação reais.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { executarHookCodex } from "../../pacotes/cli/src/agentGuard/codex.js";
import { OpenCodeSema } from "../../pacotes/cli/src/agentGuard/opencode.js";
import { avaliarEventoAgente } from "../../pacotes/cli/src/agentGuard/runtime.js";

const cli = fileURLToPath(new URL("../../pacotes/cli/dist/bin.js", import.meta.url));
const contrato = "contratos/calculo.sema";
const alvo = "app.js";
const origem = "// SEMA-GOVERNED: laboratorio.calculo\n// Descrição: calcula o total do relatório.\n"
  + "function somar(valor) { return valor + 2; }\nmodule.exports = { somar };\n";

test("native tool decisions require a scoped change, a real scaffold, and current closure evidence", async (t) => {
  const tmp = path.resolve(".tmp");
  await mkdir(tmp, { recursive: true });
  const base = await mkdtemp(path.join(tmp, "agent-gates-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const cwd = path.join(base, "governed");
  await mkdir(path.join(cwd, "contratos"), { recursive: true });
  await writeFile(path.join(cwd, "AGENTS.md"), "# Agent workflow\nRead the exact module contract before editing the calculation.\nUse the scoped guard to prepare the scaffold and validate impact.\nRun the application tests after changes and compare the expected total.\nIf the reported total differs, revert the scoped edit and rerun the test.\n");
  await writeFile(path.join(cwd, "README.md"), "# Local calculation\nThis workspace calculates the report total using the values provided in the source.\nRun the local calculation test when modifying the module and check its documented result.\nA failing application test prevents the current session from closing the change.\n");
  await writeFile(path.join(cwd, "sema.config.json"), JSON.stringify({
    origens: ["./contratos"], diretoriosCodigo: ["."], alvoPadrao: "javascript",
    alvos: ["javascript"], framework: "base", saida: "./.tmp/generated", modoEstrito: true,
  }));
  await writeFile(path.join(cwd, contrato), [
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
  ].join("\n"));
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
  assert.equal((await shell("node calculo.test.js")).permitido, false);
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
  assert.match(reinicio.motivo, /agentes-on/u);
});
