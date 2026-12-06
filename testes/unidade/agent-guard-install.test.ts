// SEMA-GOVERNED: sema.produto.governanca_ia.execucao
// Descrição: prova instalação e atualização dos adaptadores em uma home isolada.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, rmdir, stat, symlink, writeFile } from "node:fs/promises";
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
  const raizPacote = path.join(raiz, "pacote d'agente");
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
    CLAUDE_CONFIG_DIR: path.join(diretorioUsuario, ".claude-custom"),
  };
  await Promise.all([mkdir(pastaDist, { recursive: true }), mkdir(bin), mkdir(diretorioUsuario)]);
  await Promise.all(["codex", "opencode", "harness", "claude"].map((agente) =>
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
    claude: path.join(ambiente.CLAUDE_CONFIG_DIR, "settings.json"),
    claudeBackups: path.join(ambiente.CLAUDE_CONFIG_DIR, "sema-backups"),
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
    ["claude", "NAO_DETECTADO", false, false],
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
  const patchHarness = await readFile(caso.harness, "utf8");
  assert.ok(patchHarness.includes(pathToFileURL(path.join(caso.pastaDist, "harness.js")).href));
  assert.ok(patchHarness.includes("executavelNode: " + JSON.stringify(await realpath(process.execPath))));
  await writeFile(caso.harness, patchHarness.replace(/      config:\n        executavelNode: .*\n/u, ""));
  const migrado = await instalarIntegracoesAgente(caso.opcoes);
  assert.equal(migrado[2]?.alterado, true);
  assert.equal(await readFile(caso.harness, "utf8"), patchHarness);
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

test("Claude Code mantém settings e hooks externos, usa argv direto e cria backup exato", async (t) => {
  const caso = await fixture(t);
  await Promise.all([caso.programa("claude", "2.1.309 (Claude Code)"), mkdir(caso.ambiente.CLAUDE_CONFIG_DIR)]);
  const externo = { matcher: "Write", hooks: [{ type: "command", command: "echo existente" }] };
  const inicial = "\uFEFF" + JSON.stringify({
    model: "fixture",
    permissions: { ask: ["Bash"] },
    hooks: { PreToolUse: [externo], Notification: [externo] },
  }, null, 4) + "\r\n";
  await writeFile(caso.claude, inicial);
  const script = path.join(caso.pastaDist, "claude.js");
  await writeFile(script, "process.stdin.on('data', (d) => process.stdout.write(JSON.stringify([process.argv[2], JSON.parse(d)])));");

  const lerResultado = async () => (await instalarIntegracoesAgente(caso.opcoes)).find((item) => item.agente === "claude");
  const resultado = await lerResultado();
  assert.equal(resultado?.estado, "PENDENTE_CONFIANCA");
  assert.equal(resultado?.bloqueio_ativo, false);
  assert.equal(resultado?.alterado, true);

  const config = JSON.parse(await readFile(caso.claude, "utf8"));
  assert.equal(config.model, "fixture");
  assert.deepEqual(config.permissions, { ask: ["Bash"] });
  assert.deepEqual(config.hooks.PreToolUse[0], externo);
  assert.deepEqual(config.hooks.Notification, [externo]);
  const hash = createHash("sha256").update(await readFile(script))
    .update(await readFile(path.join(caso.opcoes.raizPacote, "package.json"))).digest("hex");
  for (const evento of ["PreToolUse", "SessionStart", "Stop"]) {
    const hook = config.hooks[evento].at(-1).hooks[0];
    assert.equal(hook.command, await realpath(process.execPath));
    assert.deepEqual(hook.args, [script, evento, hash]);
    assert.equal(hook.onFailure, evento === "PreToolUse" ? "block" : undefined);
    const rodou = spawnSync(hook.command, hook.args, {
      cwd: caso.opcoes.diretorioUsuario, input: JSON.stringify({ hook_event_name: evento }), encoding: "utf8", windowsHide: true,
    });
    assert.equal(rodou.status, 0, rodou.stderr);
    assert.deepEqual(JSON.parse(rodou.stdout), [evento, { hook_event_name: evento }]);
  }

  const backups = await readdir(caso.claudeBackups);
  assert.equal(backups.length, 1);
  const backup = path.join(caso.claudeBackups, backups[0]!);
  assert.equal(await readFile(backup, "utf8"), inicial);
  if (process.platform !== "win32") assert.equal((await stat(backup)).mode & 0o777, 0o600);
  assert.equal((await lerResultado())?.alterado, false);
  assert.deepEqual(await readdir(caso.claudeBackups), backups);

  await writeFile(path.join(caso.opcoes.raizPacote, "package.json"), JSON.stringify({ version: "4.2.12" }));
  assert.equal((await lerResultado())?.alterado, true);
  const atualizado = JSON.parse(await readFile(caso.claude, "utf8"));
  assert.notEqual(atualizado.hooks.PreToolUse[1].hooks[0].args[2], hash);
  assert.deepEqual(atualizado.hooks.PreToolUse[0], externo);
  assert.equal((await readdir(caso.claudeBackups)).length, 2);
  assert.equal(await readFile(backup, "utf8"), inicial);
});

test("Claude Code legado usa shell protegido, mantém idempotência e migra para argv direto", async (t) => {
  const caso = await fixture(t);
  await caso.programa("claude", "2.1.118 (Claude Code)");
  const instalar = async () => (await instalarIntegracoesAgente(caso.opcoes)).find((item) => item.agente === "claude");
  assert.equal((await instalar())?.alterado, true);
  const legado = JSON.parse(await readFile(caso.claude, "utf8")).hooks.PreToolUse[0].hooks[0];
  assert.equal(legado.args, undefined);
  assert.equal(legado.onFailure, undefined);
  assert.match(legado.command, /\/agentGuard\/claude\.js' PreToolUse [a-f0-9]{64}$/u);
  assert.ok(legado.command.includes("'\\''"));
  assert.equal((await instalar())?.alterado, false);

  if (process.platform === "win32") {
    const antes = await readFile(caso.claude, "utf8");
    await caso.programa("claude", "2.1.130 (Claude Code)");
    assert.equal((await instalar())?.estado, "VERSAO_SEM_INTERCEPTACAO_CONFIRMADA");
    assert.equal(await readFile(caso.claude, "utf8"), antes);
    const bash = path.join(caso.raiz, "Git Bash", "bash.exe");
    await mkdir(path.dirname(bash));
    await writeFile(bash, "");
    const comBash = await instalarIntegracoesAgente({
      ...caso.opcoes, ambiente: { ...caso.ambiente, CLAUDE_CODE_GIT_BASH_PATH: bash },
    });
    assert.equal(comBash.find((item) => item.agente === "claude")?.estado, "PENDENTE_CONFIANCA");
    assert.equal(await readFile(caso.claude, "utf8"), antes);
  }

  await caso.programa("claude", "2.1.139 (Claude Code)");
  assert.equal((await instalar())?.alterado, true);
  const atual = JSON.parse(await readFile(caso.claude, "utf8")).hooks.PreToolUse[0].hooks[0];
  assert.deepEqual(atual.args.slice(0, 2), [path.join(caso.pastaDist, "claude.js"), "PreToolUse"]);
  assert.equal(atual.onFailure, undefined);
  assert.equal((await instalar())?.alterado, false);
});

test("Claude Code preserva configuração inválida, ganchos desabilitados e grupos gerenciados alterados", async (t) => {
  const caso = await fixture(t);
  await mkdir(caso.ambiente.CLAUDE_CONFIG_DIR);

  const alterado = { hooks: { PreToolUse: [
    { hooks: [{ type: "command", command: "outro", statusMessage: "Sema agent governance (managed)" }] },
  ] } };
  for (const inicial of ["{malformado", JSON.stringify({ disableAllHooks: true }), JSON.stringify(alterado)]) {
    await writeFile(caso.claude, inicial);
    const resultado = (await instalarIntegracoesAgente(caso.opcoes)).find((item) => item.agente === "claude");
    assert.equal(resultado?.estado, "CONFLITO_CONFIGURACAO");
    assert.equal(resultado?.alterado, false);
    assert.equal(await readFile(caso.claude, "utf8"), inicial);
    await assert.rejects(stat(caso.claudeBackups), { code: "ENOENT" });
  }
});

test("Claude Code não sobrescreve backup conflitante nem segue diretório de backups fora da home", async (t) => {
  const caso = await fixture(t);
  await mkdir(caso.claudeBackups, { recursive: true });
  const inicial = '{"model":"fixture"}';
  await writeFile(caso.claude, inicial);
  const hash = createHash("sha256").update(inicial).digest("hex");
  const nome = "settings." + hash + ".json";
  const backup = path.join(caso.claudeBackups, nome);
  await writeFile(backup, "backup externo");
  const instalar = async () => (await instalarIntegracoesAgente(caso.opcoes)).find((item) => item.agente === "claude");
  assert.equal((await instalar())?.estado, "ERRO_CONFIGURACAO");
  assert.equal(await readFile(backup, "utf8"), "backup externo");
  assert.equal(await readFile(caso.claude, "utf8"), inicial);

  await rm(backup);
  await rmdir(caso.claudeBackups);
  const externo = path.join(caso.raiz, "externo");
  await mkdir(externo);
  await symlink(externo, caso.claudeBackups, process.platform === "win32" ? "junction" : "dir");
  assert.equal((await instalar())?.estado, "ERRO_CONFIGURACAO");
  assert.deepEqual(await readdir(externo), []);
  assert.equal(await readFile(caso.claude, "utf8"), inicial);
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
