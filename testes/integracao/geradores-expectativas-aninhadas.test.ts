// SEMA-GOVERNED: sema.produto.geradores_codigo_governado
// Contrato: contratos/sema/geradores_codigo_governado.sema
// Descrição: confirma que o código de teste gerado observa valores aninhados reais.
import test from "node:test";
import assert from "node:assert/strict";
import { compilarCodigo, temErros } from "@sema/nucleo";
import { gerarLua } from "@sema/gerador-lua";
import { gerarPhp } from "@sema/gerador-php";
import { gerarCpp } from "@sema/gerador-cpp";
import { gerarDotNet } from "@sema/gerador-dotnet";
import { camposExpect } from "@sema/padroes";

const contrato = `
module ensaio.muta {
  type Registro {
    fields {
      quantidade: Inteiro
    }
  }
  task exportar {
    input {
      qtd: Inteiro required
    }
    output {
      linha: Texto
      registro: Registro
    }
    guarantees {
      linha existe
    }
    tests {
      caso "quantidade observável" {
        given {
          qtd: 2
        }
        expect {
          linha: "SKU42;2"
          registro {
            quantidade: 2
          }
        }
      }
    }
  }
}
`;

test("expect preserva o caminho e o literal declarado", () => {
  const resultado = compilarCodigo(contrato, "ensaio.sema");
  assert.equal(temErros(resultado.diagnosticos), false);
  const caso = resultado.ir?.tasks[0]?.tests[0];
  assert.ok(caso);
  assert.deepEqual(camposExpect(caso.expect).map(({ caminho }) => caminho), [
    ["linha"], ["registro", "quantidade"],
  ]);
});

const alvos = [
  ["lua", gerarLua, /sema_assert_expect\(saida, \{"registro", "quantidade"\}, 2\)/u],
  ["php", gerarPhp, /sema_assert_expect\(\$resultado, \['registro', 'quantidade'\], 2\);/u],
  ["cpp", gerarCpp, /assert_sema\(resultado\.registro\.quantidade == 2, "Saída inesperada para registro\.quantidade"\);/u],
  ["dotnet", gerarDotNet, /SemaAssert\.Equal\(2, output\.Registro\.Quantidade, "Saída inesperada para registro\.quantidade\."\);/u],
] as const;

for (const [alvo, gerar, assertiva] of alvos) {
  test(`gerador ${alvo} materializa expect aninhado no teste, não só no comentário`, () => {
    const compilacao = compilarCodigo(contrato, "ensaio.sema");
    assert.equal(temErros(compilacao.diagnosticos), false);
    assert.ok(compilacao.ir);
    const artefato = gerar(compilacao.ir).find(({ conteudo }) => assertiva.test(conteudo));
    assert.ok(artefato, "o teste gerado precisa conferir o valor 2 de registro.quantidade");
  });
}
