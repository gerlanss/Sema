// SEMA-GOVERNED: sema.produto.orcamento_semantico.validacao, sema.produto.governanca_ia.contexto.drift_pack
// Descrição: prova preservação de SQL histórico, vínculos e orientação no fluxo real da CLI.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";

const cli = path.resolve(process.env.SEMA_TEST_CLI ?? "pacotes/cli/dist/bin.js");
const migration = "prisma/migrations/20260506003000_init/migration.sql";
const flatMigration = "database/migrations/20260506003000_init.sql";
const sql = "-- SEMA-GOVERNED: app.lista\r\n" + "-- histórico que não deve ser reformatado\r\n".repeat(2100)
  + "CREATE TABLE itens (id INTEGER);\r\n";
const contract = (symbol = "adicionar", extraFile = "") => `module app.lista {
  vinculos {
    arquivo: "${migration}"
    arquivo: "${flatMigration}"
    ${extraFile ? `arquivo: "${extraFile}"` : ""}
  }
  task adicionar {
    input { nome: Texto required }
    output { nome: Texto }
    guarantees { nome existe }
    impl { js: logic.${symbol} }
    vinculos { arquivo: "src/logic.js" simbolo: logic.${symbol} }
  }
}`;
function run(base: string, args: string[]) {
  const result = spawnSync(process.execPath, [cli, ...args, "--json"], {
    cwd: base, encoding: "utf8", timeout: 60000,
  });
  assert.equal(result.stderr, "", result.stderr);
  assert.equal(result.error, undefined);
  return { code: result.status, json: JSON.parse(result.stdout) };
}
async function fixture() {
  const base = await mkdtemp(path.join(os.tmpdir(), "sema-migration-history-"));
  for (const directory of ["contratos", "src", path.dirname(migration), path.dirname(flatMigration)]) {
    await mkdir(path.join(base, directory), { recursive: true });
  }
  await writeFile(path.join(base, "sema.config.json"), JSON.stringify({
    origens: ["contratos"], diretoriosCodigo: ["src", "prisma", "database"], modoEstrito: true,
  }));
  await writeFile(path.join(base, "contratos/lista.sema"), contract());
  await writeFile(path.join(base, "src/logic.js"), "// SEMA-GOVERNED: app.lista\n// Descrição: lógica de teste para itens.\nfunction adicionar(nome) { return nome; }\n");
  await writeFile(path.join(base, migration), sql);
  await writeFile(path.join(base, flatMigration), "CREATE TABLE historico (id INTEGER);\n");
  await writeFile(path.join(base, "README.md"), "# App de teste\nAplicação local para validar contratos e preservar seu histórico SQL. Execute a CLI na raiz, confira o drift e mantenha os vínculos declarados. O teste usa SQL descartável, sem conexão com banco. Para desfazer o teste, remova apenas sua pasta temporária. Não altere migrações de uma aplicação real.\n");
  assert.equal(run(base, ["sync-codex"]).code, 0);
  return base;
}

