// SEMA-GOVERNED: sema.produto.geradores_nativos, sema.produto.geradores_codigo_governado
// Descrição: gera uma biblioteca Cargo autocontida e testes de contrato a partir do IR Sema.

import type { IrCampo, IrModulo, IrTask } from "@sema/nucleo";
import type { ArquivoGerado } from "@sema/padroes";
import { gerarCasosRust } from "./casos.js";
import { saidaDeterminada, verificacoes } from "./expressoes.js";
import { comentarioRust, nomeRust, textoRust, TiposRust } from "./tipos.js";

const RUNTIME = String.raw`
/// Valor JSON sem dependências de serialização.
#[derive(Debug, Clone, PartialEq)]
pub enum SemaJson {
    Nulo,
    Booleano(bool),
    Numero(f64),
    Texto(String),
    Lista(Vec<SemaJson>),
    Objeto(::std::collections::BTreeMap<String, SemaJson>),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SemaErro {
    Validacao(&'static str),
    Garantia(&'static str),
    ImplementacaoPendente(&'static str),
    Dominio { codigo: String, mensagem: String },
}

impl ::std::fmt::Display for SemaErro {
    fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result {
        match self {
            Self::Validacao(regra) => write!(f, "regra violada: {}", regra),
            Self::Garantia(garantia) => write!(f, "garantia violada: {}", garantia),
            Self::ImplementacaoPendente(task) => write!(f, "implemente a task {} em src/implementacao.rs", task),
            Self::Dominio { codigo, mensagem } => write!(f, "{}: {}", codigo, mensagem),
        }
    }
}

impl ::std::error::Error for SemaErro {}

#[derive(Debug, Clone, Copy)]
pub struct SemaCampo {
    pub nome: &'static str,
    pub tipo: &'static str,
    pub obrigatorio: bool,
    pub opcional: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct SemaTask {
    pub nome: &'static str,
    pub input: &'static [SemaCampo],
    pub output: &'static [SemaCampo],
    pub regras: &'static [&'static str],
    pub garantias: &'static [&'static str],
    pub efeitos: &'static [&'static str],
    pub erros: &'static [(&'static str, &'static str)],
    pub regras_de_dominio: &'static [&'static str],
    pub garantias_de_dominio: &'static [&'static str],
    pub escopos: &'static [&'static str],
    pub proibicoes: &'static [&'static str],
}

#[derive(Debug, Clone, Copy)]
pub struct SemaRota {
    pub nome: &'static str,
    pub metodo: &'static str,
    pub caminho: &'static str,
    pub task: &'static str,
    pub input: &'static [SemaCampo],
    pub output: &'static [SemaCampo],
}

#[derive(Debug, Clone, Copy)]
pub struct SemaSuperficie {
    pub tipo: &'static str,
    pub nome: &'static str,
    pub task: &'static str,
    pub input: &'static [SemaCampo],
    pub output: &'static [SemaCampo],
    pub efeitos: &'static [&'static str],
}
`.trim();

function cabecalho(modulo: IrModulo, prefixo: "//" | "#", descricao: string): string {
  return [
    prefixo + " SEMA-GOVERNED",
    prefixo + " Módulo: " + comentarioRust(modulo.nome),
    prefixo + " Consulte o contrato Sema do módulo, docs-impacto e drift antes de alterar código.",
    prefixo + " Descrição: " + descricao,
    "",
    "",
  ].join("\n");
}

function listaTextos(valores: string[]): string {
  return "&[" + valores.map(textoRust).join(", ") + "]";
}

function camposContrato(campos: IrCampo[]): string {
  return "&[" + campos.map((campo) =>
    "SemaCampo { nome: " + textoRust(campo.nome)
    + ", tipo: " + textoRust(campo.tipo)
    + ", obrigatorio: " + campo.modificadores.includes("required")
    + ", opcional: " + campo.opcional + " }").join(", ") + "]";
}

function arrayPublico<T>(nome: string, tipo: string, itens: T[], renderizar: (item: T) => string): string {
  const linhas = itens.map((item) => renderizar(item)).join(",\n");
  return "pub const " + nome + ": &[" + tipo + "] = &[\n" + (linhas ? linhas + ",\n" : "") + "];";
}

