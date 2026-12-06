// SEMA-GOVERNED: sema.produto.governanca_ia.execucao
// Descrição: Confere escopo, executa os gates e vincula as evidências aos arquivos validados.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { carregarMudanca, hashArquivoMudanca, normalizarEscopo, type ChangeScope } from "../changeScope.js";
import { verificarDocumentacaoMudanca } from "../docs.js";
import { carregarProjeto } from "../projetoCarregar.js";
import { consultarContratosAtuais } from "../sessionContractState.js";
import { escreverArquivoWorkspaceSeguro, validarDestinosEscritaWorkspace } from "../workspaceWrite.js";

export interface DecisaoAgente {
  permitido: boolean;
  ativo: boolean;
  motivo: string;
}
interface PoliticaAgente {
  schema: "sema.agentes/v1";
  ativo: true;
  teste?: [string, ...string[]];
}
interface VinculoAgente {
  schema: "sema.agente-mudanca/v1";
  sessao: string;
  mudancaId: string;
  contratoHash: string;
  edicaoAutorizada: boolean;
  fechamento?: string;
}
const ARQUIVO_POLITICA = ".sema/agentes.json";
const CONFIG_PROJETO = "sema.config.json";
export const CONFIGURAR_TESTE_AGENTE =
  "O operador precisa configurar o teste do projeto com sema guard agentes-on --teste <argumentos-em-JSON>.";
const PASTA_ESTADO = ".sema/agentes";
const SHA = /^[a-f0-9]{64}$/u;
const SESSAO = /^(?:claude|codex|opencode|harness|bionic):[a-zA-Z0-9_-]{1,160}$/u;
const EXECUTAR = promisify(execFile);
const CLI = fileURLToPath(new URL("../bin.js", import.meta.url));

const falha = (motivo: string): DecisaoAgente => ({ permitido: false, ativo: true, motivo });
const permite = (motivo: string): DecisaoAgente => ({ permitido: true, ativo: true, motivo });
const hash = (valor: Buffer | string) => createHash("sha256").update(valor).digest("hex");
const ausente = (erro: unknown) => (erro as NodeJS.ErrnoException).code === "ENOENT";

function testeValido(valor: unknown): valor is NonNullable<PoliticaAgente["teste"]> {
  return Array.isArray(valor) && valor.length >= 1 && valor.length <= 64
    && typeof valor[0] === "string" && path.isAbsolute(valor[0])
    && valor.every((v) => typeof v === "string" && v.length <= 4096 && !/[\r\n\0]/u.test(v));
}

async function lerJsonSeguro(base: string, arquivo: string): Promise<unknown> {
  await validarDestinosEscritaWorkspace(base, [arquivo]);
  const absoluto = path.join(base, arquivo);
  const stat = await lstat(absoluto);
  if (!stat.isFile() || stat.size > 64 * 1024) throw new Error("Registro Sema inesperado.");
  return JSON.parse(await readFile(absoluto, "utf8")) as unknown;
}

export async function localizarPoliticaAgente(cwd: string) {
  let base = await realpath(cwd);
  for (;;) {
    try {
      const config = await lerJsonSeguro(base, CONFIG_PROJETO);
      if (!config || typeof config !== "object" || Array.isArray(config)) {
        throw new Error("Configuração Sema inválida.");
      }
      break;
    } catch (erro) {
      if (!ausente(erro)) throw erro;
    }
    const pai = path.dirname(base);
    if (pai === base) return undefined;
    base = pai;
  }
  const politica: PoliticaAgente = { schema: "sema.agentes/v1", ativo: true };
  let valor: unknown;
  try {
    valor = await lerJsonSeguro(base, ARQUIVO_POLITICA);
  } catch (erro) {
    if (ausente(erro)) return { base, politica };
    throw erro;
  }

  const local = valor as { schema?: unknown; ativo?: unknown; teste?: unknown } | null;
  if (local?.schema !== politica.schema || typeof local.ativo !== "boolean" || !testeValido(local.teste)) {
    throw new Error("Política de agentes inválida.");
  }
  // Historic files can contain ativo:false. The workspace config now controls activation.
  if (local.ativo) politica.teste = local.teste;
  return { base, politica };
}

