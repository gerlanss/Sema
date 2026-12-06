// SEMA-GOVERNED: sema.produto.governanca_ia.execucao
// Descrição: prova instalação e atualização dos adaptadores em uma home isolada.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test, { type TestContext } from "node:test";
import { executarPostinstall } from "../../pacotes/cli/scripts/postinstall.mjs";
import { instalarIntegracoesAgente } from "../../pacotes/cli/src/agentGuard/install.js";

async function fixture(t: TestContext) {
  const temp = await realpath(os.tmpdir());
  const raiz = await mkdtemp(path.join(temp, "sema-agent-install-"));
  t.after(async () => {
    assert.equal(path.dirname(raiz), temp);
    await rm(raiz, { recursive: true, force: true });
  });
  const diretorioUsuario = path.join(raiz, "home isolada");
  const raizPacote = path.join(raiz, "pacote");
  const pastaDist = path.join(raizPacote, "dist", "agentGuard");
  const bin = path.join(raiz, "bin");
  const xdg = path.join(diretorioUsuario, "config isolada");
  const ambiente = {
    PATH: bin,
    ...(process.platform === "win32"
      ? {
          USERPROFILE: diretorioUsuario,
          ComSpec: process.env.ComSpec ?? process.env.COMSPEC,
          SystemRoot: process.env.SystemRoot,
        }
      : { HOME: diretorioUsuario }),
    XDG_CONFIG_HOME: xdg,
    DSH_HOME: path.join(diretorioUsuario, ".dsh-custom"),
    CODEX_HOME: path.join(diretorioUsuario, ".codex-custom"),
  };
  await Promise.all([mkdir(pastaDist, { recursive: true }), mkdir(bin), mkdir(diretorioUsuario)]);
  await Promise.all(["codex", "opencode", "harness"].map((agente) =>
    writeFile(path.join(pastaDist, agente + ".js"), "export {};\n")));
  await writeFile(path.join(raizPacote, "package.json"), JSON.stringify({ version: "4.2.11" }));
  const programa = async (nome: string, saida: string) => {
    const windows = process.platform === "win32";
    await writeFile(path.join(bin, nome + (windows ? ".cmd" : "")), windows
      ? "@echo off\r\necho " + saida + "\r\n"
      : "#!/bin/sh\nprintf '%s\\n' '" + saida + "'\n", { mode: 0o700 });
  };
  return {
    raiz,
    pastaDist,
    ambiente,
    programa,
    codex: path.join(ambiente.CODEX_HOME, "hooks.json"),
    opencode: path.join(xdg, "opencode", "plugins", "sema-governance.js"),
    harness: path.join(ambiente.DSH_HOME, "cordis.patch.yml"),
    opcoes: { diretorioUsuario, raizPacote, ambiente, plataforma: process.platform, executavelNode: process.execPath },
  };
}

