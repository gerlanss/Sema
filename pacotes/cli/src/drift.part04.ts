// SEMA-GOVERNED: sema.produto.governanca_ia.drift
// Descricao: compartilha primitivas de indexacao e leitura do drift entre linguagens.

import { AsyncLocalStorage } from "node:async_hooks";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import ts from "typescript";
import type {
  EngineBanco,
  IrBancoDados,
  IrFlow,
  IrModulo,
  IrRecursoPersistencia,
  IrRoute,
  IrSuperficie,
  IrTask,
  IrVinculo,
  NivelConfiancaSemantica,
  NivelRiscoSemantico,
  TipoRecursoPersistencia,
} from "@sema/nucleo";
import type { ContextoProjetoCarregado } from "./projeto.js";
import type { FonteLegado } from "./tipos.js";
import { coletarSuperficiesAngularStandaloneConsumer } from "./angular-consumer-standalone.js";
import { extrairSimbolosCpp } from "./cpp-symbols.js";
import { extrairRotasDotnet, extrairSimbolosDotnet } from "./dotnet-http.js";
import { extrairRotasGo, extrairSimbolosGo } from "./go-http.js";
import { extrairRotasJava, extrairSimbolosJava } from "./java-http.js";
import { extrairSimbolosLua } from "./lua-symbols.js";
import { contarIndentacaoPython, extrairRotasFlaskDecoradas, normalizarCaminhoFlask } from "./python-http.js";
import { extrairRotasRust, extrairSimbolosRust } from "./rust-http.js";
import { extrairRotasTypeScriptHttp } from "./typescript-http.js";
import { arquivoEhMigracaoHistoricaImutavel, emitirDiagnosticosArquivosOrcamento, ORIENTACAO_MIGRACOES_HISTORICAS } from "./driftOrcamento.js";

import { ResultadoDrift, SimboloResolvido, diretoriosIgnoradosAtivos } from "./drift.part01.js";
import type { OrigemCodigoDrift } from "./drift.part01.js";
import { escolherArquivoPorVinculo, escolherSimboloPorVinculo } from "./drift.part03.js";
import { avaliarPontuacaoSemantica, resolverPoliticaPontuacaoSemantica, type PoliticaPontuacaoSemantica } from "./driftScore.js";

export type EventoLeituraCompartilhadaDrift = "extractor.run" | "ast.create";

export interface AdaptadorLeituraCompartilhadaDrift {
  listarPorRaiz(
    raiz: string,
    extensoes: readonly string[],
  ): readonly string[] | Promise<readonly string[]>;
  lerTexto(arquivo: string): Promise<string>;
  emitir?(tipo: EventoLeituraCompartilhadaDrift, arquivo?: string): void;
}

export function chaveCaminhoCanonicoDrift(caminho: string): string {
  const resolvido = path.resolve(caminho);
  return process.platform === "win32" ? resolvido.toLowerCase() : resolvido;
}

function caminhoEstaDentroDaRaizDrift(raiz: string, candidato: string): boolean {
  const relativo = path.relative(path.resolve(raiz), path.resolve(candidato));
  return relativo === "" || (!relativo.startsWith("..") && !path.isAbsolute(relativo));
}

const contextoRaizesSobrepostasDrift = new AsyncLocalStorage<ReadonlyMap<string, readonly string[]>>();

export function deduplicarRaizesSobrepostasDrift(diretorios: readonly string[]): string[] {
  const unicas = new Map<string, string>();
  for (const diretorio of diretorios) {
    const chave = chaveCaminhoCanonicoDrift(diretorio);
    if (!unicas.has(chave)) {
      unicas.set(chave, diretorio);
    }
  }
  const candidatas = [...unicas.values()];
  const raizesFisicas = candidatas.filter((candidata, indice) => !candidatas.some((outra, outroIndice) =>
    indice !== outroIndice
    && chaveCaminhoCanonicoDrift(candidata) !== chaveCaminhoCanonicoDrift(outra)
    && caminhoEstaDentroDaRaizDrift(outra, candidata)));
  const aliasesPorRaiz = new Map<string, readonly string[]>();
  for (const raizFisica of raizesFisicas) {
    aliasesPorRaiz.set(
      chaveCaminhoCanonicoDrift(raizFisica),
      candidatas.filter((candidata) =>
        chaveCaminhoCanonicoDrift(candidata) !== chaveCaminhoCanonicoDrift(raizFisica)
        && caminhoEstaDentroDaRaizDrift(raizFisica, candidata)),
    );
  }
  contextoRaizesSobrepostasDrift.enterWith(aliasesPorRaiz);
  return raizesFisicas;
}

