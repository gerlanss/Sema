// SEMA-GOVERNED: sema.produto.governanca_ia.execucao
// Descrição: Confere escopo, executa os gates e vincula as evidências aos arquivos validados.
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ALVOS_GERACAO, normalizarAlvo, type AlvoGeracao } from "@sema/padroes";
import { carregarMudanca, hashArquivoMudanca, normalizarEscopo, type ChangeScope } from "../changeScope.js";
import { verificarDocumentacaoMudanca } from "../docs.js";
import { comandoDisponivel, resolverExecucaoPytest, resolverExecucaoPython } from "../execucoesExternas.js";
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
  configHash?: string;
  alvos?: AlvoGeracao[];
  alvosExplicitos?: boolean;
  testesNode?: string[];
  edicaoAutorizada: boolean;
  fechamento?: string;
  cobertura?: CoberturaAlvo[];
  testesExecutados?: string[];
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
const COMANDOS_AUTOMATICOS = {
  "build-node": "npm run build",
  "teste-node": "npm test",
  "arquivos-node": "node --test",
  rust: "cargo test",
  python: "pytest",
} as const;
type EtapaAutomatica = keyof typeof COMANDOS_AUTOMATICOS;
type CoberturaAlvo = {
  alvo: AlvoGeracao;
  estado: "testado" | "falhou" | "nao_executado" | "sem_runner";
  comandos: string[];
};

export class FechamentoPendente extends Error {
  constructor(mensagem: string, readonly testes: string[], readonly cobertura: CoberturaAlvo[]) {
    super(mensagem);
  }
}

const alvoNode = (alvo: AlvoGeracao) => alvo === "javascript" || alvo === "typescript";
const alvoExecutavel = (alvo: AlvoGeracao) => alvo !== "html" && alvo !== "css";
const arquivoTesteNode = (arquivo: string) => /\.test\.(?:js|cjs|mjs)$/u.test(arquivo);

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

async function alvosDaMudanca(base: string, explicitos: readonly string[]): Promise<AlvoGeracao[]> {
  const config = await lerJsonSeguro(base, CONFIG_PROJETO) as { alvos?: unknown; alvoPadrao?: unknown };
  if (!explicitos.length && config.alvos !== undefined && !Array.isArray(config.alvos)) {
    throw new Error("Declare alvos válidos na lista alvos de sema.config.json.");
  }
  const declarados: unknown[] = explicitos.length ? [...explicitos] : [
    ...(Array.isArray(config.alvos) ? config.alvos : []),
    ...(config.alvoPadrao === undefined ? [] : [config.alvoPadrao]),
  ];
  const alvos = declarados.map((alvo) => typeof alvo === "string" ? normalizarAlvo(alvo) : undefined);
  if (alvos.some((alvo) => alvo === undefined)) {
    throw new Error("Use alvos de geração válidos: " + ALVOS_GERACAO.join(", ") + ".");
  }
  return [...new Set(alvos as AlvoGeracao[])].sort();
}

async function arquivoRaizExiste(base: string, arquivo: string): Promise<boolean> {
  return lstat(path.join(base, arquivo)).then((info) => info.isFile(), (erro: unknown) => {
    if (ausente(erro)) return false;
    throw erro;
  });
}

async function etapasAutomaticas(
  base: string, alvos: readonly AlvoGeracao[], testesNode: readonly string[] = [], explicitos = false,
): Promise<EtapaAutomatica[]> {
  const etapas: EtapaAutomatica[] = [];
  if ((alvos.includes("javascript") || alvos.includes("typescript")) && await arquivoRaizExiste(base, "package.json")) {
    const manifesto = await lerJsonSeguro(base, "package.json") as { scripts?: { build?: unknown; test?: unknown } } | null;
    const scripts = manifesto?.scripts;
    if (typeof scripts?.test === "string" && scripts.test.trim()) {
      if (typeof scripts.build === "string" && scripts.build.trim()) etapas.push("build-node");
      etapas.push("teste-node");
    }
  }
  if (alvos.some(alvoNode) && testesNode.length && !etapas.includes("teste-node")) etapas.push("arquivos-node");

  const projetoNode = etapas.length > 0;
  if (alvos.includes("rust") && (explicitos || !projetoNode || await arquivoRaizExiste(base, "Cargo.toml"))) etapas.push("rust");
  if (alvos.includes("python") && (explicitos || !projetoNode || (await Promise.all([
    "pyproject.toml", "pytest.ini", "setup.py", "setup.cfg", "requirements.txt",
  ].map((arquivo) => arquivoRaizExiste(base, arquivo)))).some(Boolean))) etapas.push("python");
  return etapas;
}

