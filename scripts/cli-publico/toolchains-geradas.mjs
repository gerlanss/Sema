// SEMA-GOVERNED: sema.produto.geradores_nativos, sema.produto.fronteira_repositorios
// Consulte contratos/sema/geradores_nativos.sema antes de editar.
// Descricao: prova geracao governada e runners locais das toolchains distribuidas no pacote instalado.
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

async function listarArquivosRecursivos(pasta) {
  const saida = [];
  for (const entrada of await readdir(pasta, { withFileTypes: true })) {
    const caminho = path.join(pasta, entrada.name);
    if (entrada.isDirectory()) {
      saida.push(...await listarArquivosRecursivos(caminho));
    } else if (entrada.isFile()) {
      saida.push(caminho);
    }
  }
  return saida;
}

export async function validarGeradoresInstalados({
  semaBin,
  basePacote,
  sandbox,
  executarComSaida,
}) {
  const contrato = path.join(basePacote, "exemplos", "calculadora.sema");
  const contratoRust = path.join(sandbox, "rust-runtime.sema");
  await writeFile(contratoRust, [
    "module runtime.rust {",
    '  docs { resumo: "Proves that the installed CLI generates and tests Rust with Cargo." }',
    "  task health {",
    "    input { ativo: Booleano required }",
    "    output { aceito: Booleano }",
    "    guarantees { aceito == verdadeiro }",
    '    tests { caso "health" { given { ativo: verdadeiro } expect { aceito: verdadeiro } } }',
    "  }",
    "}",
  ].join("\n"), "utf8");
  const alvos = [
    { alvo: "typescript", argumento: "typescript" },
    { alvo: "php", argumento: "php" },
    { alvo: "dotnet", argumento: "cs" },
    { alvo: "cpp", argumento: "c++" },
    { alvo: "rust", argumento: "rs" },
  ];
  for (const { alvo, argumento } of alvos) {
    const entrada = alvo === "rust" ? contratoRust : contrato;
    const saida = path.join(sandbox, `gerado-${alvo}`);
    executarComSaida(
      process.execPath,
      [semaBin, "compilar", entrada, "--alvo", argumento, "--saida", saida, "--estrutura", "modulos"],
      sandbox,
    );
    const arquivos = await listarArquivosRecursivos(saida);
    const extensao = { typescript: ".ts", php: ".php", dotnet: ".cs", cpp: ".cpp", rust: ".rs" }[alvo];
    const gerados = arquivos.filter((arquivo) => arquivo.endsWith(extensao));
    if (gerados.length === 0) {
      throw new Error(`The installed CLI did not generate any ${extensao} file for ${alvo}.`);
    }
    const governado = await Promise.all(gerados.map((arquivo) => readFile(arquivo, "utf8")));
    if (!governado.some((conteudo) => conteudo.includes("SEMA-GOVERNED"))) {
      throw new Error(`The installed ${alvo} generator omitted the SEMA-GOVERNED marker.`);
    }

    if (alvo === "php") {
      const testePhp = gerados.find((arquivo) => /^test_.*\.php$/i.test(path.basename(arquivo)));
      if (!testePhp) {
        throw new Error("The installed PHP generator did not emit its executable test artifact.");
      }
      executarComSaida("php", [testePhp], path.dirname(testePhp));
    }

    if (alvo === "dotnet" || alvo === "cpp" || alvo === "rust") {
      const saidaTeste = path.join(sandbox, `testado-${alvo}`);
      executarComSaida(
        process.execPath,
        [semaBin, "testar", entrada, "--alvo", argumento, "--saida", saidaTeste, "--estrutura", "modulos"],
        sandbox,
      );
    }
  }
}