export function encontrarCandidatosFisicosImplementacaoDrift(
  simbolos: readonly SimboloResolvido[],
  origem: OrigemCodigoDrift,
  caminhoDeclarado: string,
): SimboloResolvido[] {
  const caminhoNormalizado = caminhoDeclarado.trim().toLowerCase();
  if (!caminhoNormalizado) {
    return [];
  }
  const mesmaFamilia = (candidato: SimboloResolvido): boolean => candidato.origem === origem
    || ((origem === "ts" || origem === "js") && (candidato.origem === "ts" || candidato.origem === "js"));
  const porArquivo = new Map<string, SimboloResolvido>();

  for (const candidato of simbolos) {
    const caminhoCandidato = candidato.caminho.toLowerCase();
    if (!mesmaFamilia(candidato)
      || (caminhoCandidato !== caminhoNormalizado && !caminhoCandidato.endsWith(`.${caminhoNormalizado}`))) {
      continue;
    }
    const chaveArquivo = chaveCaminhoCanonicoDrift(candidato.arquivo);
    const anterior = porArquivo.get(chaveArquivo);
    const candidatoExato = caminhoCandidato === caminhoNormalizado;
    const anteriorExato = anterior?.caminho.toLowerCase() === caminhoNormalizado;
    if (!anterior
      || (candidatoExato && !anteriorExato)
      || (candidatoExato === anteriorExato
        && (candidato.caminho.length < anterior.caminho.length
          || (candidato.caminho.length === anterior.caminho.length
            && candidato.caminho.localeCompare(anterior.caminho, "pt-BR") < 0)))) {
      porArquivo.set(chaveArquivo, candidato);
    }
  }

  return [...porArquivo.values()].sort((a, b) =>
    a.arquivo.localeCompare(b.arquivo, "pt-BR")
    || a.caminho.localeCompare(b.caminho, "pt-BR"));
}

export function resolverArquivoOuSimboloAncora(
  vinculos: IrVinculo[],
  simbolos: SimboloResolvido[],
  mapaImpl: Map<string, SimboloResolvido>,
  arquivos: string[],
): { arquivo?: string; simbolo?: string; confianca: NivelConfiancaSemantica } | undefined {
  for (const vinculo of vinculos) {
    if (vinculo.simbolo) {
      const resolucaoSimbolo = escolherSimboloPorVinculo(simbolos, mapaImpl, vinculo.simbolo);
      if (resolucaoSimbolo.status !== "nao_encontrado") {
        return {
          arquivo: resolucaoSimbolo.simbolo?.arquivo,
          simbolo: resolucaoSimbolo.simbolo?.simbolo,
          confianca: resolucaoSimbolo.confianca,
        };
      }
    }

    if (vinculo.arquivo) {
      const resolucaoArquivo = escolherArquivoPorVinculo(arquivos, vinculo.arquivo);
      if (resolucaoArquivo.status !== "nao_encontrado") {
        return {
          arquivo: resolucaoArquivo.arquivo,
          confianca: resolucaoArquivo.confianca,
        };
      }
    }
  }

  return undefined;
}