test("instalador registra os três adaptadores detectados sem afirmar bloqueio ativo", async (t) => {
  const caso = await fixture(t);
  await Promise.all([
    caso.programa("codex", "codex-cli 0.173.0"),
    caso.programa("opencode", "1.14.30"),
    caso.programa("dsh", "0.2.3-alpha.2"),
    caso.programa("bionic", "1.2.5"),
    mkdir(caso.ambiente.CODEX_HOME),
  ]);
  const outroHook = { matcher: "Write", hooks: [{ type: "command", command: "echo existing" }] };
  await writeFile(caso.codex, JSON.stringify({ description: "user", hooks: { PreToolUse: [outroHook] } }));
  await mkdir(path.dirname(caso.opencode), { recursive: true });
  await writeFile(caso.opencode, "// SEMA-MANAGED: agent-governance/opencode-v1\n"
    + "export { OpenCodeSema as default } from "
    + JSON.stringify(pathToFileURL(path.join(caso.pastaDist, "opencode.js")).href) + ";\n");
  const resultados = await instalarIntegracoesAgente(caso.opcoes);
  assert.deepEqual(resultados.map(({ agente, estado, bloqueio_ativo, alterado }) => [agente, estado, bloqueio_ativo, alterado]), [
    ["codex", "PENDENTE_CONFIANCA", false, true],
    ["opencode", "CONFIGURADO", false, true],
    ["harness", "CONFIGURADO", false, true],
    ["bionic", "SEM_INTERCEPTACAO_NATIVA", false, false],
  ]);
  const hooks = JSON.parse(await readFile(caso.codex, "utf8"));
  assert.equal(hooks.description, "user");
  assert.deepEqual(hooks.hooks.PreToolUse[0], outroHook);
  assert.equal(hooks.hooks.PreToolUse[1].hooks[0].onFailure, "block");
  assert.equal(hooks.hooks.Stop[0].hooks[0].onFailure, "block");
  assert.equal(hooks.hooks.SessionStart[0].hooks[0].onFailure, undefined);
  assert.match(hooks.hooks.Stop[0].hooks[0].command, / Stop [a-f0-9]{64}$/u);
  assert.notEqual(hooks.hooks.Stop[0].hooks[0].command, hooks.hooks.PreToolUse[1].hooks[0].command);
  const pluginOpenCode = await readFile(caso.opencode, "utf8");
  assert.ok(pluginOpenCode.includes(pathToFileURL(path.join(caso.pastaDist, "opencode.js")).href));
  assert.ok(pluginOpenCode.includes("executavelNode: " + JSON.stringify(await realpath(process.execPath))));
  assert.ok((await readFile(caso.harness, "utf8")).includes(pathToFileURL(path.join(caso.pastaDist, "harness.js")).href));
  const segundo = await instalarIntegracoesAgente(caso.opcoes);
  assert.ok(segundo.every((item) => !item.alterado));
  await writeFile(path.join(caso.opcoes.raizPacote, "package.json"), JSON.stringify({ version: "4.2.12" }));
  const atualizado = await instalarIntegracoesAgente(caso.opcoes);
  const novosHooks = JSON.parse(await readFile(caso.codex, "utf8"));
  assert.equal(atualizado[0]?.alterado, true);
  assert.deepEqual(novosHooks.hooks.PreToolUse[0], outroHook);
  assert.notEqual(novosHooks.hooks.PreToolUse[1].hooks[0].command, hooks.hooks.PreToolUse[1].hooks[0].command);
});

test("instalador preserva configs conflitantes e não ativa modo de falha no Codex 0.169", async (t) => {
  const caso = await fixture(t);
  await Promise.all([
    caso.programa("codex", "codex-cli 0.169.0"),
    caso.programa("opencode", "1.14.30"),
    caso.programa("dsh", "0.2.3-alpha.2"),
    mkdir(path.dirname(caso.opencode), { recursive: true }),
    mkdir(path.dirname(caso.harness), { recursive: true }),
  ]);
  await writeFile(caso.opencode, "// USER FILE\n");
  await writeFile(caso.harness, "# USER PATCH\n[]\n");
  const resultados = await instalarIntegracoesAgente(caso.opcoes);
  const hooks = JSON.parse(await readFile(caso.codex, "utf8"));
  assert.equal(hooks.hooks.PreToolUse[0].hooks[0].onFailure, undefined);
  assert.equal(hooks.hooks.Stop[0].hooks[0].onFailure, undefined);
  assert.equal(resultados[1]?.estado, "CONFLITO_CONFIGURACAO");
  assert.equal(resultados[2]?.estado, "CONFLITO_CONFIGURACAO");
  assert.equal(await readFile(caso.opencode, "utf8"), "// USER FILE\n");
  assert.equal(await readFile(caso.harness, "utf8"), "# USER PATCH\n[]\n");
  assert.equal(resultados[3]?.estado, "NAO_DETECTADO");
});

test("postinstall executa instalação de adaptadores somente após distribuição global READY", async (t) => {
  const caso = await fixture(t);
  let chamadas = 0;
  let pronta = false;
  const ambiente = { ...caso.ambiente, npm_config_global: "true" };
  const retorno = await executarPostinstall({
    ambiente,
    importar: async () => ({
      sincronizarDistribuicaoGlobal: async () => {
        pronta = true;
        return { estado: "READY", alterado: false, launcher: { estado: "READY" }, skill: { estado: "READY" } };
      },
      instalarIntegracoesAgente: async (opcoes: { ambiente?: NodeJS.ProcessEnv }) => {
        assert.equal(pronta, true);
        assert.equal(opcoes.ambiente, ambiente);
        chamadas += 1;
        return [{ agente: "codex", estado: "PENDENTE_CONFIANCA", alterado: true, bloqueio_ativo: false }];
      },
    }),
  });
  assert.equal(chamadas, 1);
  assert.equal(retorno.alterado, true);
  assert.equal(retorno.integracoes?.[0]?.bloqueio_ativo, false);
});
