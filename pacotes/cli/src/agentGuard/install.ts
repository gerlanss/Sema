// SEMA-GOVERNED: sema.produto.governanca_ia.execucao
// Descrição: instala adaptadores nas superfícies públicas dos agentes e distingue configuração de ativação.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import {
  caminhoContido,
  escreverArquivoAtomico,
  lerArquivoSeguro,
  validarArquivoRegular,
  validarCadeiaExistente,
} from "../distribuicao/filesystemGlobal.js";
import { comLockDistribuicaoGlobal } from "../distribuicao/lockGlobal.js";

export interface OpcoesInstalacaoAgentes {
  diretorioUsuario: string;
  plataforma: NodeJS.Platform;
  executavelNode: string;
  raizPacote: string;
  ambiente?: NodeJS.ProcessEnv;
}

type Agente = "codex" | "opencode" | "harness" | "bionic";
type Estado =
  | "CONFIGURADO"
  | "PENDENTE_CONFIANCA"
  | "VERSAO_SEM_INTERCEPTACAO_CONFIRMADA"
  | "SEM_INTERCEPTACAO_NATIVA"
  | "NAO_DETECTADO"
  | "CONFLITO_CONFIGURACAO"
  | "ERRO_CONFIGURACAO";

interface EstadoIntegracao {
  agente: Agente;
  estado: Estado;
  alterado: boolean;
  bloqueio_ativo: false;
  motivo: string;
}

type Contexto = Omit<OpcoesInstalacaoAgentes, "ambiente"> & { ambiente: NodeJS.ProcessEnv };

const executar = promisify(execFile);
const limiteConfiguracao = 1024 * 1024;
const eventosCodex = ["SessionStart", "PreToolUse", "Stop"] as const;
const marcadorCodex = "Sema agent governance (managed)";
const marcadorOpenCode = "// SEMA-MANAGED: agent-governance/opencode-v1";
const marcadorHarness = "# SEMA-MANAGED: agent-governance/deepseek-harness-v1";

function resultado(agente: Agente, estado: Estado, motivo: string, alterado = false): EstadoIntegracao {
  return { agente, estado, motivo, alterado, bloqueio_ativo: false };
}

async function existe(caminho: string, diretorio = false): Promise<boolean> {
  try {
    const info = await stat(caminho);
    return diretorio ? info.isDirectory() : info.isFile();
  } catch {
    return false;
  }
}

async function programa(c: Contexto, nome: string): Promise<string | undefined> {
  const entradas = (c.ambiente.PATH ?? c.ambiente.Path ?? "")
    .split(path.delimiter)
    .map((entrada) => entrada.replace(/^"(.*)"$/u, "$1"))
    .filter((entrada) => path.isAbsolute(entrada));
  const extensoes = c.plataforma === "win32" ? [".exe", ".cmd", ".bat"] : [""];
  for (const pasta of entradas) {
    for (const extensao of extensoes) {
      const candidato = path.join(pasta, nome + extensao);
      if (await existe(candidato)) return candidato;
    }
  }
  return undefined;
}