export function encontrarAncoraSuperficie(
  ir: IrModulo,
  superficie: IrSuperficie,
  simbolos: SimboloResolvido[],
  mapaImpl: Map<string, SimboloResolvido>,
  arquivos: string[],
): { arquivo?: string; simbolo?: string; confianca: NivelConfiancaSemantica } | undefined {
  const ancoraDireta = resolverArquivoOuSimboloAncora(superficie.vinculos, simbolos, mapaImpl, arquivos);
  if (ancoraDireta) {
    return ancoraDireta;
  }

  for (const impl of superficie.implementacoesExternas) {
    const resolvido = mapaImpl.get(impl.caminho);
    if (resolvido) {
      return {
        arquivo: resolvido.arquivo,
        simbolo: resolvido.simbolo,
        confianca: "alta",
      };
    }
  }

  if (!superficie.task) {
    return undefined;
  }

  const taskAssociada = ir.tasks.find((task) => task.nome === superficie.task);
  if (!taskAssociada) {
    return undefined;
  }

  const ancoraTask = resolverArquivoOuSimboloAncora(taskAssociada.vinculos, simbolos, mapaImpl, arquivos);
  if (ancoraTask) {
    return ancoraTask;
  }

  for (const impl of taskAssociada.implementacoesExternas) {
    const resolvido = mapaImpl.get(impl.caminho);
    if (resolvido) {
      return {
        arquivo: resolvido.arquivo,
        simbolo: resolvido.simbolo,
        confianca: "alta",
      };
    }
  }

  return undefined;
}

export function calcularRiscoOperacional(task: IrTask): NivelRiscoSemantico {
  const dadosSensiveis = Boolean(
    task.dados.classificacaoPadrao && ["pii", "financeiro", "credencial", "segredo"].includes(task.dados.classificacaoPadrao)
    || task.dados.campos.some((campo) => ["pii", "financeiro", "credencial", "segredo"].includes(campo.classificacao))
  );
  const efeitoPrivilegiado = task.efeitosEstruturados.some((efeito) =>
    ["db.read", "db.write", "queue.publish", "queue.consume", "fs.read", "fs.write", "network.egress", "secret.read", "shell.exec"].includes(efeito.categoria)
    || ["alta", "critica"].includes(efeito.criticidade ?? ""),
  );
  if (
    task.execucao.criticidadeOperacional === "alta"
    || task.execucao.criticidadeOperacional === "critica"
    || dadosSensiveis
    || efeitoPrivilegiado
    || task.efeitosEstruturados.some((efeito) => efeito.categoria === "persistencia" || efeito.criticidade === "critica")
  ) {
    return "alto";
  }

  if (task.efeitosEstruturados.length > 0 || task.vinculos.length > 0 || task.errosDetalhados.length > 0) {
    return "medio";
  }

  return "baixo";
}

export function calcularConfiancaTask(
  task: IrTask,
  implsValidos: number,
  implsQuebrados: number,
  vinculosValidos: number,
  vinculosQuebrados: number,
): NivelConfiancaSemantica {
  if ((implsValidos > 0 || vinculosValidos > 0) && implsQuebrados === 0 && vinculosQuebrados === 0) {
    return "alta";
  }
  if (implsValidos > 0 || vinculosValidos > 0 || task.implementacoesExternas.length > 0 || task.vinculos.length > 0) {
    return "media";
  }
  return "baixa";
}

export interface EvidenciaVerificacaoDrift {
  sucesso: boolean;
  quantidadeTestes: number;
  alvo: string;
}

export async function carregarEvidenciaVerificacaoDrift(opcoes: {
  caminhoContrato: string;
  nomeModulo: string;
  alvo: string;
  framework: string;
  estrutura: string;
}): Promise<EvidenciaVerificacaoDrift | undefined> {
  const { readFile } = await import("node:fs/promises");
  const { calcularChaveVerificacao, carregarManifestoVerificacao } = await import("./verificacaoCache.js");
  const pacoteCli = (await import("../package.json", { with: { type: "json" } })).default;
  const conteudoContrato = await readFile(opcoes.caminhoContrato, "utf8").catch(() => "");
  if (!conteudoContrato) {
    return undefined;
  }
  const chave = calcularChaveVerificacao({
    versaoCli: pacoteCli.version,
    versaoNode: process.versions.node ?? "",
    modulo: opcoes.nomeModulo,
    alvo: opcoes.alvo,
    framework: opcoes.framework,
    estrutura: opcoes.estrutura,
    conteudoContrato,
  });
  const manifesto = await carregarManifestoVerificacao(chave);
  if (!manifesto || (manifesto.alvo === "rust" && !manifesto.quantidadeCasosDeclarados)) {
    return undefined;
  }
  return {
    sucesso: manifesto.sucesso,
    quantidadeTestes: manifesto.quantidadeTestes,
    alvo: manifesto.alvo,
  };
}