function gerarMetadados(modulo: IrModulo, tipos: TiposRust): string {
  return [
    "pub const SEMA_MODULO: &str = " + textoRust(modulo.nome) + ";",
    arrayPublico("SEMA_TASKS", "SemaTask", modulo.tasks, (task) => [
      "    SemaTask {",
      "        nome: " + textoRust(task.nome) + ",",
      "        input: " + camposContrato(task.input) + ",",
      "        output: " + camposContrato(task.output) + ",",
      "        regras: " + listaTextos(task.rules) + ",",
      "        garantias: " + listaTextos(task.guarantees) + ",",
      "        efeitos: " + listaTextos(task.effects) + ",",
      "        erros: &[" + Object.entries(task.errors).map(([codigo, mensagem]) =>
        "(" + textoRust(codigo) + ", " + textoRust(mensagem) + ")").join(", ") + "],",
      "        regras_de_dominio: " + listaTextos(verificacoes(task, tipos, false).pendentes) + ",",
      "        garantias_de_dominio: " + listaTextos(verificacoes(task, tipos, true).pendentes) + ",",
      "        escopos: " + listaTextos(task.authz.escopos) + ",",
      "        proibicoes: " + listaTextos(task.forbidden.regras) + ",",
      "    }",
    ].join("\n")),
    arrayPublico("SEMA_ROTAS", "SemaRota", modulo.routes, (rota) => [
      "    SemaRota {",
      "        nome: " + textoRust(rota.nome) + ",",
      "        metodo: " + textoRust(rota.metodo ?? "") + ",",
      "        caminho: " + textoRust(rota.caminho ?? "") + ",",
      "        task: " + textoRust(rota.task ?? "") + ",",
      "        input: " + camposContrato(rota.inputPublico) + ",",
      "        output: " + camposContrato(rota.outputPublico) + ",",
      "    }",
    ].join("\n")),
    arrayPublico("SEMA_SUPERFICIES", "SemaSuperficie", modulo.superficies, (item) => [
      "    SemaSuperficie {",
      "        tipo: " + textoRust(item.tipo) + ",",
      "        nome: " + textoRust(item.nome) + ",",
      "        task: " + textoRust(item.task ?? "") + ",",
      "        input: " + camposContrato(item.input) + ",",
      "        output: " + camposContrato(item.output) + ",",
      "        efeitos: " + listaTextos(item.effects.map((efeito) => efeito.textoOriginal)) + ",",
      "    }",
    ].join("\n")),
    ...modulo.interoperabilidades.map((item) =>
      "// Interop declarado: " + comentarioRust(item.origem + ":" + item.caminho)),
    ...modulo.states.map((item) => "// Estado declarado: " + comentarioRust(item.nome ?? "sem nome")),
    ...modulo.flows.map((item) => "// Fluxo declarado: " + comentarioRust(item.nome + " :: " + item.tasksReferenciadas.join(", "))),
  ].join("\n\n");
}

function taskRust(task: IrTask, tipos: TiposRust): string {
  const { nome, entrada, saida } = tipos.tarefas.get(task)!;
  const regras = verificacoes(task, tipos, false).linhas;
  const garantias = verificacoes(task, tipos, true).linhas;
  const sut = "executar_" + nome;
  return [
    tipos.struct(entrada, task.input),
    tipos.struct(saida, task.output),
    [
      "pub fn validar_" + nome + "(entrada: &" + entrada + ") -> Result<(), SemaErro> {",
      "    let _ = entrada;",
      ...regras,
      "    Ok(())",
      "}",
    ].join("\n"),
    [
      "pub fn verificar_garantias_" + nome + "(entrada: &" + entrada + ", saida: &" + saida + ") -> Result<(), SemaErro> {",
      "    let _ = (entrada, saida);",
      ...garantias,
      "    Ok(())",
      "}",
    ].join("\n"),
    [
      "/// Executa o adaptador local após as validações e verifica as garantias materializadas.",
      "pub fn " + sut + "(entrada: &" + entrada + ") -> Result<" + saida + ", SemaErro> {",
      "    " + sut + "_com(entrada, implementacao::" + nome + ")",
      "}",
    ].join("\n"),
    [
      "/// O adaptador atende aos efeitos, autorizações e condições de domínio listados no contrato.",
      "pub fn " + sut + "_com(",
      "    entrada: &" + entrada + ",",
      "    implementar: impl FnOnce(&" + entrada + ") -> Result<" + saida + ", SemaErro>,",
      ") -> Result<" + saida + ", SemaErro> {",
      "    validar_" + nome + "(entrada)?;",
      "    let saida = implementar(entrada)?;",
      "    verificar_garantias_" + nome + "(entrada, &saida)?;",
      "    Ok(saida)",
      "}",
    ].join("\n"),
  ].join("\n\n");
}

