// SEMA-GOVERNED: sema.produto.geradores_nativos
// Descrição: cobre tipos e asserções Rust gerados e a execução real de casos pelo Cargo.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { compilarCodigo, temErros } from "@sema/nucleo";
import { gerarRust } from "../../pacotes/gerador-rust/src/index.js";

const CONTRATO = `module demo.validacao {
  enum Estado {
    PRONTO
    PENDENTE
  }

  type Detalhe {
    quantidade: Inteiro
  }

  entity Item {
    fields {
      nome: Texto
      anterior: Item?
      detalhe: Detalhe?
      estado: Estado
      conteudo: Texto | Inteiro
      tags: Lista<Texto>
      indice: Mapa<Texto, Inteiro>
    }
  }

  task validar_item {
    input {
      original: Item required
      tamanho: Inteiro required
    }
    output {
      aceito: Booleano
    }
    rules {
      tamanho > 0
    }
    guarantees {
      aceito == verdadeiro
    }
    tests {
      caso "valida um item com tipo composto" {
        given {
          original {
            nome: "café"
            detalhe { quantidade: 2 }
            estado: PRONTO
            conteudo: 42
            tags: ["a,b", "c"]
            indice: { primeiro: 1 }
          }
          tamanho: 2
        }
        expect {
          aceito: verdadeiro
        }
      }
      caso "rejeita tamanho inválido" {
        given {
          original {
            nome: "x"
            estado: PENDENTE
            conteudo: "a"
            tags: []
            indice: {}
          }
          tamanho: 0
        }
        expect { sucesso: falso }
      }
    }
  }
}
`;

const CONTRATO_DOMINIO = `module demo.dominio {
  task buscar {
    input { id: Id required }
    output { nome: Texto }
    effects { consulta Cliente por id }
    guarantees { nome deve_ser preenchido }
    error { ausente: "Cliente ausente." }
    tests {
      caso "relata ausência" {
        given { id: "ausente" }
        expect { sucesso: falso }
        error { tipo: "ausente" }
      }
    }
  }
}
`;

function gerar(codigo: string) {
  const resultado = compilarCodigo(codigo, "contratos/rust.sema");
  assert.equal(temErros(resultado.diagnosticos), false, JSON.stringify(resultado.diagnosticos));
  assert.ok(resultado.ir);
  return gerarRust(resultado.ir);
}

async function gravarProjeto(t: TestContext, arquivos: ReturnType<typeof gerar>): Promise<string> {
  const raiz = path.resolve(".tmp");
  await mkdir(raiz, { recursive: true });
  const pasta = await mkdtemp(path.join(raiz, "gerador-rust-"));
  t.after(() => rm(pasta, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 }));
  for (const arquivo of arquivos) {
    const destino = path.join(pasta, arquivo.caminhoRelativo);
    await mkdir(path.dirname(destino), { recursive: true });
    await writeFile(destino, arquivo.conteudo, "utf8");
  }
  return pasta;
}

function cargo(pasta: string) {
  const execucao = spawnSync("cargo", ["test", "--offline"], {
    cwd: pasta,
    encoding: "utf8",
    windowsHide: true,
    timeout: 120_000,
  });
  assert.ifError(execucao.error);
  return { status: execucao.status, log: execucao.stdout + execucao.stderr };
}

test("gerador Rust produz tipos compostos e executa regras e asserções derivadas", async (t) => {
  const arquivos = gerar(CONTRATO);
  assert.deepEqual(arquivos, gerar(CONTRATO));
  assert.deepEqual(arquivos.map((item) => item.caminhoRelativo),
    ["Cargo.toml", "src/lib.rs", "src/implementacao.rs", "tests/contrato.rs"]);
  assert.ok(arquivos.every((item) => item.conteudo.includes("SEMA-GOVERNED")));
  const biblioteca = arquivos[1]!.conteudo;
  assert.match(biblioteca, /pub anterior: Option<Box<Item>>/u);
  assert.match(biblioteca, /pub enum Estado/u);
  assert.match(biblioteca, /pub conteudo: SemaUniao\d+/u);
  assert.match(biblioteca, /pub indice: ::std::collections::BTreeMap<String, i64>/u);
  assert.equal(arquivos[3]!.conteudo.match(/\/\/ SEMA-TEST:/gu)?.length, 2);

  const executado = cargo(await gravarProjeto(t, arquivos));
  assert.equal(executado.status, 0, executado.log);
  assert.match(executado.log, /2 passed; 0 failed/u);
});

test("erro declarado observa a implementação e uma pendência não satisfaz o caso", async (t) => {
  const pasta = await gravarProjeto(t, gerar(CONTRATO_DOMINIO));
  const pendente = cargo(pasta);
  assert.notEqual(pendente.status, 0, pendente.log);
  assert.match(pendente.log, /esperava erro de domínio, recebeu ImplementacaoPendente/u);

  await writeFile(path.join(pasta, "src", "implementacao.rs"), `use super::*;
pub(crate) fn buscar(entrada: &BuscarEntrada) -> Result<BuscarSaida, SemaErro> {
    if entrada.id == "ausente" {
        return Err(SemaErro::Dominio { codigo: "ausente".into(), mensagem: "Cliente ausente.".into() });
    }
    Ok(BuscarSaida { nome: String::new() })
}
`, "utf8");
  await writeFile(path.join(pasta, "tests", "garantia.rs"), `use sema_demo_dominio::*;
#[test]
fn garante_saida_preenchida() {
    let erro = executar_buscar(&BuscarEntrada { id: "outro".into() }).unwrap_err();
    assert!(matches!(erro, SemaErro::Garantia(_)));
}
`, "utf8");
  const executado = cargo(pasta);
  assert.equal(executado.status, 0, executado.log);
  assert.match(executado.log, /caso_buscar_1 \.\.\. ok/u);
  assert.match(executado.log, /garante_saida_preenchida \.\.\. ok/u);
});