export function calcularScoreTask(
  task: IrTask,
  implsValidos: number,
  implsQuebrados: number,
  vinculosValidos: number,
  vinculosQuebrados: number,
  semImplementacao: boolean,
  evidenciaVerificada?: EvidenciaVerificacaoDrift,
): number {
  let score = 45;
  if (!semImplementacao && task.implementacoesExternas.length > 0) {
    score += 15;
  }
  score += Math.min(implsValidos * 10, 20);
  score -= Math.min(implsQuebrados * 20, 30);
  score += Math.min(vinculosValidos * 5, 15);
  score -= Math.min(vinculosQuebrados * 10, 20);
  if (task.guarantees.length > 0) {
    score += 5;
  }
  if (task.execucao.explicita) {
    score += 5;
  }
  if (evidenciaVerificada?.sucesso && evidenciaVerificada.quantidadeTestes > 0) {
    score += 8;
  }
  return Math.max(0, Math.min(100, score));
}

export function resumirLacunasTask(
  task: IrTask,
  semImplementacao: boolean,
  implsQuebrados: number,
  vinculosQuebrados: number,
  guardrails: {
    publica: boolean;
    sensivel: boolean;
    auth: boolean;
    authz: boolean;
    dados: boolean;
    audit: boolean;
    segredos: boolean;
    forbidden: boolean;
    dadosSensiveis: boolean;
    efeitoPrivilegiado: boolean;
    exigeSegredos: boolean;
  },
  evidenciaVerificada?: EvidenciaVerificacaoDrift,
): string[] {
  const lacunas: string[] = [];
  if (semImplementacao) {
    lacunas.push("sem_impl");
  }
  if (implsQuebrados > 0) {
    lacunas.push("impl_quebrado");
  }
  if (task.vinculos.length === 0) {
    lacunas.push("sem_vinculos");
  }
  if (vinculosQuebrados > 0) {
    lacunas.push("vinculo_quebrado");
  }
  if (!task.execucao.explicita) {
    lacunas.push("execucao_implicita");
  }
  if ((guardrails.publica || guardrails.sensivel) && !semImplementacao && !evidenciaVerificada) {
    lacunas.push("sem_evidencia_verificada");
  }
  if (guardrails.publica && !task.execucao.explicita) {
    lacunas.push("superficie_publica_sem_execucao");
  }
  if (guardrails.sensivel && !task.execucao.explicita) {
    lacunas.push("execucao_critica_sem_bloco");
  }
  if ((guardrails.publica || guardrails.sensivel) && semImplementacao && task.vinculos.length === 0) {
    lacunas.push("rastreabilidade_fraca");
  }
  if (guardrails.publica && !guardrails.auth) {
    lacunas.push("auth_ausente");
  }
  if ((guardrails.publica || guardrails.sensivel || guardrails.efeitoPrivilegiado || guardrails.dadosSensiveis) && !guardrails.authz) {
    lacunas.push("authz_frouxa");
  }
  if ((guardrails.publica || guardrails.sensivel || guardrails.efeitoPrivilegiado) && !guardrails.dados) {
    lacunas.push("dados_nao_classificados");
  }
  if ((guardrails.publica || guardrails.sensivel || guardrails.efeitoPrivilegiado || guardrails.dadosSensiveis) && !guardrails.audit) {
    lacunas.push("audit_ausente");
  }
  if (guardrails.exigeSegredos && !guardrails.segredos) {
    lacunas.push("segredo_sem_governanca");
  }
  if ((guardrails.efeitoPrivilegiado || guardrails.dadosSensiveis) && !guardrails.forbidden) {
    lacunas.push("proibicoes_ausentes");
  }
  return lacunas;
}

