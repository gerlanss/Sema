// SEMA-GOVERNED: sema.produto.governanca_ia.execucao
// Descrição: confere o protocolo nativo Claude Code de início, ferramentas e conclusão.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { executarHookClaude } from "../../pacotes/cli/src/agentGuard/claude.js";

const cli = fileURLToPath(new URL("../../pacotes/cli/dist/bin.js", import.meta.url));
const adaptador = fileURLToPath(new URL("../../pacotes/cli/dist/agentGuard/claude.js", import.meta.url));
const pacote = fileURLToPath(new URL("../../pacotes/cli/package.json", import.meta.url));
const ID_SESSAO = "f84cee09-45fd-425b-81f0-a982285dcf4c";
const CONTRATO = "contratos/calculo.sema";
const ALVO = "app.js";
const FONTE = "// SEMA-GOVERNED: laboratorio.calculo\n// Descrição: calcula o total do relatório.\n"
  + "function somar(valor) { return valor + 2; }\n"
  + "module.exports = { somar };\n";

async function criarProjetos(t: TestContext): Promise<{ base: string; cwd: string }> {
  const base = await mkdtemp(path.join(os.tmpdir(), "sema-claude-"));
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const cwd = path.join(base, "adotado");
  await mkdir(path.join(cwd, "contratos"), { recursive: true });
  await writeFile(path.join(cwd, "sema.config.json"), JSON.stringify({
    origens: ["./contratos"], diretoriosCodigo: ["."], alvoPadrao: "javascript", alvos: ["javascript"],
  }));
  return { base, cwd };
}

function evento(cwd: string, hook_event_name: string) {
  return { cwd, hook_event_name, session_id: ID_SESSAO, permission_mode: "default" };
}

function ferramenta(cwd: string, tool_name: string, tool_input: object) {
  return executarHookClaude({ ...evento(cwd, "PreToolUse"), tool_name, tool_input });
}

test("Claude Code recebe contexto de sessão e mantém suas permissões ao passar uma leitura", async (t) => {
  const { base, cwd } = await criarProjetos(t);
  const inicio = await executarHookClaude(evento(cwd, "SessionStart"));
  assert.match(JSON.stringify(inicio), /"hookEventName":"SessionStart"/u);
  assert.match(JSON.stringify(inicio), new RegExp(`claude:${ID_SESSAO}`, "u"));
  assert.deepEqual(await executarHookClaude(evento(base, "SessionStart")), {});
  const arquivo = path.join(cwd, ALVO);

  assert.deepEqual(await ferramenta(cwd, "Read", { file_path: arquivo }), {});
  assert.deepEqual(await ferramenta(cwd, "Grep", { pattern: "calculo" }), {});
  assert.deepEqual(await ferramenta(cwd, "Glob", { pattern: "**/*.js" }), {});
  assert.deepEqual(await ferramenta(cwd, "Bash", { command: "sema --version" }), {});
  assert.deepEqual(await ferramenta(cwd, "PowerShell", { command: "sema --version" }), {});

  const escrita = { file_path: arquivo, old_string: "antigo", new_string: "novo" };
  for (const [nome, input] of [
    ["Edit", escrita],
    ["Write", { file_path: arquivo, content: FONTE }],
    ["MultiEdit", { file_path: arquivo, edits: [{ old_string: "antigo", new_string: "novo" }] }],
  ] as const) {
    const resposta = await ferramenta(cwd, nome, input);
    assert.match(JSON.stringify(resposta), /"permissionDecision":"deny".*vincule a mudança/u);
  }
  const externo = await ferramenta(base, "Write", { file_path: arquivo, content: FONTE });
  assert.match(JSON.stringify(externo), /"permissionDecision":"deny".*workspace protegido/u);
  const desconhecida = await ferramenta(cwd, "OutraFerramenta", { nome: "exemplo" });
  assert.match(JSON.stringify(desconhecida), /"permissionDecision":"deny".*comprovar o efeito/u);
  const shell = await ferramenta(cwd, "Bash", { command: "node app.js" });
  assert.match(JSON.stringify(shell), /"permissionDecision":"deny".*bloqueou shell/u);
});