export async function configurarPoliticaAgente(base: string, teste: unknown): Promise<void> {
  if (!testeValido(teste) || !(await lstat(await realpath(teste[0]))).isFile()) {
    throw new Error("Informe --teste como matriz JSON com executável absoluto e argumentos separados.");
  }
  const config = await lerJsonSeguro(base, CONFIG_PROJETO);
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error("A raiz precisa de configuração Sema válida.");
  }
  const politica: PoliticaAgente = { schema: "sema.agentes/v1", ativo: true, teste };
  await escreverArquivoWorkspaceSeguro(base, ARQUIVO_POLITICA, JSON.stringify(politica, null, 2) + "\n", { sobrescrever: true });
}

function arquivoSessao(sessao: string): string {
  if (!SESSAO.test(sessao)) throw new Error("Identificador de sessão do hook inválido.");
  return PASTA_ESTADO + "/" + hash(sessao) + ".json";
}

async function carregarVinculo(base: string, sessao: string): Promise<VinculoAgente | undefined> {
  try {
    const v = await lerJsonSeguro(base, arquivoSessao(sessao)) as Partial<VinculoAgente>;
    if (v?.schema !== "sema.agente-mudanca/v1" || v.sessao !== sessao || typeof v.edicaoAutorizada !== "boolean"
        || typeof v.mudancaId !== "string" || !/^[a-f0-9]{20}$/u.test(v.mudancaId)
        || typeof v.contratoHash !== "string" || !SHA.test(v.contratoHash)
        || (v.fechamento !== undefined && !SHA.test(v.fechamento))) throw new Error("Vínculo de sessão inválido.");
    return v as VinculoAgente;
  } catch (erro) {
    if (ausente(erro)) return undefined;
    throw erro;
  }
}

async function salvarVinculo(base: string, vinculo: VinculoAgente) {
  await escreverArquivoWorkspaceSeguro(base, arquivoSessao(vinculo.sessao), JSON.stringify(vinculo, null, 2) + "\n", { sobrescrever: true });
}

function controladorReservado(arquivo: string): boolean {
  const nome = arquivo.toLowerCase();
  return nome === ".sema" || nome.startsWith(".sema/") || nome === ".git" || nome.startsWith(".git/")
    || nome === ".codex" || nome.startsWith(".codex/") || nome === ".opencode" || nome.startsWith(".opencode/")
    || nome === ".claude" || nome.startsWith(".claude/")
    || nome === "sema.config.json" || nome === "opencode.json" || nome === "opencode.jsonc";
}

async function documentacaoConferida(base: string, mudanca: ChangeScope) {
  const docs: string[] = [];
  for (const [arquivo, esperado] of Object.entries(mudanca.leiturasDeclaradas)) {
    try {
      if (await hashArquivoMudanca(base, arquivo) === esperado) docs.push(arquivo);
    } catch {
      // Uma leitura sem documento íntegro não conta como evidência.
    }
  }
  return verificarDocumentacaoMudanca({
    baseProjeto: base, intencao: mudanca.intencao, arquivosAlvo: mudanca.arquivosAlvo, docsLidas: docs,
  });
}

type Documentacao = Awaited<ReturnType<typeof documentacaoConferida>>;

function leituraProntaAntesDaEdicao(docs: Documentacao): boolean {
  // O cabeçalho e a forma final do código são verificados no fechamento.
  return docs.diagnosticos.every((item) => item.severidade < 4 || item.tipo === "codigo_governado_sem_cabecalho");
}

function contratosDaMudanca(mudanca: ChangeScope, docs?: Documentacao) {
  const explicitos = mudanca.arquivosAlvo.filter((arquivo) => arquivo.toLowerCase().endsWith(".sema"));
  if (!explicitos.length) throw new Error("Inclua ao menos um contrato explícito em docs-impacto.");
  return [...new Set([...explicitos, ...(docs?.leituraObrigatoria ?? [])
    .filter((doc) => doc.tipo === "contrato").map((doc) => doc.relativo)])].sort();
}

async function hashContratos(base: string, contratos: string[]) {
  const estado = await consultarContratosAtuais(base, contratos);
  if (estado.valido !== true) throw new Error("Contratos ausentes ou inválidos no escopo da mudança.");
  return hash(JSON.stringify(estado.contratos.map(({ arquivo, hash: h }) => [arquivo, h]).sort()));
}