export async function orientarFechamentoAgente(base: string, sessao: string, politica: PoliticaAgente): Promise<string> {
  if (politica.teste) return "";
  const vinculo = await carregarVinculo(base, sessao);
  const alvos = vinculo?.alvos ?? await alvosDaMudanca(base, []);
  if (!alvos.length) return " Declare a tecnologia com --alvo para o Guard determinar os testes do projeto.";
  const etapas = await etapasAutomaticas(base, alvos, vinculo?.testesNode, vinculo?.alvosExplicitos);
  if (etapas.length) return " O Guard executará " + etapas.map((etapa) => COMANDOS_AUTOMATICOS[etapa]).join(" e ") + ".";
  return " Node com scripts de teste, Rust e Python têm testes automáticos. Para outros projetos: " + CONFIGURAR_TESTE_AGENTE;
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

function chaveSessao(sessao: string): string {
  if (!SESSAO.test(sessao)) throw new Error("Identificador de sessão do hook inválido.");
  return hash(sessao);
}

function arquivoSessao(sessao: string): string {
  return PASTA_ESTADO + "/" + chaveSessao(sessao) + ".json";
}

function pastaDestinosSessao(sessao: string): string {
  return PASTA_ESTADO + "/destinos/" + chaveSessao(sessao);
}

export async function registrarDestinoAgente(origem: string, sessao: string, destino: string): Promise<void> {
  const arquivo = pastaDestinosSessao(sessao) + "/" + hash(destino) + ".json";
  const escrita = await escreverArquivoWorkspaceSeguro(origem, arquivo, JSON.stringify(destino) + "\n");
  if (escrita.status === "preservado" && await lerJsonSeguro(origem, arquivo) !== destino) {
    throw new Error("Registro de workspace de destino incompatível.");
  }
}

export async function conferirDestinosAgente(origem: string, sessao: string): Promise<DecisaoAgente | undefined> {
  const pasta = pastaDestinosSessao(sessao);
  await validarDestinosEscritaWorkspace(origem, [pasta]);
  const nomes = await readdir(path.join(origem, pasta)).catch((erro: unknown) => {
    if (ausente(erro)) return [];
    throw erro;
  });
  for (const nome of nomes.sort()) {
    if (!nome.endsWith(".json") || !SHA.test(nome.slice(0, -5))) continue;
    const base = await lerJsonSeguro(origem, pasta + "/" + nome);
    if (typeof base !== "string" || !path.isAbsolute(base) || hash(base) + ".json" !== nome) {
      return falha("Registro de workspace de destino inválido. Próximo passo: informe ao operador a inconsistência do vínculo antes de fechar a mudança.");
    }
    const prefixo = "No workspace " + JSON.stringify(base) + ": ";
    const destino = await localizarPoliticaAgente(base);
    if (destino?.base !== base || !await carregarVinculo(base, sessao)) {
      return falha(prefixo + "restaure a configuração e o vínculo da mudança antes de concluir.");
    }
    const decisao = await decidirOperacaoAgente(base, sessao, "finalizar");
    if (!decisao.permitido) return falha(prefixo + decisao.motivo);
  }
}

async function carregarVinculo(base: string, sessao: string): Promise<VinculoAgente | undefined> {
  try {
    const v = await lerJsonSeguro(base, arquivoSessao(sessao)) as Partial<VinculoAgente>;
    if (v?.schema !== "sema.agente-mudanca/v1" || v.sessao !== sessao || typeof v.edicaoAutorizada !== "boolean"
        || typeof v.mudancaId !== "string" || !/^[a-f0-9]{20}$/u.test(v.mudancaId)
        || typeof v.contratoHash !== "string" || !SHA.test(v.contratoHash)
        || (v.configHash !== undefined && !SHA.test(v.configHash))
        || (v.alvos !== undefined && (!Array.isArray(v.alvos) || !v.alvos.length
          || v.alvos.some((alvo) => !ALVOS_GERACAO.includes(alvo))))
        || (v.alvosExplicitos !== undefined && typeof v.alvosExplicitos !== "boolean")
        || (v.testesNode !== undefined && (!Array.isArray(v.testesNode)
          || v.testesNode.some((arquivo) => typeof arquivo !== "string" || !arquivoTesteNode(arquivo))))
        || (v.fechamento !== undefined && !SHA.test(v.fechamento))) throw new Error("Vínculo de sessão inválido.");
    return v as VinculoAgente;
  } catch (erro) {
    if (ausente(erro)) return undefined;
    throw erro;
  }
}

/** Sugere o gate da própria sessão; esta leitura não cria nem autoriza vínculo. */
export async function comandoFechamentoVinculadoAgente(base: string, sessao: string): Promise<string | undefined> {
  return await carregarVinculo(base, sessao) ? comandoFechamento(sessao) : undefined;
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
  return destinos;
}

async function hashArquivoOperacao(base: string, arquivo: string) {
  await validarDestinosEscritaWorkspace(base, [arquivo]);
  const absoluto = path.join(base, arquivo);
  if (!(await lstat(absoluto)).isFile()) throw new Error("O caminho selecionado precisa ser um arquivo regular.");
  return hash(await readFile(absoluto));
}

function arquivoLiteral(base: string, arquivo: string): string {
  if (path.isAbsolute(arquivo) || arquivo.startsWith("-") || /[\u0000-\u001f:*?[\]]/u.test(arquivo)
    || arquivo.split(/[\\/]/u).includes("..")) {
    throw new Error("Informe um caminho literal e relativo ao workspace.");
  }
  const [relativo] = normalizarEscopo(base, [arquivo]);
  if (!relativo || controladorReservado(relativo)) throw new Error("Caminho reservado à governança do workspace.");
  return relativo;
}

type FaseRelease = "audit" | "verify" | "publish";
interface ContextoConcessao {
  workspace: string;
  sessao: string;
  mudancaId: string;
  contratoHash: string;
  configHash: string;
}
type AcaoConcedida =
  | { tipo: "navegador"; digest: string }
  | { tipo: "release"; fase: FaseRelease; script: string; arquivos: Array<[string, string]>;
      python: string; pythonHash: string };
type Concessao = ContextoConcessao & {
  schema: "sema.guard-concessao/v1";
  id: string;
  expiraEm: number;
  acao: AcaoConcedida;
};
const CONCESSOES = PASTA_ESTADO + "/concessoes";
const VALIDADE_CONCESSAO_MS = 15 * 60_000;
const faseReleaseValida = (fase: unknown): fase is FaseRelease =>
  fase === "audit" || fase === "verify" || fase === "publish";

async function contextoConcessao(base: string, sessao: string, mudancaId?: string) {
  const vinculo = await carregarVinculo(base, sessao);
  if (!vinculo?.alvos || !vinculo.configHash || (mudancaId && mudancaId !== vinculo.mudancaId)) {
    throw new Error("Vincule a mudança e a tecnologia a esta sessão antes da operação.");
  }
  const mudanca = await carregarMudanca(base, vinculo.mudancaId);
  const docs = await documentacaoConferida(base, mudanca);
  const contratos = contratosDaMudanca(mudanca, docs);
  if (!docs.sucesso || vinculo.configHash !== await hashArquivoMudanca(base, CONFIG_PROJETO)
    || vinculo.contratoHash !== await hashContratos(base, contratos)) {
    throw new Error("O vínculo mudou. Atualize as leituras e execute sema guard vincular.");
  }
  const contexto: ContextoConcessao = {
    workspace: hash(base), sessao, mudancaId: mudanca.id, contratoHash: vinculo.contratoHash, configHash: vinculo.configHash,
  };
  return { contexto, mudanca, contratos };
}

async function emitirConcessao(base: string, contexto: ContextoConcessao, acao: AcaoConcedida) {
  const id = randomBytes(32).toString("hex");
  const concessao: Concessao = {
    ...contexto, schema: "sema.guard-concessao/v1", id, expiraEm: Date.now() + VALIDADE_CONCESSAO_MS, acao,
  };
  await escreverArquivoWorkspaceSeguro(base, CONCESSOES + "/" + id + ".json", JSON.stringify(concessao) + "\n");
  return { concessao: id, expiraEm: concessao.expiraEm };
}

async function carregarConcessao(base: string, contexto: ContextoConcessao, id: unknown) {
  if (typeof id !== "string" || !SHA.test(id)) throw new Error("Informe uma concessão de operador válida.");
  const registro = await lerJsonSeguro(base, CONCESSOES + "/" + id + ".json").catch((erro: unknown) => {
    if (ausente(erro)) return undefined;
    throw erro;
  }) as Partial<Concessao> | undefined;
  if (registro?.schema !== "sema.guard-concessao/v1" || registro.id !== id
    || registro.workspace !== contexto.workspace || registro.sessao !== contexto.sessao
    || registro.mudancaId !== contexto.mudancaId || registro.contratoHash !== contexto.contratoHash
    || registro.configHash !== contexto.configHash || !registro.acao
    || typeof registro.expiraEm !== "number" || !Number.isSafeInteger(registro.expiraEm) || registro.expiraEm <= Date.now()) {
    throw new Error("Concessão ausente, expirada ou incompatível com a sessão e o vínculo.");
  }
  return registro as Concessao;
}

async function consumirConcessao(base: string, id: string) {
  const marcador = await escreverArquivoWorkspaceSeguro(
    base, CONCESSOES + "/" + id + ".consumida", JSON.stringify({ consumida: true }) + "\n",
  ).catch(() => undefined);
  if (marcador?.status !== "criado") {
    throw new Error("Concessão já consumida ou indisponível para uso único.");
  }
}

function chamadaExata(valor: unknown) {
  if (!valor || typeof valor !== "object" || Array.isArray(valor)) throw new Error("Chamada CUA inválida.");
  const dados = valor as Record<string, unknown>;
  if (Object.keys(dados).some((chave) => !["code", "title", "timeout_ms"].includes(chave))
    || typeof dados.code !== "string" || !dados.code.trim() || dados.code.length > 32_768
    || (dados.title !== undefined && (typeof dados.title !== "string" || dados.title.length > 256))
    || (dados.timeout_ms !== undefined && (typeof dados.timeout_ms !== "number"
      || !Number.isSafeInteger(dados.timeout_ms) || dados.timeout_ms < 1 || dados.timeout_ms > 120_000))) {
    throw new Error("A concessão precisa conter o payload exato da chamada CUA.");
  }
  return { codigo: dados.code, digest: hash(JSON.stringify([dados.code, dados.title ?? null, dados.timeout_ms ?? null])) };
}

function chaveNavegador(contexto: ContextoConcessao, digest: string) {
  return CONCESSOES + "/navegador/" + hash(JSON.stringify([contexto, digest])) + ".json";
}

export async function aprovarNavegadorAgente(base: string, sessao: string, mudancaId: string, arquivo: string) {
  if (!sessao.startsWith("codex:")) throw new Error("O fluxo CUA precisa de uma sessão Codex.");
  const { contexto } = await contextoConcessao(base, sessao, mudancaId);
  const { digest } = chamadaExata(await lerJsonSeguro(base, arquivoLiteral(base, arquivo)));
  const recibo = await emitirConcessao(base, contexto, { tipo: "navegador", digest });
  await escreverArquivoWorkspaceSeguro(base, chaveNavegador(contexto, digest), JSON.stringify(recibo) + "\n", { sobrescrever: true });
  return recibo;
}

function orientarConcessaoNavegador(contexto: ContextoConcessao, digest: string, causa: string): DecisaoAgente {
  const arquivo = "sema-cua-" + digest.slice(0, 16) + ".json";
  const comando = "sema guard aprovar-navegador --sessao " + contexto.sessao
    + " --mudanca-id " + contexto.mudancaId + " --artefato-arquivo " + arquivo + " --json";
  return falha([
    "Chamada de navegador bloqueada: " + causa,
    "1. Agente: prepare o arquivo " + arquivo + " na raiz deste workspace, em JSON UTF-8, como objeto com o code exato e, somente se presentes na chamada, title e timeout_ms. Não altere nem reescreva os valores e não inclua segredos. Se o Guard não permitir gravar o arquivo, entregue o JSON completo ao operador para que ele o salve na raiz. Não versione o arquivo.",
    "2. Operador: revise o JSON, o endereço e o efeito pretendido. Se aprovar, execute em seu próprio terminal, na raiz deste workspace: " + comando,
    "3. Agente: aguarde a confirmação de sucesso desse comando (um “pode fazer” no chat não emite o recibo). Reenvie a mesma chamada uma vez, sem mudar code, title ou timeout_ms. A concessão é de uso único e expira em 15 minutos; outra chamada exige nova revisão.",
  ].join("\n"));
}

export async function decidirNavegadorAgente(base: string, sessao: string, entrada: unknown): Promise<DecisaoAgente> {
  if (!SESSAO.test(sessao) || !sessao.startsWith("codex:")) {
    return falha("CUA exige uma sessão Codex válida. 1. Abra ou retome um chat Codex no workspace governado. 2. Use o ID real fornecido pelo hook para vincular a mudança. 3. Repita a preparação da chamada nesse chat; não tente usar outro cliente como atalho.");
  }
  let contexto: ContextoConcessao;
  try {
    ({ contexto } = await contextoConcessao(base, sessao));
  } catch {
    return falha([
      "CUA bloqueada: esta sessão está sem vínculo de mudança válido ou o contrato/configuração mudou.",
      "1. Agente: execute sema docs-impacto com a intenção e o contrato afetado; confira os documentos listados e rode a chamada de finalizar indicada no resultado.",
      "2. Na raiz do workspace, execute sema guard vincular --sessao " + sessao + " --mudanca-id <id de docs-impacto> --alvo <tecnologia do projeto> --json, substituindo os dois campos pelo ID e alvo reais.",
      "3. Depois de vincular com sucesso, prepare novamente a chamada CUA; se exigir concessão, siga a instrução específica do novo bloqueio.",
    ].join("\n"));
  }
  let chamada: ReturnType<typeof chamadaExata>;
  try {
    chamada = chamadaExata(entrada);
  } catch {
    return falha("CUA bloqueada: o payload não é válido. 1. Prepare um objeto com code não vazio, title opcional e timeout_ms opcional (inteiro de 1 a 120000). 2. Retire campos extras e confirme o efeito pretendido. 3. Submeta a chamada corrigida e siga o pedido de concessão se aparecer.");
  }
  const { codigo, digest } = chamada;
  if (codigo === "await cua.rewriteDocumentation()" || codigo === "await cua.rewriteDocumentation();") {
    return permite("Consulta literal da documentação CUA vinculada à mudança.");
  }
  try {
    const indice = await lerJsonSeguro(base, chaveNavegador(contexto, digest)).catch((erro: unknown) => {
      if (ausente(erro)) return undefined;
      throw erro;
    }) as { concessao?: unknown } | undefined;
    if (!indice) return orientarConcessaoNavegador(contexto, digest, "não existe concessão para este payload exato.");
    const concessao = await carregarConcessao(base, contexto, indice.concessao);
    if (concessao.acao.tipo !== "navegador" || concessao.acao.digest !== digest) {
      return orientarConcessaoNavegador(contexto, digest, "a concessão existente não corresponde à chamada exata.");
    }
    await consumirConcessao(base, concessao.id);
    return permite("Concessão do operador consumida para esta chamada CUA.");
  } catch (erro) {
    const causa = erro instanceof Error && /já consumida/u.test(erro.message)
      ? "a concessão já foi consumida; não a reutilize."
      : "a concessão está expirada, ausente, incompatível ou não pôde ser verificada.";
    return orientarConcessaoNavegador(contexto, digest, causa);
  }
}

async function conferirArquivosRelease(base: string, arquivos: Array<[string, string]>) {
  for (const [caminho, esperado] of arquivos) {
    if (arquivoLiteral(base, caminho) !== caminho || !SHA.test(esperado)
      || await hashArquivoOperacao(base, caminho) !== esperado) {
      throw new Error("O script ou uma dependência mudou. Peça nova aprovação para a fase exata.");
    }
  }
}

export async function aprovarReleaseAgente(
  base: string, sessao: string, mudancaId: string, fase: string,
  arquivo: string, dependencias: readonly string[],
) {
  if (!faseReleaseValida(fase)) throw new Error("Escolha uma fase independente: audit, verify ou publish.");
  const { contexto, mudanca, contratos } = await contextoConcessao(base, sessao, mudancaId);
  const script = arquivoLiteral(base, arquivo);
  if (path.posix.basename(script) !== "release.py" || dependencias.length > 64) {
    throw new Error("Selecione um release.py no workspace e declare suas dependências revisadas.");
  }
  await validarVinculos(base, mudanca, contratos);
  const caminhos = [...new Set([script, ...dependencias.map((item) => arquivoLiteral(base, item))])];
  const arquivos = await Promise.all(caminhos.map(async (item): Promise<[string, string]> =>
    [item, await hashArquivoOperacao(base, item)]));
  const python = await localizarPythonRelease(base);
  return emitirConcessao(base, contexto, { tipo: "release", fase, script, arquivos, python, pythonHash: await hashPythonRelease(python) });
}

async function localizarPythonRelease(base: string) {
  const nomes = process.platform === "win32" ? ["python.exe"] : ["python3", "python"];
  for (const pasta of (process.env.PATH ?? "").split(path.delimiter).filter((valor) => path.isAbsolute(valor))) {
    for (const nome of nomes) {
      const candidato = await realpath(path.join(pasta, nome)).catch((erro: unknown) => {
        if (ausente(erro)) return undefined;
        throw erro;
      });
      if (!candidato || !(await lstat(candidato)).isFile()) continue;
      const relativo = path.relative(base, candidato);
      if (relativo === ".." || relativo.startsWith(".." + path.sep) || path.isAbsolute(relativo)) return candidato;
    }
  }
  throw new Error("Runtime Python externo ao workspace indisponível.");
}

async function hashPythonRelease(executavel: string) {
  const arquivo = await lstat(executavel);
  if (!path.isAbsolute(executavel) || !arquivo.isFile() || arquivo.size > 128 * 1024 * 1024
    || await realpath(executavel) !== executavel) {
    throw new Error("O executável Python da concessão precisa ser absoluto, canônico e regular.");
  }
  return hash(await readFile(executavel));
}

async function conferirPythonRelease(executavel: string, esperado: string) {
  if (await hashPythonRelease(executavel).catch(() => undefined) !== esperado) {
    throw new Error("O executável Python aprovado mudou ou ficou indisponível. Peça nova aprovação para a fase exata.");
  }
}

function resumoAuditRelease(stdout: string) {
  const erro = () => new Error("A fase audit não produziu o resumo JSON esperado. A concessão foi consumida.");
  if (Buffer.byteLength(stdout) > 64 * 1024) throw erro();
  let valor: unknown;
  try { valor = JSON.parse(stdout); } catch { throw erro(); }
  if (!valor || typeof valor !== "object" || Array.isArray(valor)) throw erro();
  const resumo = valor as Record<string, unknown>;
  const numero = (item: unknown): item is number => typeof item === "number" && Number.isSafeInteger(item) && item >= 0;
  const caminho = (item: unknown): item is string => typeof item === "string" && item.length <= 260
    && /^[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)*$/iu.test(item)
    && !item.split("/").some((parte) => parte === "." || parte === "..") && !controladorReservado(item);
  const caminhos = (item: unknown): item is string[] => Array.isArray(item) && item.length <= 128 && item.every(caminho);
  if (!numero(resumo.baseline_files) || !numero(resumo.dependencies_checked)
    || !caminhos(resumo.package) || !caminhos(resumo.preserved_installed)
    || (resumo.new_file !== null && !caminho(resumo.new_file)) || !caminho(resumo.installer_for_full_install)) {
    throw erro();
  }
  return {
    baseline_files: resumo.baseline_files, package: resumo.package, new_file: resumo.new_file,
    dependencies_checked: resumo.dependencies_checked, preserved_installed: resumo.preserved_installed,
    installer_for_full_install: resumo.installer_for_full_install,
  };
}

function diagnosticoRelease(erro: unknown): string {
  const resultado = erro as { code?: number | string; killed?: boolean; stderr?: string };
  const stderr = typeof resultado?.stderr === "string" ? resultado.stderr.slice(-8192) : "";
  const excecao = /^(?:[a-z_][\w.]*\.)?([A-Z][A-Za-z0-9_]*(?:Error|Exception))(?=:|$)/mu.exec(stderr)?.[1];
  const codigo = typeof resultado?.code === "number" ? "código " + resultado.code
    : resultado?.killed ? "execução interrompida" : "processo indisponível ou interrompido";
  return codigo + (excecao ? ", " + excecao : "");
}

export async function executarReleaseAgente(base: string, sessao: string, id: string) {
  const { contexto } = await contextoConcessao(base, sessao);
  const concessao = await carregarConcessao(base, contexto, id);
  const acao = concessao.acao;
  if (acao.tipo !== "release" || !faseReleaseValida(acao.fase) || typeof acao.script !== "string"
    || path.posix.basename(acao.script) !== "release.py" || typeof acao.python !== "string" || !path.isAbsolute(acao.python)
    || typeof acao.pythonHash !== "string" || !SHA.test(acao.pythonHash) || !Array.isArray(acao.arquivos)
    || acao.arquivos.length > 65 || !acao.arquivos.every((par) =>
      Array.isArray(par) && par.length === 2 && par.every((item) => typeof item === "string"))
    || !acao.arquivos.some(([caminho]) => caminho === acao.script)) {
    throw new Error("Concessão de release inválida.");
  }
  await conferirArquivosRelease(base, acao.arquivos);
  await conferirPythonRelease(acao.python, acao.pythonHash);
  await consumirConcessao(base, id);
  await conferirArquivosRelease(base, acao.arquivos);
  await conferirPythonRelease(acao.python, acao.pythonHash);
  let stdout: string;
  try {
    ({ stdout } = await EXECUTAR(acao.python, ["-I", "-B", path.join(base, acao.script), acao.fase], {
      cwd: base, shell: false, windowsHide: true, encoding: "utf8", timeout: 120_000, maxBuffer: 4 * 1024 * 1024,
    }));
  } catch (erro) {
    throw new Error("A fase " + acao.fase + " falhou após consumir a concessão (" + diagnosticoRelease(erro)
      + "). Confira o efeito e peça nova aprovação.");
  }
  return { fase: acao.fase, concessao: id, ...(acao.fase === "audit" ? { auditoria: resumoAuditRelease(stdout) } : {}) };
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

export async function vincularMudancaAgente(
  base: string, sessao: string, mudancaId: string, alvosExplicitos: readonly string[] = [],
  testesNodeExplicitos: readonly string[] = [],
) {
  arquivoSessao(sessao);
  const existente = await carregarVinculo(base, sessao);
  if (existente?.edicaoAutorizada && existente.mudancaId !== mudancaId) {
    const anterior = await carregarMudanca(base, existente.mudancaId);
    if (!existente.fechamento || existente.fechamento !== await hashFechamento(base, anterior, existente)) {
      throw new Error("Finalize a mudança anterior da sessão antes de vincular outra.");
    }
  }
  if (existente?.mudancaId === mudancaId) {
    await salvarVinculo(base, { ...existente, alvos: undefined, fechamento: undefined,
      cobertura: undefined, testesExecutados: undefined });
  }
  const configHash = await hashArquivoMudanca(base, CONFIG_PROJETO);
  const alvos = await alvosDaMudanca(base, alvosExplicitos);
  if (!alvos.length) {
    throw new Error("Declare a tecnologia com --alvo <tecnologia> em sema guard vincular ou em alvos de sema.config.json.");
  }
  const mudanca = await carregarMudanca(base, mudancaId);
  const docs = await documentacaoConferida(base, mudanca);
  if (!leituraProntaAntesDaEdicao(docs)) throw new Error("Declare as leituras obrigatórias com sema finalizar-mudanca antes de vincular.");
  const contratos = contratosDaMudanca(mudanca, docs);
  const contratoHash = await hashContratos(base, contratos);
  const destinos = await validarVinculos(base, mudanca, contratos);
  if (testesNodeExplicitos.length && !alvos.some(alvoNode)) {
    throw new Error("Declare javascript ou typescript para selecionar testes Node.");
  }
  const testesNode = alvos.some(alvoNode) ? [...new Set([
    ...[...destinos].filter((arquivo) => arquivoTesteNode(arquivo) && !controladorReservado(arquivo)),
    ...testesNodeExplicitos.map((arquivo) => arquivoLiteral(base, arquivo)),
  ])].sort() : [];
  if (testesNode.length > 64 || !testesNode.every(arquivoTesteNode)) {
    throw new Error("Selecione até 64 arquivos literais .test.js, .test.cjs ou .test.mjs.");
  }
  await Promise.all(testesNode.map((arquivo) => hashArquivoOperacao(base, arquivo)));
  const scaffold = PASTA_ESTADO + "/gerado/" + mudanca.id;
  const compilacoes: Array<{ contrato: string; alvo: AlvoGeracao; saida: string }> = [];
  for (const [indice, contrato] of contratos.entries()) {
    await validarComDrift(base, contrato);
    const alvo = mudanca.arquivosAlvo.find((a) => !a.toLowerCase().endsWith(".sema")) ?? contrato;
    const impacto = await executarGate(base, "impacto", contrato, "--alvo", alvo, "--mudanca", mudanca.intencao) as { sucesso?: boolean };
    if (impacto?.sucesso !== true) throw new Error("Análise de impacto não concluída.");
    for (const tecnologia of alvos) {
      const saida = scaffold + "/" + indice + "/" + tecnologia;
      await validarDestinosEscritaWorkspace(base, [saida + "/manifesto.json"]);
      try {
        await executarGate(base, "compilar", contrato, "--alvo", tecnologia, "--saida", saida);
      } catch {
        throw new Error("Falha ao compilar " + contrato + " para " + tecnologia
          + ". Confira o contrato e a compatibilidade do framework e repita sema guard vincular.");
      }
      compilacoes.push({ contrato, alvo: tecnologia, saida });
    }
  }
  if (await hashArquivoMudanca(base, CONFIG_PROJETO) !== configHash
    || await hashContratos(base, contratos) !== contratoHash) {
    throw new Error("Contrato ou configuração mudaram durante a compilação. Repita sema guard vincular.");
  }
  await salvarVinculo(base, {
    schema: "sema.agente-mudanca/v1", sessao, mudancaId, contratoHash, configHash, alvos, testesNode,
    alvosExplicitos: alvosExplicitos.length > 0,
    edicaoAutorizada: existente?.edicaoAutorizada === true && existente.mudancaId === mudancaId,
  });
  return { scaffold, mudancaId, alvos, compilacoes, testesNode };
}

async function hashFechamento(base: string, mudanca: ChangeScope, vinculo: VinculoAgente): Promise<string> {
  const arquivos = await Promise.all(mudanca.arquivosAlvo.map(async (arquivo) => {
    await validarDestinosEscritaWorkspace(base, [arquivo]);
    return [arquivo, hash(await readFile(path.join(base, arquivo)))];
  }));
  const docs = await documentacaoConferida(base, mudanca);
  if (!docs.sucesso) throw new Error("Há documentos obrigatórios ausentes ou com leitura vencida.");
  const politicaHash = await hashArquivoMudanca(base, ARQUIVO_POLITICA).catch((erro: unknown) => {
    if (ausente(erro)) return null;
    throw erro;
  });
  const estado: unknown[] = ["cobertura-por-alvo/v2", arquivos, await hashContratos(base, contratosDaMudanca(mudanca, docs)),
    mudanca.leiturasDeclaradas, politicaHash];
  if (vinculo.alvos || !politicaHash) {
    const manifestoHash = await hashArquivoMudanca(base, "package.json").catch((erro: unknown) => {
      if (ausente(erro)) return null;
      throw erro;
    });
    estado.push(vinculo.alvos, vinculo.alvosExplicitos, await hashArquivoMudanca(base, CONFIG_PROJETO), manifestoHash);
  }
  estado.push(await Promise.all((vinculo.testesNode ?? []).map(async (arquivo) =>
    [arquivo, await hashArquivoOperacao(base, arquivo)])));
  return hash(JSON.stringify(estado));
}

function comandoFechamento(sessao: string): string {
  return "sema guard fechar --sessao " + sessao + " --json";
}

function diagnosticoDoRunner(stdout = "", stderr = ""): string {
  const linhas = (stderr + "\n" + stdout).replace(/\x1b\[[0-?]*[ -/]*[@-~]/gu, "").split(/\r?\n/u);
  const relevantes = linhas.flatMap((linha) => {
    const assinatura = /^(?:FAILED [\w./:\\[\]-]+|test [\w:.-]+ \.\.\. FAILED|thread '[\w:. -]+' panicked at [\w./:\\-]+:\d+:\d+|error\[E\d{4}\]: [^\r\n]+|ERROR (?:collecting )?[\w./:\\-]+|E\s+(?:ModuleNotFoundError|ImportError|SyntaxError|IndentationError): [^\r\n]+|ERROR: (?:file or directory not found|usage error)|not ok \d+ - [^\r\n]+|[^\r\n]+error TS\d{4}: [^\r\n]+)/u.exec(linha.trim());
    if (!assinatura) return [];
    const texto = assinatura[0].replace(/[\p{Cc}\p{Cf}]/gu, "")
      .replace(/(^|[\s"'(])(?:[a-z]:[\\/]|\/)[^\s:"']+/giu, "$1[caminho]")
      .replace(/(?:token|password|passwd|senha|secret|api[_-]?key)\s*[:=]\s*\S+/giu, "[credencial omitida]");
    return [texto.slice(0, 240)];
  });
  return [...new Set(relevantes)].slice(0, 4).join("\n");
}

async function localizarNpmCli(): Promise<string | undefined> {
  const bin = path.dirname(await realpath(process.execPath));
  const candidatos = [
    path.join(bin, "node_modules", "npm", "bin", "npm-cli.js"),
    path.join(bin, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
    path.join(bin, "npm"),
  ];
  for (const candidato of candidatos) {
    const real = await realpath(candidato).catch((erro: unknown) => {
      if (ausente(erro)) return undefined;
      throw erro;
    });
    if (real && path.basename(real) === "npm-cli.js" && (await lstat(real)).isFile()) return real;
  }
  return undefined;
}

async function resolverPytestProjeto(base: string) {
  const python = resolverExecucaoPython();
  const modulo = python && [...python.argumentosBase, "-m", "pytest"];
  const pytest = python && modulo && comandoDisponivel(python.comando, [...modulo, "--version"], false)
    ? { comando: python.comando, argumentosBase: modulo, rotulo: python.rotulo + " -m pytest" }
    : resolverExecucaoPytest();
  if (!pytest) return undefined;

  // Preserve descoberta de projetos com configuração própria. Em projetos sem
  // configuração, uma pasta tests na raiz delimita a suíte do aplicativo.
  const configs = ["pytest.ini", ".pytest.ini", "pyproject.toml", "tox.ini", "setup.cfg"];
  if ((await Promise.all(configs.map((arquivo) => arquivoRaizExiste(base, arquivo)))).some(Boolean)) return pytest;
  const pastaTestes = await lstat(path.join(base, "tests")).catch((erro: unknown) => {
    if (ausente(erro)) return undefined;
    throw erro;
  });
  if (!pastaTestes?.isDirectory()) return pytest;
  return { ...pytest, argumentosBase: [...pytest.argumentosBase, "tests"], rotulo: pytest.rotulo + " tests" };
}

async function executarTestesAgente(
  base: string, sessao: string, etapas: readonly EtapaAutomatica[], politica: PoliticaAgente,
  alvos: readonly AlvoGeracao[], explicitos: boolean, testesNode: readonly string[],
) {
  const cobertura: CoberturaAlvo[] = alvos.map((alvo) => ({ alvo, estado: "sem_runner", comandos: [] }));
  const testes: string[] = [];
  const gruposNode = alvos.filter(alvoNode);
  const runners: Array<{
    exe: string; args: string[]; rotulo: string; alvos: AlvoGeracao[];
    timeout?: number; build?: boolean;
  }> = [];
  if (politica.teste) {
    const [exe, ...args] = politica.teste;
    const executaveis = alvos.filter(alvoExecutavel);
    const cobertos = executaveis.length === 1 || executaveis.every(alvoNode) ? executaveis : [];
    runners.push({ exe, args, rotulo: "teste configurado do projeto", alvos: cobertos });
  } else {
    const npm = etapas.includes("teste-node") ? await localizarNpmCli() : undefined;
    for (const etapa of etapas) {
      if (npm && (etapa === "build-node" || etapa === "teste-node")) {
        const args = etapa === "build-node" ? [npm, "run", "build"] : [npm, "test"];
        runners.push({ exe: process.execPath, args, rotulo: COMANDOS_AUTOMATICOS[etapa],
          alvos: gruposNode, build: etapa === "build-node", timeout: 600_000 });
      }
      if (etapa === "arquivos-node") runners.push({
        // The diagnostics parser consumes TAP; Node's default reporter varies by version.
        exe: process.execPath, args: ["--test", "--test-reporter=tap", "--", ...testesNode.map((arquivo) => path.join(base, arquivo))],
        rotulo: COMANDOS_AUTOMATICOS[etapa], alvos: gruposNode,
      });
      if (etapa === "rust") runners.push({ exe: "cargo", args: ["test"], rotulo: COMANDOS_AUTOMATICOS.rust, alvos: ["rust"] });
      if (etapa === "python") {
        const pytest = await resolverPytestProjeto(base);
        if (pytest) runners.push({ exe: pytest.comando, args: pytest.argumentosBase, rotulo: pytest.rotulo, alvos: ["python"] });
      }
    }
  }
  for (const alvo of cobertura) {
    alvo.comandos = runners.filter((runner) => runner.alvos.includes(alvo.alvo)).map((runner) => runner.rotulo);
    if (alvo.comandos.length) alvo.estado = "nao_executado";
  }
  const ambiente = { ...process.env };
  delete ambiente.NODE_TEST_CONTEXT;
  for (const { exe, args, rotulo, alvos: cobertos, build, timeout = 120_000 } of runners) {
    const resultados = cobertura.filter(({ alvo }) => cobertos.includes(alvo));
    try {
      await EXECUTAR(exe, args, {
        cwd: base, env: ambiente, encoding: "utf8", timeout, maxBuffer: 4 * 1024 * 1024, windowsHide: true, shell: false,
      });
      testes.push(rotulo);
      if (!build) resultados.forEach((alvo) => { alvo.estado = "testado"; });
    } catch (erro) {
      const { code, killed, signal, stdout, stderr } = erro as {
        code?: string | number; killed?: boolean; signal?: string; stdout?: string; stderr?: string;
      };
      const causa = ausente(erro) ? "executável indisponível. Ative a ferramenta de teste no ambiente do projeto"
        : killed ? "execução interrompida. Verifique o limite de tempo ou de saída do runner"
        : typeof code === "number" ? "código de saída " + code + ". Corrija as falhas mostradas pelo runner"
        : "execução abortada" + (signal ? " por " + signal : "") + ". Verifique o ambiente de testes";
      const diagnostico = diagnosticoDoRunner(stdout, stderr);
      resultados.forEach((alvo) => { alvo.estado = ausente(erro) ? "sem_runner" : "falhou"; });
      throw new FechamentoPendente("Mudança pendente. " + rotulo + " falhou: " + causa + "."
        + (diagnostico ? "\n" + diagnostico : "")
        + "\nRepita " + comandoFechamento(sessao) + ".", testes, cobertura);
    }
  }
  const faltantes = explicitos ? cobertura.filter(({ alvo, estado }) => alvoExecutavel(alvo) && estado !== "testado") : [];
  if (faltantes.length || !testes.length) {
    const instrucao = faltantes.length
      ? "Falta evidência de teste para " + faltantes.map(({ alvo }) => alvo).join(", ")
        + ". Confira os runners e, para Node, o package.json e os testes declarados no vínculo."
      : CONFIGURAR_TESTE_AGENTE;
    throw new FechamentoPendente("Mudança pendente. " + instrucao
      + " Repita " + comandoFechamento(sessao) + ".", testes, cobertura);
  }
  return { testes, cobertura };
}

export async function fecharMudancaAgente(base: string, sessao: string) {
  const reg = await carregarVinculo(base, sessao);
  if (!reg) throw new Error("Sessão sem mudança vinculada.");
  if (reg.fechamento || reg.cobertura) await salvarVinculo(base, {
    ...reg, fechamento: undefined, cobertura: undefined, testesExecutados: undefined,
  });
  const mudanca = await carregarMudanca(base, reg.mudancaId);
  if (reg.configHash && (!reg.alvos || reg.configHash !== await hashArquivoMudanca(base, CONFIG_PROJETO))) {
    throw new Error("A evidência de compilação precisa ser refeita. Repita sema guard vincular antes de fechar.");
  }
  const antes = await hashFechamento(base, mudanca, reg);
  const workspace = await localizarPoliticaAgente(base);
  if (workspace?.base !== base) throw new Error("A configuração do workspace mudou durante o fechamento.");
  const { politica } = workspace;
  const alvos = reg.alvos ?? await alvosDaMudanca(base, []);
  const explicitos = reg.alvosExplicitos ?? reg.alvos !== undefined;
  const etapas = politica.teste ? [] : await etapasAutomaticas(base, alvos, reg.testesNode, explicitos);
  const docs = await documentacaoConferida(base, mudanca);
  for (const contrato of contratosDaMudanca(mudanca, docs)) await validarComDrift(base, contrato);
  const resultado = await executarTestesAgente(base, sessao, etapas, politica, alvos, explicitos, reg.testesNode ?? [])
    .catch((erro: unknown) => {
      if (!(erro instanceof FechamentoPendente)) throw erro;
      return { testes: erro.testes, cobertura: erro.cobertura, erro };
    });
  const atual = await carregarVinculo(base, sessao);
  const semRecibo = (v: VinculoAgente) => JSON.stringify({ ...v,
    fechamento: undefined, cobertura: undefined, testesExecutados: undefined });
  if (!atual || semRecibo(atual) !== semRecibo(reg)
    || await hashFechamento(base, mudanca, reg) !== antes) {
    throw new Error("Os arquivos ou a sessão mudaram durante a validação. Repita " + comandoFechamento(sessao) + ".");
  }
  await salvarVinculo(base, {
    ...atual, cobertura: resultado.cobertura, testesExecutados: resultado.testes,
    fechamento: "erro" in resultado ? undefined : antes,
  });
  if ("erro" in resultado) throw resultado.erro;
  return resultado;
}

export async function decidirOperacaoAgente(
  base: string, sessao: string, fase: "editar" | "finalizar", arquivos: readonly string[] = [],
  fecharNoCliente = false,
  antesDeAdmitirEdicao?: () => Promise<void>,
): Promise<DecisaoAgente> {
  const vinculo = await carregarVinculo(base, sessao);
  if (fase === "finalizar" && !vinculo?.edicaoAutorizada) return permite("Nenhuma edição admitida nesta sessão.");
  if (!vinculo) return falha("Abra docs-impacto e vincule a mudança à sessão antes da edição.");
  const mudanca = await carregarMudanca(base, vinculo.mudancaId);
  if (fase === "finalizar") {
    const workspace = await localizarPoliticaAgente(base);
    const automaticos = workspace?.politica.teste ? []
      : await etapasAutomaticas(base, vinculo.alvos ?? await alvosDaMudanca(base, []), vinculo.testesNode,
        vinculo.alvosExplicitos ?? vinculo.alvos !== undefined);
    if (!workspace?.politica.teste && !automaticos.length) {
      return falha(CONFIGURAR_TESTE_AGENTE + " Confira a cobertura com " + comandoFechamento(sessao) + ".");
    }
    if (vinculo.fechamento && vinculo.fechamento === await hashFechamento(base, mudanca, vinculo)) {
      return permite("Validação, drift, testes e documentos atuais.");
    }
    if (fecharNoCliente && workspace && !workspace.politica.teste && automaticos.length) {
      try {
        await fecharMudancaAgente(base, sessao);
        return permite("Validação, drift, testes e documentos atuais.");
      } catch (erro) {
        const mensagem = erro instanceof Error && !("code" in erro) ? erro.message : "Gate indisponível.";
        return falha(mensagem.includes(comandoFechamento(sessao)) ? mensagem
          : "Mudança pendente. " + mensagem + " Repita " + comandoFechamento(sessao) + ".");
      }
    }
    const testes = automaticos.length ? " O Guard executará " + automaticos.map((etapa) => COMANDOS_AUTOMATICOS[etapa]).join(" e ") + "." : "";
    return falha("Execute " + comandoFechamento(sessao) + " antes de concluir." + testes);
  }

  const destinos = normalizarEscopo(base, [...arquivos]);
  if (!destinos.length || destinos.some((a) => controladorReservado(a) || !mudanca.arquivosAlvo.includes(a))) {
    return falha("Destino fora do escopo autorizado ou reservado ao controle do Sema. Próximo passo: confira o arquivo via leitura nativa. Se estiver fora do vínculo, peça ao operador para aprovar o novo escopo; se for gerenciado, use o fluxo Sema correspondente.");
  }
  await validarDestinosEscritaWorkspace(base, destinos);
  const docs = await documentacaoConferida(base, mudanca);
  if (!vinculo.alvos || vinculo.configHash !== await hashArquivoMudanca(base, CONFIG_PROJETO)
    || !leituraProntaAntesDaEdicao(docs) || vinculo.contratoHash !== await hashContratos(base, contratosDaMudanca(mudanca, docs))) {
    return falha("Atualize a evidência de tecnologia, contrato e documentos com sema guard vincular antes de editar.");
  }
  await antesDeAdmitirEdicao?.();
  await salvarVinculo(base, { ...vinculo, edicaoAutorizada: true, fechamento: undefined,
    cobertura: undefined, testesExecutados: undefined });
  return permite("Destino conferido com a mudança e a sessão vinculadas.");
}