export function resumirOperacional(
  resultado: Omit<ResultadoDrift, "comando" | "sucesso">,
  politicaPontuacao: PoliticaPontuacaoSemantica = resolverPoliticaPontuacaoSemantica(),
  baseProjeto: string = process.cwd(),
): ResultadoDrift["resumo_operacional"] {
  const scoreMedio = resultado.tasks.length > 0
    ? Math.round(resultado.tasks.reduce((total, task) => total + task.scoreSemantico, 0) / resultado.tasks.length)
    : 0;
  const avaliacaoPontuacao = avaliarPontuacaoSemantica(scoreMedio, politicaPontuacao);
  const riscosPrincipais = [...new Set([
    ...resultado.tasks.filter((task) => task.riscoOperacional !== "baixo").map((task) => `${task.task}:${task.riscoOperacional}`),
    ...resultado.persistencia_real
      .filter((item) => item.status !== "materializado")
      .map((item) => `${item.task}:${item.alvo}:persistencia_${item.status}`),
  ])];
  const migracoesHistoricas = [...new Set([
    ...[...resultado.vinculos_validos, ...resultado.vinculos_quebrados]
      .flatMap((vinculo) => vinculo.arquivo ? [vinculo.arquivo] : vinculo.tipo === "arquivo" ? [vinculo.valor] : []),
    ...resultado.tasks.flatMap((task) => [...task.arquivosReferenciados, ...(task.arquivosAncoraHerdados ?? [])]),
    ...resultado.persistencia_real.flatMap((item) => item.arquivos),
  ].map((arquivo) => path.relative(baseProjeto, path.resolve(baseProjeto, arquivo.replace(/\\/g, "/"))).replace(/\\/g, "/"))
    .filter((arquivo) => arquivo !== ".." && !arquivo.startsWith("../") && !path.isAbsolute(arquivo))
    .filter(arquivoEhMigracaoHistoricaImutavel))].sort();
  const oQueTocar = [...new Set([
    ...resultado.tasks.flatMap((task) => task.arquivosProvaveisEditar),
    ...resultado.persistencia_real.flatMap((item) => [...item.arquivos, ...item.repositorios]),
  ])].filter((arquivo) => !arquivoEhMigracaoHistoricaImutavel(arquivo)).slice(0, 20);
  const oQueValidar = [...new Set([
    ...resultado.tasks.flatMap((task) => task.checksSugeridos),
    ...resultado.persistencia_real
      .filter((item) => item.status !== "materializado")
      .map((item) => `validar persistencia real de ${item.task} em ${item.alvo}`),
  ])];
  const oQueEstaFrouxo = [...new Set([
    ...avaliacaoPontuacao.travasPontuacao,
    ...resultado.tasks.flatMap((task) => task.lacunas),
    ...resultado.persistencia_real
      .filter((item) => item.status !== "materializado" || item.compatibilidade === "desconhecida" || item.compatibilidade === "invalido")
      .map((item) => `persistencia:${item.alvo}:${item.status}:${item.compatibilidade}`),
  ])];
  const oQueFoiInferido = [
    ...new Set([
      ...resultado.impls_quebrados.flatMap((impl) => impl.candidatos?.map((candidato) => candidato.caminho) ?? []),
      ...resultado.vinculos_quebrados.filter((vinculo) => vinculo.status === "parcial").map((vinculo) => `${vinculo.dono}:${vinculo.valor}`),
      ...resultado.persistencia_real
        .filter((item) => item.compatibilidade === "desconhecida")
        .map((item) => `${item.task}:${item.alvo}:compatibilidade_nao_confirmada`),
    ]),
  ];

  return {
    ...(migracoesHistoricas.length > 0 ? { migracoesHistoricas: {
      arquivos: migracoesHistoricas,
      aplicacao: "nao_verificada" as const,
      checksum: "nao_verificado" as const,
      orientacao: ORIENTACAO_MIGRACOES_HISTORICAS,
    } } : {}),
    scoreMedio,
    confiancaGeral: avaliacaoPontuacao.confiancaGeral,
    pontuacaoMinimaOperacional: avaliacaoPontuacao.pontuacaoMinimaOperacional,
    pontuacaoAlvoAtual: avaliacaoPontuacao.pontuacaoAlvoAtual,
    pontuacaoAlvoFinal: avaliacaoPontuacao.pontuacaoAlvoFinal,
    passoEvolucaoPontuacao: avaliacaoPontuacao.passoEvolucaoPontuacao,
    proximaPontuacaoAlvo: avaliacaoPontuacao.proximaPontuacaoAlvo,
    pontuacaoAbaixoDoPiso: avaliacaoPontuacao.pontuacaoAbaixoDoPiso,
    pontuacaoAbaixoDoAlvo: avaliacaoPontuacao.pontuacaoAbaixoDoAlvo,
    travasPontuacao: avaliacaoPontuacao.travasPontuacao,
    riscosPrincipais,
    oQueTocar,
    oQueValidar,
    oQueEstaFrouxo,
    oQueFoiInferido,
  };
}