test("Prisma e SQL datado: drift, docs e retomada preservam bytes e vínculos", async () => {
  const base = await fixture();
  try {
    const original = await readFile(path.join(base, migration));
    const beforeContract = await readFile(path.join(base, "contratos/lista.sema"));
    const full = run(base, ["drift", "contratos/lista.sema", "--cache", "fresh"]);
    assert.equal(full.code, 0, JSON.stringify(full.json));
    const p = full.json.payload;
    assert.equal(p.status.success, true);
    assert.equal(p.counts.brokenLinks, 0);
    assert.ok(p.vinculos_validos.some((v: any) => v.valor === migration));
    assert.ok(p.vinculos_validos.some((v: any) => v.valor === flatMigration));
    assert.equal(p.diagnosticos.some((d: any) => /monolitico|sem_cabecalho/.test(d.tipo)), false);
    const history = p.resumo_operacional.migracoesHistoricas;
    assert.deepEqual(history.arquivos, [flatMigration, migration]);
    assert.equal(history.aplicacao, "nao_verificada");
    assert.equal(history.checksum, "nao_verificado");
    assert.match(history.orientacao, /apague vínculo só para passar/);
    assert.ok(p.tasks.every((t: any) => !t.arquivosProvaveisEditar.some((f: string) => f.replace(/\\/g, "/").endsWith(migration))));
    assert.ok(!p.resumo_operacional.oQueTocar.some((f: string) => f.replace(/\\/g, "/").endsWith(migration)));
    for (const mode of ["fresh", "cache", "none"]) {
      const compact = run(base, ["drift", "contratos/lista.sema", "--cache", mode, "--pacote"]);
      assert.equal(compact.code, 0, JSON.stringify(compact.json));
      assert.deepEqual(compact.json.payload.counts, p.counts);
      assert.deepEqual(compact.json.payload.status, p.status);
      assert.deepEqual(compact.json.payload.guidance.historicalMigrations, history);
      assert.ok(!compact.json.payload.guidance.touchFirst.some((f: string) => f.replace(/\\/g, "/").endsWith(migration)));
    }
    const impact = run(base, ["impacto", "contratos/lista.sema", "--alvo", "itens", "--mudanca", "renomear itens para registros"]);
    assert.equal(impact.code, 0, JSON.stringify(impact.json));
    assert.ok(impact.json.payload.arquivos.some((f: any) => f.arquivo.replace(/\\/g, "/").endsWith(migration) && f.preservarHistorico));
    assert.ok(impact.json.payload.ordemOperacional.some((s: string) => s.includes("apague vínculo só para passar")));
    const rename = run(base, ["renomear-semantico", "contratos/lista.sema", "--de", "itens", "--para", "registros"]);
    assert.equal(rename.code, 0, JSON.stringify(rename.json));
    assert.ok(rename.json.payload.sugestoes.length > 0);
    assert.ok(rename.json.payload.sugestoes.every((s: any) => !s.arquivo.replace(/\\/g, "/").endsWith(migration)));
    // Include the historical target explicitly: this reproduced the old closure header failure.
    const docs = run(base, ["docs-impacto", "--intencao", "Conferir histórico do contrato", "--arquivo", "contratos/lista.sema", "--arquivo", migration]);
    assert.equal(docs.code, 0, JSON.stringify(docs.json));
    const scope = docs.json.payload;
    const blocked = run(base, ["finalizar-mudanca", "--mudanca-id", scope.mudancaId]);
    assert.equal(blocked.code, 1);
    assert.equal(blocked.json.payload.sucesso, false);
    assert.equal(run(base, ["validar", "contratos/lista.sema"]).code, 0);
    for (const doc of scope.leituraObrigatoria) await readFile(path.join(base, doc.relativo), "utf8");
    const closure = run(base, scope.proximasChamadas.finalizar.filter((s: string) => s !== "--json"));
    assert.equal(closure.code, 0, JSON.stringify(closure.json));
    assert.equal(closure.json.payload.sucesso, true);
    const resume = run(base, ["sessao", "--mudanca-id", scope.mudancaId, "--janela-contexto", "32768"]);
    assert.equal(resume.code, 0, JSON.stringify(resume.json));
    assert.deepEqual(await readFile(path.join(base, migration)), original);
    assert.deepEqual(await readFile(path.join(base, "contratos/lista.sema")), beforeContract);
    const boot = await readFile(path.join(base, "SEMA_BOOT.md"), "utf8");
    assert.match(boot, /não acrescente cabeçalho/);
    assert.match(boot, /apague vínculo só para passar/);
    const help = run(base, ["ajuda-ia"]);
    assert.match(JSON.stringify(help.json.payload), /Migrações históricas|Historical migration/i);
    const workflow = await readFile(path.join(base, "docs/ai-workflow.md"), "utf8");
    assert.match(workflow, /remove a binding just to pass/);
  } finally { await rm(base, { recursive: true, force: true }); }
});

test("preservar histórico não oculta arquivo ausente, símbolo quebrado ou SQL comum sem cabeçalho", async () => {
  const base = await fixture();
  try {
    await rm(path.join(base, migration));
    let result = run(base, ["drift", "contratos/lista.sema", "--cache", "fresh", "--pacote"]);
    assert.equal(result.code, 1);
    assert.equal(result.json.payload.status.success, false);
    assert.ok(result.json.payload.counts.brokenLinks > 0);
    await writeFile(path.join(base, migration), sql);
    await writeFile(path.join(base, "contratos/lista.sema"), contract("ausente"));
    result = run(base, ["drift", "contratos/lista.sema", "--cache", "fresh", "--pacote"]);
    assert.equal(result.code, 1);
    assert.ok(result.json.payload.counts.brokenImplementations > 0);
    await writeFile(path.join(base, "src/schema.sql"), "CREATE TABLE atual (id INTEGER);");
    await writeFile(path.join(base, "contratos/lista.sema"), contract("adicionar", "src/schema.sql"));
    result = run(base, ["drift", "contratos/lista.sema", "--cache", "fresh", "--pacote"]);
    assert.equal(result.code, 1);
    assert.ok(result.json.payload.blockers.diagnostics.some((d: any) => d.tipo === "codigo_governado_sem_cabecalho" && d.arquivo === "src/schema.sql"));
  } finally { await rm(base, { recursive: true, force: true }); }
});