async function validarVinculos(base: string, mudanca: ChangeScope, contratos: string[]) {
  const destinos = new Set(contratos);
  for (const contrato of contratos) {
    const projeto = await carregarProjeto(contrato, base, { escopo: "modulo", adiarDescobertaCodigo: true });
    for (const { resultado } of projeto.modulosCarregados) {
      const modulo = resultado.ir;
      if (!modulo) continue;
      for (const v of [...modulo.vinculos, ...modulo.tasks.flatMap((t) => t.vinculos)]) {
        const arquivo = v.arquivo ?? (v.tipo === "arquivo" ? v.valor : undefined);
        if (arquivo) destinos.add(normalizarEscopo(base, [arquivo])[0]!);
      }
    }
  }
  if (mudanca.arquivosAlvo.some((a) => controladorReservado(a) || !destinos.has(a))) {
    throw new Error("Inclua apenas contratos e destinos com vínculo declarado no escopo desta mudança.");
  }
}

async function executarGate(base: string, comando: string, ...args: string[]): Promise<unknown> {
  let bruto: string;
  try {
    ({ stdout: bruto } = await EXECUTAR(process.execPath, [CLI, comando, ...args, "--json"], {
      cwd: base, encoding: "utf8", timeout: 90_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true,
    }));
  } catch {
    throw new Error("Gate Sema não concluído: " + comando + ".");
  }
  const resultado = JSON.parse(bruto) as { schemaVersion?: unknown; ok?: unknown; exitCode?: unknown; payload?: unknown };
  if (resultado.schemaVersion !== "sema.cli.result/v1" || resultado.ok !== true || resultado.exitCode !== 0) {
    throw new Error("Gate Sema não confirmou sucesso: " + comando + ".");
  }
  return resultado.payload;
}

async function validarComDrift(base: string, contrato: string) {
  const valido = await executarGate(base, "validar", contrato) as { valido?: boolean };
  if (valido?.valido !== true) throw new Error("Contrato reprovado na validação.");
  const drift = await executarGate(base, "drift", contrato, "--cache", "fresh", "--pacote") as { status?: { success?: boolean } };
  if (drift?.status?.success !== true) throw new Error("Drift atual bloqueia a mudança.");
}

export async function vincularMudancaAgente(base: string, sessao: string, mudancaId: string) {
  arquivoSessao(sessao);
  const existente = await carregarVinculo(base, sessao);
  if (existente?.edicaoAutorizada && existente.mudancaId !== mudancaId) {
    const anterior = await carregarMudanca(base, existente.mudancaId);
    if (!existente.fechamento || existente.fechamento !== await hashFechamento(base, anterior)) {
      throw new Error("Finalize a mudança anterior da sessão antes de vincular outra.");
    }
  }
  const mudanca = await carregarMudanca(base, mudancaId);
  const docs = await documentacaoConferida(base, mudanca);
  if (!leituraProntaAntesDaEdicao(docs)) throw new Error("Declare as leituras obrigatórias com sema finalizar-mudanca antes de vincular.");
  const contratos = contratosDaMudanca(mudanca, docs);
  const contratoHash = await hashContratos(base, contratos);
  await validarVinculos(base, mudanca, contratos);
  for (const [indice, contrato] of contratos.entries()) {
    await validarComDrift(base, contrato);
    const alvo = mudanca.arquivosAlvo.find((a) => !a.toLowerCase().endsWith(".sema")) ?? contrato;
    const impacto = await executarGate(base, "impacto", contrato, "--alvo", alvo, "--mudanca", mudanca.intencao) as { sucesso?: boolean };
    if (impacto?.sucesso !== true) throw new Error("Análise de impacto não concluída.");
    const saida = PASTA_ESTADO + "/gerado/" + mudanca.id + "/" + indice;
    // Comprova a cadeia de diretórios, inclusive quando o scaffold ainda não existe.
    await validarDestinosEscritaWorkspace(base, [saida + "/manifesto.json"]);
    await executarGate(base, "compilar", contrato, "--saida", saida);
  }
  await salvarVinculo(base, {
    schema: "sema.agente-mudanca/v1", sessao, mudancaId, contratoHash,
    edicaoAutorizada: existente?.edicaoAutorizada === true && existente.mudancaId === mudancaId,
  });
  return { scaffold: PASTA_ESTADO + "/gerado/" + mudanca.id, mudancaId };
}