export function paraIdentificadorModulo(valor: string): string {
  return valor
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9_]+/g, "_")
    .replace(/_{2,}/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
}

export function extrairTextoLiteral(expr?: ts.Expression): string | undefined {
  if (!expr) {
    return undefined;
  }
  if (ts.isStringLiteralLike(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return expr.text;
  }
  if (ts.isNumericLiteral(expr)) {
    return expr.text;
  }
  return undefined;
}

export function listarDecoradores(node: ts.Node): readonly ts.Decorator[] {
  return ts.canHaveDecorators(node) ? ts.getDecorators(node) ?? [] : [];
}

export function lerDecorator(node: ts.Node, nomes: string[]): { nome: string; argumentos: ts.NodeArray<ts.Expression> } | undefined {
  for (const decorator of listarDecoradores(node)) {
    const expressao = decorator.expression;
    if (ts.isCallExpression(expressao)) {
      const alvo = expressao.expression;
      if (ts.isIdentifier(alvo) && nomes.includes(alvo.text)) {
        return { nome: alvo.text, argumentos: expressao.arguments };
      }
    } else if (ts.isIdentifier(expressao) && nomes.includes(expressao.text)) {
      return { nome: expressao.text, argumentos: ts.factory.createNodeArray() };
    }
  }
  return undefined;
}

export function juntarCaminhoHttp(base: string | undefined, sufixo: string | undefined): string {
  const partes = [base ?? "", sufixo ?? ""]
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => item.replace(/^\/+|\/+$/g, ""));

  const caminho = `/${partes.join("/")}`.replace(/\/+/g, "/");
  return caminho === "//" ? "/" : caminho;
}

export async function listarArquivosRecursivos(
  diretorio: string,
  extensoes: string[],
  adaptadorLeitura?: AdaptadorLeituraCompartilhadaDrift,
): Promise<string[]> {
  if (adaptadorLeitura) {
    const arquivos = await adaptadorLeitura.listarPorRaiz(diretorio, extensoes);
    return [...new Map(arquivos.map((arquivo) => [chaveCaminhoCanonicoDrift(arquivo), arquivo] as const)).values()]
      .sort((a, b) => a.localeCompare(b, "pt-BR"));
  }
  let entradas;
  try {
    entradas = await readdir(diretorio, { withFileTypes: true, encoding: "utf8" });
  } catch {
    return [];
  }

  const encontrados: string[] = [];
  for (const entrada of entradas) {
    if (diretoriosIgnoradosAtivos.has(entrada.name.toLowerCase())) {
      continue;
    }
    const caminhoAtual = path.join(diretorio, entrada.name);
    if (entrada.isDirectory()) {
      encontrados.push(...await listarArquivosRecursivos(caminhoAtual, extensoes));
      continue;
    }
    if (extensoes.some((extensao) => entrada.name.endsWith(extensao))) {
      encontrados.push(caminhoAtual);
    }
  }

  return encontrados.sort((a, b) => a.localeCompare(b, "pt-BR"));
}

export const EXTENSOES_ARQUIVOS_RASTREAVEIS_DRIFT = [
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs",
  ".py", ".dart", ".lua", ".cs", ".java", ".go", ".rs", ".php",
  ".cpp", ".cc", ".cxx", ".hpp", ".h",
  ".sql", ".psql", ".ddl", ".prisma",
  ".md", ".mdx", ".txt", ".json", ".jsonl",
  ".yml", ".yaml", ".toml", ".xml", ".html", ".htm", ".css",
  ".Caddyfile", ".caddyfile",
];

