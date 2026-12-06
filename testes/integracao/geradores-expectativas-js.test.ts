// SEMA-GOVERNED: sema.produto.geradores_codigo_governado
// Contrato: contratos/sema/geradores_codigo_governado.sema
// Descrição: prova que testes gerados JS e TS falham diante de resultados incorretos.

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { compilarCodigo, temErros } from "@sema/nucleo";
import { gerarJavaScript } from "@sema/gerador-javascript";
import { gerarTypeScript } from "@sema/gerador-typescript";

const contrato = `
module ensaio.asserts {
  type Registro {
    fields {
      codigo: Texto
      quantidade: Inteiro
    }
  }

  task exportar {
    input {
      sku: Texto required
    }
    output {
      linha: Texto
      registro: Registro
      pronto: Booleano
      codigos: Texto[]
    }
    guarantees {
      linha existe
    }
    tests {
      caso "linha observável" {
        given { sku: SKU42 }
        expect {
          sucesso: verdadeiro
          linha: SKU42
          linha deve_ser serializada_em_csv
          pronto: verdadeiro
          codigos: [001, SKU42]
          registro {
            codigo: 001
            quantidade: 2
          }
        }
      }
    }
  }
}
`;

for (const [extensao, gerar] of [["js", gerarJavaScript], ["ts", gerarTypeScript]] as const) {
  test(`gerador ${extensao}: o artefato padrão falha, a saída correta passa e divergências por campo falham`, async () => {
    const compilacao = compilarCodigo(contrato, "ensaio.sema");
    assert.equal(temErros(compilacao.diagnosticos), false);
    assert.ok(compilacao.ir);
    assert.deepEqual(compilacao.ir.tasks[0]?.tests[0]?.expect.linhas, ["linha deve_ser serializada_em_csv"]);
    const base = await mkdtemp(path.join(os.tmpdir(), `sema-expectativas-${extensao}-`));
    try {
      await writeFile(path.join(base, "package.json"), '{"type":"module"}');
      for (const arquivo of gerar(compilacao.ir)) {
        await writeFile(path.join(base, arquivo.caminhoRelativo), arquivo.conteudo);
      }
      const { NODE_TEST_CONTEXT: _contextoPai, ...env } = process.env;
      const executar = () => spawnSync(process.execPath, [
        ...(extensao === "ts" ? ["--import", "tsx"] : []),
        "--test", path.join(base, `ensaio_asserts.test.${extensao}`),
      ], { encoding: "utf8", timeout: 20_000, env });
      const checarFalha = (campo: string) => {
        const execucao = executar();
        const saida = execucao.stdout + execucao.stderr;
        assert.equal(execucao.status, 1, saida);
        assert.ok(saida.includes(`Expectativa divergente: ${campo}`), saida);
      };

      checarFalha("linha");
      const implementacao = path.join(base, `ensaio_asserts.${extensao}`);
      const resultadoValido = { linha: "SKU42", pronto: true, codigos: ["001", "SKU42"], registro: { codigo: "001", quantidade: 2, extra: "não observado" } };
      const substituirSaida = async (saida: unknown) => writeFile(implementacao, `export async function executar_exportar() { return ${JSON.stringify(saida)}; }\n`);

      await substituirSaida(resultadoValido);
      const execucaoValida = executar();
      assert.equal(execucaoValida.status, 0, execucaoValida.stdout + execucaoValida.stderr);

      await substituirSaida({ ...resultadoValido, pronto: false });
      checarFalha("pronto");
      await substituirSaida({ ...resultadoValido, codigos: ["SKU42", "001"] });
      checarFalha("codigos");
      await substituirSaida({ ...resultadoValido, registro: { ...resultadoValido.registro, codigo: 1 } });
      checarFalha("registro.codigo");
      await substituirSaida({ ...resultadoValido, registro: null });
      checarFalha("registro.codigo");
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
}