async function hashFechamento(base: string, mudanca: ChangeScope): Promise<string> {
  const arquivos = await Promise.all(mudanca.arquivosAlvo.map(async (arquivo) => {
    await validarDestinosEscritaWorkspace(base, [arquivo]);
    return [arquivo, hash(await readFile(path.join(base, arquivo)))];
  }));
  const docs = await documentacaoConferida(base, mudanca);
  if (!docs.sucesso) throw new Error("Há documentos obrigatórios ausentes ou com leitura vencida.");
  return hash(JSON.stringify([arquivos, await hashContratos(base, contratosDaMudanca(mudanca, docs)),
    mudanca.leiturasDeclaradas, await hashArquivoMudanca(base, ARQUIVO_POLITICA)]));
}

export async function fecharMudancaAgente(base: string, sessao: string, politica: PoliticaAgente) {
  const reg = await carregarVinculo(base, sessao);
  if (!reg) throw new Error("Sessão sem mudança vinculada.");
  if (!politica.teste) throw new Error(CONFIGURAR_TESTE_AGENTE);
  const mudanca = await carregarMudanca(base, reg.mudancaId);
  const antes = await hashFechamento(base, mudanca);
  const docs = await documentacaoConferida(base, mudanca);
  for (const contrato of contratosDaMudanca(mudanca, docs)) await validarComDrift(base, contrato);
  const [exe, ...args] = politica.teste;
  const ambiente = { ...process.env };
  // Um runner Node aninhado precisa iniciar sua própria supervisão de testes.
  delete ambiente.NODE_TEST_CONTEXT;
  try {
    if (!(await lstat(await realpath(exe))).isFile()) throw new Error("Executável de teste inválido.");
    // Rustup dispatches its Cargo proxy using the executable name.
    await EXECUTAR(exe, args, {
      cwd: base, env: ambiente, encoding: "utf8", timeout: 120_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true,
    });
  } catch {
    throw new Error("Os testes configurados para a mudança falharam, expiraram ou estão indisponíveis.");
  }
  if (await hashFechamento(base, mudanca) !== antes) throw new Error("Os arquivos mudaram durante a validação.");
  await salvarVinculo(base, { ...reg, fechamento: antes });
}

export async function decidirOperacaoAgente(
  base: string, sessao: string, fase: "editar" | "finalizar", arquivos: readonly string[] = [],
): Promise<DecisaoAgente> {
  const vinculo = await carregarVinculo(base, sessao);
  if (fase === "finalizar" && !vinculo?.edicaoAutorizada) return permite("Nenhuma edição admitida nesta sessão.");
  if (!vinculo) return falha("Abra docs-impacto e vincule a mudança à sessão antes da edição.");
  const mudanca = await carregarMudanca(base, vinculo.mudancaId);
  if (fase === "finalizar") {
    const workspace = await localizarPoliticaAgente(base);
    if (!workspace?.politica.teste) return falha(CONFIGURAR_TESTE_AGENTE);
    if (vinculo.fechamento && vinculo.fechamento === await hashFechamento(base, mudanca)) {
      return permite("Validação, drift, testes e documentos atuais.");
    }
    return falha("Execute sema guard fechar --sessao " + sessao + " --json antes de concluir.");
  }

  const destinos = normalizarEscopo(base, [...arquivos]);
  if (!destinos.length || destinos.some((a) => controladorReservado(a) || !mudanca.arquivosAlvo.includes(a))) {
    return falha("Destino fora do escopo autorizado ou reservado ao controle do Sema.");
  }
  await validarDestinosEscritaWorkspace(base, destinos);
  const docs = await documentacaoConferida(base, mudanca);
  if (!leituraProntaAntesDaEdicao(docs) || vinculo.contratoHash !== await hashContratos(base, contratosDaMudanca(mudanca, docs))) {
    return falha("Contrato ou documentos mudaram. Atualize as evidências e execute sema guard vincular novamente.");
  }
  await salvarVinculo(base, { ...vinculo, edicaoAutorizada: true, fechamento: undefined });
  return permite("Destino conferido com a mudança e a sessão vinculadas.");
}