export async function indexarArquivosRastreaveis(
  diretorios: string[],
  adaptadorLeitura?: AdaptadorLeituraCompartilhadaDrift,
): Promise<string[]> {
  const arquivos = new Map<string, string>();
  for (const diretorio of deduplicarRaizesSobrepostasDrift(diretorios)) {
    for (const arquivo of await listarArquivosRecursivos(
      diretorio,
      EXTENSOES_ARQUIVOS_RASTREAVEIS_DRIFT,
      adaptadorLeitura,
    )) {
      const chave = chaveCaminhoCanonicoDrift(arquivo);
      if (!arquivos.has(chave)) {
        arquivos.set(chave, arquivo);
      }
    }
  }
  return [...arquivos.values()].sort((a, b) => a.localeCompare(b, "pt-BR"));
}

function caminhosSimbolicosParaBaseDrift(baseDiretorio: string, arquivo: string): string[] {
  const relativo = path.relative(baseDiretorio, arquivo).replace(/\.[^.]+$/, "");
  const semPrefixo = relativo
    .split(path.sep)
    .map((segmento) => paraIdentificadorModulo(segmento))
    .filter(Boolean)
    .join(".");
  const prefixo = paraIdentificadorModulo(path.basename(baseDiretorio));
  const comPrefixo = prefixo ? [prefixo, semPrefixo].filter(Boolean).join(".") : semPrefixo;
  const aliasesBase = [semPrefixo, comPrefixo].filter(Boolean);
  const aliasesIndex = path.basename(relativo) === "index"
    ? aliasesBase.map((alias) => alias.replace(/(?:^|\.)index$/, ""))
    : [];
  return [...new Set([...aliasesBase, ...aliasesIndex].filter(Boolean))];
}

export function caminhosSimbolicos(baseDiretorio: string, arquivo: string): string[] {
  const aliasesConfigurados = contextoRaizesSobrepostasDrift.getStore()
    ?.get(chaveCaminhoCanonicoDrift(baseDiretorio))
    ?.filter((raiz) => caminhoEstaDentroDaRaizDrift(raiz, arquivo))
    ?? [];
  return [...new Set(
    [baseDiretorio, ...aliasesConfigurados]
      .flatMap((base) => caminhosSimbolicosParaBaseDrift(base, arquivo)),
  )];
}

export function registrarSimboloTypeScript(
  simbolos: Map<string, SimboloResolvido>,
  basesSimbolicas: string[],
  arquivo: string,
  nome: string,
  nomeClasse?: string,
  origem: "ts" | "js" = "ts",
): void {
  for (const baseSimbolica of basesSimbolicas) {
    const caminho = nomeClasse
      ? `${baseSimbolica}.${nomeClasse}.${nome}`
      : `${baseSimbolica}.${nome}`;
    simbolos.set(caminho, {
      origem,
      caminho,
      arquivo,
      simbolo: nomeClasse ? `${nomeClasse}.${nome}` : nome,
    });
  }
}

export function desembrulharExpressaoTypeScript(expr: ts.Expression): ts.Expression {
  let atual = expr;
  while (true) {
    if (ts.isParenthesizedExpression(atual) || ts.isAsExpression(atual) || ts.isSatisfiesExpression(atual) || ts.isTypeAssertionExpression(atual)) {
      atual = atual.expression;
      continue;
    }
    if (ts.isAwaitExpression(atual)) {
      atual = atual.expression;
      continue;
    }
    return atual;
  }
}

export function extrairNomePropriedadeTypeScript(nome: ts.PropertyName, sourceFile: ts.SourceFile): string | undefined {
  if (ts.isIdentifier(nome) || ts.isStringLiteralLike(nome) || ts.isNumericLiteral(nome)) {
    return nome.text;
  }
  if (ts.isComputedPropertyName(nome) && ts.isStringLiteralLike(nome.expression)) {
    return nome.expression.text;
  }
  const texto = nome.getText(sourceFile).trim();
  return texto.length > 0 ? texto : undefined;
}

export function extrairNomeClassePrototypeTypeScript(expr: ts.Expression, sourceFile: ts.SourceFile): string | undefined {
  const alvo = desembrulharExpressaoTypeScript(expr);
  if (ts.isPropertyAccessExpression(alvo) && alvo.name.text === "prototype") {
    return alvo.expression.getText(sourceFile).trim() || undefined;
  }
  return undefined;
}
