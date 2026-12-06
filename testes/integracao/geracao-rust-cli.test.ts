// SEMA-GOVERNED: sema.produto.geradores_nativos
// Contrato: contratos/sema/geradores_nativos.sema
// Descrição: prova geração, execução Cargo e falhas do runner Rust pela CLI.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { executarTestesCargo } from "../../pacotes/cli/src/nativeToolchains.js";

const cli = path.resolve("pacotes/cli/dist/bin.js");

async function criarProjeto(t: TestContext): Promise<string> {
  const base = await mkdtemp(path.join(os.tmpdir(), "sema rust "));
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 }));
  await mkdir(path.join(base, "contratos"));
  return base;
}

async function escreverContrato(
  base: string,
  nome: string,
  arquivo: string,
  aceitoEsperado = true,
): Promise<string> {
  const destino = path.join(base, "contratos", arquivo);
  await writeFile(destino, `module ${nome} {
  task health {
    input { ativo: Booleano required }
    output { aceito: Booleano }
    guarantees { aceito == verdadeiro }
    tests { caso "health" { given { ativo: verdadeiro } expect { aceito: ${aceitoEsperado ? "verdadeiro" : "falso"} } } }
  }
}
`, "utf8");
  return destino;
}

function executarCli(base: string, args: string[], env = process.env) {
  const resultado = spawnSync(process.execPath, [cli, ...args], {
    cwd: base,
    env,
    encoding: "utf8",
    timeout: 150_000,
    windowsHide: true,
  });
  assert.ifError(resultado.error);
  return resultado;
}

async function confirmarCrate(base: string): Promise<void> {
  const manifesto = await readFile(path.join(base, "Cargo.toml"), "utf8");
  const fonte = await readFile(path.join(base, "src", "lib.rs"), "utf8");
  const testes = await readFile(path.join(base, "tests", "contrato.rs"), "utf8");
  assert.match(manifesto, /^\[workspace\]/m);
  assert.match(fonte, /SEMA-GOVERNED/u);
  assert.match(testes, /SEMA-TEST:/u);
}

test("gera crate Rust via alias na CLI e no sema.config.json sem achatar o layout Cargo", async (t) => {
  const base = await criarProjeto(t);
  const contrato = await escreverContrato(base, "demo.health", "health.sema");
  const gerado = executarCli(base, ["gerar", "rs", contrato, "--saida", "gerado"]);
  assert.equal(gerado.status, 0, gerado.stderr);
  await confirmarCrate(path.join(base, "gerado"));

  await escreverContrato(base, "demo.admin", "admin.sema");
  await writeFile(path.join(base, "sema.config.json"), JSON.stringify({
    origens: ["./contratos"],
    alvos: ["rs"],
    alvoPadrao: "rs",
    estruturaSaida: "modulos",
    diretoriosSaidaPorAlvo: { rs: "./compilado" },
  }), "utf8");
  const compilado = executarCli(base, ["compilar", "."]);
  assert.equal(compilado.status, 0, compilado.stderr);
  await confirmarCrate(path.join(base, "compilado", "demo", "health"));
  await confirmarCrate(path.join(base, "compilado", "demo", "admin"));

  const flat = executarCli(base, ["compilar", ".", "--alvo", "rust", "--estrutura", "flat", "--saida", "flat"]);
  assert.equal(flat.status, 0, flat.stderr);
  await confirmarCrate(path.join(base, "flat", "demo.health"));
  await confirmarCrate(path.join(base, "flat", "demo.admin"));

  const descoberta = executarCli(base, ["descobrir", "explicar", "generator.rust", "--json"]);
  assert.equal(descoberta.status, 0, descoberta.stderr);
  assert.match(descoberta.stdout, /sema compilar <contrato\.sema> --alvo rust/u);
});

test("testar e verificar executam Cargo em hierarquia com workspace pai e reportam contagem real", async (t) => {
  const base = await criarProjeto(t);
  await writeFile(path.join(base, "Cargo.toml"), "[workspace]\nmembers = []\n", "utf8");
  const contrato = await escreverContrato(base, "demo.health", "health.sema");
  const testado = executarCli(base, ["testar", contrato, "--alvo", "rs", "--estrutura", "modulos", "--saida", "teste Cargo"]);
  assert.equal(testado.status, 0, `${testado.stdout}\n${testado.stderr}`);
  assert.match(testado.stdout, /test result: ok\. 1 passed; 0 failed;/u);
  await confirmarCrate(path.join(base, "teste Cargo", "demo", "health"));

  const verificado = executarCli(base, ["verificar", contrato, "--alvo", "rs", "--sem-cache", "--saida", "verificado", "--json"]);
  assert.equal(verificado.status, 0, `${verificado.stdout}\n${verificado.stderr}`);
  const envelope = JSON.parse(verificado.stdout);
  assert.equal(envelope.schemaVersion, "sema.cli.result/v1");
  assert.equal(envelope.payload.sucesso, true);
  const [modulo] = envelope.payload.modulos;
  const [alvo] = modulo.alvos;
  assert.equal(alvo.alvo, "rust");
  assert.equal(alvo.quantidadeCasosDeclarados, 1);
  assert.equal(alvo.quantidadeTestes, 1);
  assert.equal(alvo.testesExecutados, true);
  assert.equal(alvo.origem, "executado");
  assert.match(modulo.saidaTestes[0].stdout, /test result: ok\. 1 passed; 0 failed;/u);
  await confirmarCrate(alvo.pastaSaida);
});