test("Stop do Claude exige fechar uma edição admitida e comprovar evidência atual", async (t) => {
  const { cwd } = await criarProjetos(t);
  await writeFile(path.join(cwd, "package.json"), JSON.stringify({ type: "commonjs" }));
  await writeFile(path.join(cwd, "AGENTS.md"), [
    "# Fluxo do agente",
    "Leia o contrato do cálculo antes de alterar as funções do relatório.",
    "Valide o impacto e execute os testes de aplicação antes de fechar a mudança.",
    "Restaure o comportamento esperado se o resultado do relatório divergir.",
  ].join("\n"));
  await writeFile(path.join(cwd, "README.md"), [
    "# Cálculo local",
    "O relatório retorna a soma do valor informado com a taxa de serviço do projeto.",
    "O teste de cálculo verifica a saída com um exemplo e precisa passar no fechamento.",
  ].join("\n"));
  await writeFile(path.join(cwd, CONTRATO), [
    "module laboratorio.calculo {",
    "  task somar {",
    "    input { valor: Inteiro required }",
    "    output { total: Inteiro }",
    "    guarantees { total existe }",
    "    impl { js: app.somar }",
    '    vinculos { arquivo: "app.js" simbolo: app.somar }',
    "  }",
    "}",
  ].join("\n"));
  const alvo = path.join(cwd, ALVO);
  await writeFile(alvo, FONTE);
  await writeFile(path.join(cwd, "calculo.test.js"), [
    "const { test } = require('node:test');",
    "const assert = require('node:assert/strict');",
    "const { somar } = require('./app.js');",
    "test('soma taxa do relatório', () => assert.equal(somar(3), 5));",
  ].join("\n"));

  function aprovado(...args: string[]) {
    const resultado = spawnSync(process.execPath, [cli, ...args, "--json"], {
      cwd, encoding: "utf8", windowsHide: true, timeout: 45_000,
    });
    assert.ifError(resultado.error);
    assert.equal(resultado.status, 0, resultado.stdout || resultado.stderr);
    return JSON.parse(resultado.stdout).payload;
  }

  const stop = (ativo: boolean) => executarHookClaude({ ...evento(cwd, "Stop"), stop_hook_active: ativo });
  assert.deepEqual(await stop(false), {});
  const sessao = `claude:${ID_SESSAO}`;
  const docs = aprovado("docs-impacto", "--intencao", "Editar cálculo do relatório", "--arquivo", CONTRATO, "--arquivo", ALVO);
  aprovado(...docs.proximasChamadas.finalizar.slice(0, -1));
  aprovado("guard", "vincular", "--sessao", sessao, "--mudanca-id", docs.mudancaId);
  const admitida = await ferramenta(cwd, "Edit", {
    file_path: alvo, old_string: FONTE, new_string: FONTE + "// Alteração conferida pela aplicação.\n",
  });
  assert.deepEqual(admitida, {});
  await writeFile(alvo, FONTE + "// Alteração conferida pela aplicação.\n");
  assert.match(JSON.stringify(await stop(false)), /"decision":"block".*agentes-on/u);

  aprovado("guard", "agentes-on", "--teste", JSON.stringify([process.execPath, "--test", "calculo.test.js"]));
  assert.match(JSON.stringify(await stop(true)), /"decision":"block".*guard fechar/u);
  aprovado("guard", "fechar", "--sessao", sessao);
  assert.deepEqual(await stop(true), {});
  await writeFile(alvo, FONTE + "// Aguardar evidência atualizada.\n");
  assert.match(JSON.stringify(await stop(false)), /"decision":"block".*guard fechar/u);
});

test("o processo do hook devolve negação nativa para entrada inválida e recibo divergente", async (t) => {
  const { base, cwd } = await criarProjetos(t);
  const [script, manifesto] = await Promise.all([readFile(adaptador), readFile(pacote)]);
  const recibo = createHash("sha256").update(script).update(manifesto).digest("hex");
  function chamarHook(nome: string, input: string, hash: string) {
    const resposta = spawnSync(process.execPath, [adaptador, nome, hash], {
      cwd, encoding: "utf8", input, timeout: 15_000, windowsHide: true,
    });
    assert.ifError(resposta.error);
    assert.equal(resposta.status, 0, resposta.stderr);
    assert.equal(resposta.stderr, "");
    return JSON.parse(resposta.stdout);
  }
  const entrada = JSON.stringify(evento(cwd, "SessionStart"));
  assert.match(JSON.stringify(chamarHook("SessionStart", entrada, recibo)), /claude:/u);
  assert.doesNotMatch(JSON.stringify(chamarHook("SessionStart", entrada, "0".repeat(64))), /claude:/u);
  assert.equal(chamarHook("Stop", "{", recibo).decision, "block");
  assert.equal(chamarHook("PreToolUse", entrada, recibo).hookSpecificOutput.permissionDecision, "deny");
  const externa = JSON.stringify({
    ...evento(base, "PreToolUse"), tool_name: "Write", tool_input: { file_path: path.join(cwd, ALVO), content: FONTE },
  });
  assert.equal(chamarHook("PreToolUse", externa, "0".repeat(64)).hookSpecificOutput.permissionDecision, "deny");
});