function tarefaTemImplementacaoPendente(task: IrTask, tipos: TiposRust): boolean {
  return task.effects.length > 0 || task.efeitosEstruturados.length > 0
    || task.auth.explicita || task.authz.explicita || task.audit.explicita || task.segredos.explicita
    || task.forbidden.regras.length > 0 || task.stateContract !== undefined
    || task.implementacoesExternas.length > 0
    || verificacoes(task, tipos, false).pendentes.length > 0 || verificacoes(task, tipos, true).pendentes.length > 0;
}

function gerarAdaptadores(modulo: IrModulo, tipos: TiposRust): string {
  const tarefas = modulo.tasks.map((task) => {
    const { nome, entrada, saida } = tipos.tarefas.get(task)!;
    const valores = tarefaTemImplementacaoPendente(task, tipos) ? undefined : saidaDeterminada(task, tipos);
    const corpo = valores
      ? ["    // Saída determinada integralmente pelas garantias do contrato.", "    Ok(" + saida + " {", ...valores, "    })"]
      : ["    // SEMA-UNENFORCED: preencha o adaptador com a implementação da aplicação.",
        "    Err(SemaErro::ImplementacaoPendente(" + textoRust(task.nome) + "))"];
    return [
      ...task.implementacoesExternas.map((item) => "// Implementação declarada: " + comentarioRust(item.origem + ":" + item.caminho)),
      "pub(crate) fn " + nome + "(entrada: &" + entrada + ") -> Result<" + saida + ", SemaErro> {",
      "    let _ = entrada;",
      ...corpo,
      "}",
    ].join("\n");
  });
  return tarefas.length ? "use super::*;\n\n" + tarefas.join("\n\n") + "\n" : "// O módulo não declara tasks.\n";
}

export function gerarRust(modulo: IrModulo): ArquivoGerado[] {
  const tipos = new TiposRust(modulo);
  const crate = "sema_" + nomeRust(modulo.nome);
  const tarefas = modulo.tasks.map((task) => taskRust(task, tipos));
  const adaptadores = gerarAdaptadores(modulo, tipos);
  const metadados = gerarMetadados(modulo, tipos);
  const casos = gerarCasosRust(modulo, tipos, crate);
  const biblioteca = [
    "mod implementacao;",
    RUNTIME,
    ...tipos.declaracoes(),
    metadados,
    ...tarefas,
    "",
  ].join("\n\n");
  return [
    {
      caminhoRelativo: "Cargo.toml",
      conteudo: cabecalho(modulo, "#", "Projeto Cargo independente. Execute cargo test --offline nesta pasta.")
        + "[package]\nname = " + textoRust(crate) + "\nversion = \"0.1.0\"\nedition = \"2021\"\n\n[workspace]\n",
    },
    {
      caminhoRelativo: "src/lib.rs",
      conteudo: cabecalho(modulo, "//", "Tipos, regras, garantias e metadados do contrato.") + biblioteca,
    },
    {
      caminhoRelativo: "src/implementacao.rs",
      conteudo: cabecalho(modulo, "//", "Ponto de adaptação para a implementação das tasks.") + adaptadores,
    },
    {
      caminhoRelativo: "tests/contrato.rs",
      conteudo: cabecalho(modulo, "//", "Casos do contrato executados pelo cargo test.") + casos,
    },
  ];
}