async function versaoPrograma(c: Contexto, executavel: string | undefined): Promise<string | undefined> {
  if (!executavel || c.plataforma !== process.platform) return undefined;
  try {
    const opcoes = {
      env: c.ambiente,
      cwd: c.diretorioUsuario,
      windowsHide: true,
      timeout: 2500,
      maxBuffer: 4096,
    };
    const shimWindows = c.plataforma === "win32" && /\.(cmd|bat)$/iu.test(executavel);
    const comspec = c.ambiente.ComSpec ?? c.ambiente.COMSPEC;
    if (shimWindows && (!comspec || !path.isAbsolute(comspec) || /[%!"\r\n]/u.test(executavel))) {
      return undefined;
    }
    // O shim recebe apenas o argumento fixo --version, sem texto controlado pelo agente.
    const { stdout } = shimWindows
      ? await executar(comspec!, ["/d", "/s", "/v:off", "/c", '""' + executavel + '" --version"'], {
        ...opcoes, windowsVerbatimArguments: true,
      })
      : await executar(executavel, ["--version"], opcoes);
    return /^(?:codex-cli\s+|dsh\s+)?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/u.exec(stdout.trim())?.[1];
  } catch {
    return undefined;
  }
}

function codexBloqueiaFalhas(versao: string | undefined): boolean {
  const partes = /^(\d+)\.(\d+)\.(\d+)$/u.exec(versao ?? "");
  return partes !== null && (Number(partes[1]) > 0 || Number(partes[2]) >= 173);
}

function harnessTemToolGuard(versao: string | undefined): boolean {
  const partes = /^(\d+)\.(\d+)\.(\d+)(?:-alpha\.(\d+))?$/u.exec(versao ?? "");
  if (!partes) return false;
  const [, major, minor, patch, alpha] = partes;
  return Number(major) > 0 || Number(minor) > 2 || (
    Number(minor) === 2 && (
      Number(patch) > 3 || (Number(patch) === 3 && (alpha === undefined || Number(alpha) >= 2))
    )
  );
}

function pastaConfig(c: Contexto, variavel: string, padrao: string): string {
  const configurado = c.ambiente[variavel];
  if (configurado && !path.isAbsolute(configurado)) throw new Error("config_root_invalida");
  const pasta = path.resolve(configurado || path.join(c.diretorioUsuario, padrao));
  if (!caminhoContido(c.diretorioUsuario, pasta)) throw new Error("config_fora_do_usuario");
  return pasta;
}

async function lerConfiguracao(home: string, destino: string): Promise<string | undefined> {
  try {
    await validarCadeiaExistente(home, path.dirname(destino));
    return (await lerArquivoSeguro(destino, limiteConfiguracao, home)).toString("utf8");
  } catch (erro) {
    if ((erro as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw erro;
  }
}

async function escreverConfiguracao(
  home: string,
  destino: string,
  antes: string | undefined,
  depois: string,
): Promise<boolean> {
  if (antes === depois) return false;
  if (antes !== await lerConfiguracao(home, destino)) {
    throw new Error("config_modificada_concorrentemente");
  }
  await escreverArquivoAtomico(home, destino, depois, 0o600);
  return true;
}

async function adaptador(c: Contexto, agente: Exclude<Agente, "bionic">): Promise<string> {
  const entrada = path.join(c.raizPacote, "dist", "agentGuard", agente + ".js");
  await validarCadeiaExistente(c.raizPacote, path.dirname(entrada));
  await validarArquivoRegular(entrada, c.raizPacote);
  return entrada;
}

function objeto(valor: unknown): valor is Record<string, unknown> {
  return valor !== null && typeof valor === "object" && !Array.isArray(valor);
}

function shellLiteral(valor: string): string {
  return "'" + valor.replaceAll("'", "'\\''") + "'";
}

function powerShellLiteral(valor: string): string {
  return "'" + valor.replaceAll("'", "''") + "'";
}

function grupoNossoCodex(grupo: unknown): boolean {
  if (!objeto(grupo) || !Array.isArray(grupo.hooks)) return false;
  return grupo.hooks.some((hook: unknown) => objeto(hook) && hook.statusMessage === marcadorCodex);
}

function grupoCodexPodeAtualizar(grupo: unknown): boolean {
  if (!objeto(grupo) || Object.keys(grupo).length !== 1 || !Array.isArray(grupo.hooks)
    || grupo.hooks.length !== 1) return false;
  const hook: unknown = grupo.hooks[0];
  return objeto(hook) && hook.type === "command"
    && hook.timeout === 20
    && hook.statusMessage === marcadorCodex
    && typeof hook.command === "string"
    && /\/agentGuard\/codex\.js'(?: (?:SessionStart|PreToolUse|Stop) [a-f0-9]{64})?$/u.test(hook.command)
    && (hook.commandWindows === undefined
      || (typeof hook.commandWindows === "string" && /\\agentGuard\\codex\.js'(?: (?:SessionStart|PreToolUse|Stop) [a-f0-9]{64})?$/u.test(hook.commandWindows)))
    && (hook.onFailure === undefined || hook.onFailure === "block")
    && Object.keys(hook).every((chave) => (
      ["type", "timeout", "statusMessage", "command", "commandWindows", "onFailure"].includes(chave)
    ));
}

async function configurarCodex(c: Contexto): Promise<EstadoIntegracao> {
  const raiz = pastaConfig(c, "CODEX_HOME", ".codex");
  const cli = await programa(c, "codex");
  if (!cli && !await existe(path.join(raiz, "config.toml"))) {
    return resultado("codex", "NAO_DETECTADO", "codex_ausente");
  }
  const caminho = await adaptador(c, "codex");
  const recibo = createHash("sha256")
    .update(await lerArquivoSeguro(caminho, limiteConfiguracao, c.raizPacote))
    .update(await lerArquivoSeguro(path.join(c.raizPacote, "package.json"), limiteConfiguracao, c.raizPacote))
    .digest("hex");
  const destino = path.join(raiz, "hooks.json");
  const antes = await lerConfiguracao(c.diretorioUsuario, destino);
  let conteudo: unknown;
  try {
    conteudo = antes === undefined ? {} : JSON.parse(antes.replace(/^\uFEFF/u, ""));
  } catch {
    return resultado("codex", "CONFLITO_CONFIGURACAO", "hooks_json_invalido_preservado");
  }
  if (!objeto(conteudo) || (conteudo.hooks !== undefined && !objeto(conteudo.hooks))) {
    return resultado("codex", "CONFLITO_CONFIGURACAO", "formato_hooks_preservado");
  }
  const hooks: Record<string, unknown> = objeto(conteudo.hooks) ? { ...conteudo.hooks } : {};
  const bloqueiaFalhas = codexBloqueiaFalhas(await versaoPrograma(c, cli));
  let precisaEscrever = antes === undefined;
  for (const evento of eventosCodex) {
    const existentes = hooks[evento];
    if (existentes !== undefined && !Array.isArray(existentes)) {
      return resultado("codex", "CONFLITO_CONFIGURACAO", "grupos_hooks_preservados");
    }
    const grupos: unknown[] = existentes ?? [];
    const nossos = grupos.filter(grupoNossoCodex);
    const argumentos = " " + evento + " " + recibo;
    const proximo = {
      hooks: [{
        type: "command",
        command: shellLiteral(c.executavelNode.replaceAll("\\", "/")) + " " + shellLiteral(caminho.replaceAll("\\", "/")) + argumentos,
        ...(c.plataforma === "win32" ? {
          commandWindows: "& " + powerShellLiteral(c.executavelNode) + " " + powerShellLiteral(caminho) + argumentos,
        } : {}),
        timeout: 20,
        statusMessage: marcadorCodex,
        ...(bloqueiaFalhas && evento !== "SessionStart" ? { onFailure: "block" } : {}),
      }],
    };
    if (nossos.length > 1 || (nossos.length === 1 && !grupoCodexPodeAtualizar(nossos[0]))) {
      return resultado("codex", "CONFLITO_CONFIGURACAO", "hook_sema_modificado_preservado");
    }
    if (nossos.length === 0) {
      hooks[evento] = [...grupos, proximo];
      precisaEscrever = true;
    } else if (JSON.stringify(nossos[0]) !== JSON.stringify(proximo)) {
      hooks[evento] = grupos.map((grupo) => grupo === nossos[0] ? proximo : grupo);
      precisaEscrever = true;
    }
  }
  const alterado = precisaEscrever && await escreverConfiguracao(
    c.diretorioUsuario, destino, antes, JSON.stringify({ ...conteudo, hooks }, null, 2) + "\n",
  );
  return resultado("codex", "PENDENTE_CONFIANCA", bloqueiaFalhas
    ? "revisar_hooks_no_codex"
    : "revisar_hooks_no_codex_falha_do_runtime_nao_bloqueada", alterado);
}

async function configurarOpenCode(c: Contexto): Promise<EstadoIntegracao> {
  const raiz = c.ambiente.OPENCODE_CONFIG_DIR
    ? pastaConfig(c, "OPENCODE_CONFIG_DIR", ".config/opencode")
    : path.join(pastaConfig(c, "XDG_CONFIG_HOME", ".config"), "opencode");
  if (!await programa(c, "opencode") && !await existe(raiz, true)) {
    return resultado("opencode", "NAO_DETECTADO", "opencode_ausente");
  }
  const arquivo = await adaptador(c, "opencode");
  const destino = path.join(raiz, "plugins", "sema-governance.js");
  const antes = await lerConfiguracao(c.diretorioUsuario, destino);
  const conteudo = marcadorOpenCode + "\nimport { OpenCodeSema } from "
    + JSON.stringify(pathToFileURL(arquivo).href) + ";\n"
    + "export default (input) => OpenCodeSema(input, { executavelNode: "
    + JSON.stringify(c.executavelNode) + " });\n";
  const delegadoGerenciado = /^\/\/ SEMA-MANAGED: agent-governance\/opencode-v1\r?\nimport \{ OpenCodeSema \} from "file:[^"\r\n]+\/agentGuard\/opencode\.js";\r?\nexport default \(input\) => OpenCodeSema\(input, \{ executavelNode: "(?:[^"\r\n\\]|\\.)+" \}\);\r?\n$/u;
  const legadoGerenciado = /^\/\/ SEMA-MANAGED: agent-governance\/opencode-v1\r?\nexport \{ OpenCodeSema as default \} from "file:[^"\r\n]+\/agentGuard\/opencode\.js";\r?\n$/u;
  if (antes !== undefined && !delegadoGerenciado.test(antes) && !legadoGerenciado.test(antes)) {
    return resultado("opencode", "CONFLITO_CONFIGURACAO", "plug_in_usuario_preservado");
  }
  const alterado = await escreverConfiguracao(c.diretorioUsuario, destino, antes, conteudo);
  return resultado("opencode", "CONFIGURADO", "reabrir_opencode_e_validar_cobertura", alterado);
}

async function configurarHarness(c: Contexto): Promise<EstadoIntegracao> {
  const raiz = pastaConfig(c, "DSH_HOME", ".dsh");
  const cli = await programa(c, "dsh");
  if (!cli && !await existe(path.join(raiz, "profiles"), true)) {
    return resultado("harness", "NAO_DETECTADO", "harness_ausente");
  }
  if (!harnessTemToolGuard(await versaoPrograma(c, cli))) {
    return resultado("harness", "VERSAO_SEM_INTERCEPTACAO_CONFIRMADA", "toolguard_nao_confirmado_na_cli_detectada");
  }
  const arquivo = await adaptador(c, "harness");
  const destino = path.join(raiz, "cordis.patch.yml");
  const antes = await lerConfiguracao(c.diretorioUsuario, destino);
  const conteudo = marcadorHarness + "\n- insert:\n    - id: sema-governance\n      name: "
    + JSON.stringify(pathToFileURL(arquivo).href) + "\n";
  const padraoGerenciado = /^# SEMA-MANAGED: agent-governance\/deepseek-harness-v1\r?\n- insert:\r?\n    - id: sema-governance\r?\n      name: "file:[^"\r\n]+\/agentGuard\/harness\.js"\r?\n$/u;
  if (antes !== undefined && !padraoGerenciado.test(antes)) {
    return resultado("harness", "CONFLITO_CONFIGURACAO", "patch_global_usuario_preservado");
  }
  const alterado = await escreverConfiguracao(c.diretorioUsuario, destino, antes, conteudo);
  return resultado("harness", "CONFIGURADO", "reabrir_harness_e_validar_cobertura", alterado);
}

async function identificarBionic(c: Contexto): Promise<EstadoIntegracao> {
  const alvos = c.plataforma === "win32"
    ? [
        path.join(c.diretorioUsuario, "AppData", "Local", "Programs", "Bionic"),
        path.join(c.diretorioUsuario, "AppData", "Roaming", "Bionic"),
      ]
    : c.plataforma === "darwin"
      ? ["/Applications/Bionic.app", path.join(c.diretorioUsuario, "Applications", "Bionic.app")]
      : [path.join(pastaConfig(c, "XDG_CONFIG_HOME", ".config"), "Bionic")];
  const detectado = (await programa(c, "bionic")) || (await Promise.all(alvos.map((alvo) => existe(alvo, true)))).includes(true);
  return detectado
    ? resultado("bionic", "SEM_INTERCEPTACAO_NATIVA", "interface_publica_de_bloqueio_nao_confirmada")
    : resultado("bionic", "NAO_DETECTADO", "bionic_ausente");
}

const configuradores = {
  codex: configurarCodex,
  opencode: configurarOpenCode,
  harness: configurarHarness,
  bionic: identificarBionic,
} satisfies Record<Agente, (c: Contexto) => Promise<EstadoIntegracao>>;

export async function instalarIntegracoesAgente(opcoes: OpcoesInstalacaoAgentes): Promise<EstadoIntegracao[]> {
  return comLockDistribuicaoGlobal(opcoes, async ({ diretorioUsuario }) => {
    const contexto: Contexto = {
      ...opcoes,
      diretorioUsuario,
      raizPacote: await realpath(opcoes.raizPacote),
      executavelNode: await realpath(opcoes.executavelNode),
      ambiente: opcoes.ambiente ?? process.env,
    };
    const estados: EstadoIntegracao[] = [];
    for (const agente of Object.keys(configuradores) as Agente[]) {
      try {
        estados.push(await configuradores[agente](contexto));
      } catch {
        estados.push(resultado(agente, "ERRO_CONFIGURACAO", "destino_ou_adaptador_invalido_preservado"));
      }
    }
    return estados;
  });
}