test("verificar distingue o smoke Rust dos casos declarados e o drift não o pontua", async (t) => {
  const base = await criarProjeto(t);
  const contrato = path.join(base, "contratos", "escopo.sema");
  await writeFile(contrato, `module demo.escopo {
  task health {
    input { ativo: Booleano required }
    output { aceito: Booleano }
    guarantees { aceito == verdadeiro }
  }
}
`, "utf8");
  await writeFile(path.join(base, "sema.config.json"), JSON.stringify({
    origens: ["./contratos"],
    alvos: ["rs"],
    alvoPadrao: "rs",
  }), "utf8");

  const verificado = executarCli(base, ["verificar", contrato, "--sem-cache", "--saida", "verificado", "--json"]);
  assert.equal(verificado.status, 0, `${verificado.stdout}\n${verificado.stderr}`);
  const [alvo] = JSON.parse(verificado.stdout).payload.modulos[0].alvos;
  assert.equal(alvo.alvo, "rust");
  assert.equal(alvo.quantidadeCasosDeclarados, 0);
  assert.equal(alvo.quantidadeTestes, 1);
  assert.equal(alvo.tipoEvidencia, "andaime_demonstrativo");
  assert.equal(alvo.implementacaoExternaExecutada, false);

  const repetido = executarCli(base, ["verificar", contrato, "--saida", "verificado", "--json"]);
  assert.equal(repetido.status, 0, repetido.stdout);
  const [emCache] = JSON.parse(repetido.stdout).payload.modulos[0].alvos;
  assert.equal(emCache.origem, "cache");
  assert.equal(emCache.testesExecutados, false);
  assert.equal(emCache.quantidadeCasosDeclarados, 0);

  const drift = executarCli(base, ["drift", contrato, "--cache", "fresh", "--json"]);
  const evidence = JSON.parse(drift.stdout).payload;
  assert.equal(evidence.tasks[0].evidenciaVerificacao ?? null, null);
});

test("verificar propaga falha executada de teste Rust no envelope sem trocar o alvo", async (t) => {
  const base = await criarProjeto(t);
  const contrato = await escreverContrato(base, "demo.falha", "falha.sema", false);
  const resultado = executarCli(base, ["verificar", contrato, "--alvo", "rust", "--sem-cache", "--saida", "saida", "--json"]);
  assert.notEqual(resultado.status, 0, resultado.stdout);
  assert.equal(resultado.stderr, "");
  const envelope = JSON.parse(resultado.stdout);
  assert.equal(envelope.kind, "DOMAIN_ERROR");
  assert.equal(envelope.payload.sucesso, false);
  const [modulo] = envelope.payload.modulos;
  const [alvo] = modulo.alvos;
  assert.equal(alvo.alvo, "rust");
  assert.equal(alvo.sucesso, false);
  assert.equal(alvo.quantidadeTestes, 1);
  assert.equal(alvo.testesExecutados, true);
  assert.match(modulo.saidaTestes[0].stdout, /test result: FAILED\. 0 passed; 1 failed;/u);
});

test("runner Rust rejeita saída verde do Cargo com todos os casos ignorados", async (t) => {
  const base = await criarProjeto(t);
  await mkdir(path.join(base, "src"));
  const manifesto = path.join(base, "Cargo.toml");
  await writeFile(manifesto, '[package]\nname = "ignorado"\nversion = "0.1.0"\nedition = "2021"\n');
  await writeFile(path.join(base, "src", "lib.rs"), "#[test]\n#[ignore]\nfn nao_executado() {}\n");

  const resultado = executarTestesCargo(manifesto, 1);
  assert.equal(resultado.codigoSaida, 1);
  assert.equal(resultado.quantidadeTestes, 0);
  assert.match(resultado.saidaPadrao, /test result: ok\. 0 passed; 0 failed; 1 ignored/u);
  assert.match(resultado.saidaErro, /Cargo executou 0 de 1/u);
});

test("verificar reporta Cargo ausente antes de gerar arquivos", async (t) => {
  const base = await criarProjeto(t);
  const contrato = await escreverContrato(base, "demo.health", "health.sema");
  const ambiente = { ...process.env, PATH: path.dirname(process.execPath), Path: path.dirname(process.execPath) };
  const resultado = executarCli(base, ["verificar", contrato, "--alvo", "rs", "--saida", "nao-criado", "--json"], ambiente);
  assert.equal(resultado.status, 1, resultado.stdout);
  const envelope = JSON.parse(resultado.stdout);
  assert.equal(envelope.kind, "DOMAIN_ERROR");
  assert.ok(envelope.payload.dependencias.faltando.some((item: { comando: string; nome: string }) =>
    item.comando === "verificar/rust" && item.nome === "cargo"));
  await assert.rejects(() => stat(path.join(base, "nao-criado")), { code: "ENOENT" });
});
