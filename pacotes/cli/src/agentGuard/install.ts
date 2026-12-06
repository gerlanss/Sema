// SEMA-GOVERNED: sema.produto.governanca_ia.execucao
// Descrição: instala adaptadores nas superfícies públicas dos agentes e distingue configuração de ativação.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual, promisify } from "node:util";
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

type Agente = "codex" | "opencode" | "harness" | "bionic" | "claude";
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
const eventosHooksAgente = ["SessionStart", "PreToolUse", "Stop"] as const;
const marcadorCodex = "Sema agent governance (managed)";
const marcadorClaude = "Sema agent governance (managed)";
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

async function versaoPrograma(c: Contexto, executavel: string | undefined, rotulo?: "Claude Code"): Promise<string | undefined> {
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
    const linha = rotulo === "Claude Code" ? stdout.trim().replace(/\s+\(Claude Code\)$/u, "") : stdout.trim();
    return /^(?:codex-cli\s+|dsh\s+)?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/u.exec(linha)?.[1];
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

async function lerConfiguracaoBytes(home: string, destino: string): Promise<Buffer | undefined> {
  try {
    await validarCadeiaExistente(home, path.dirname(destino));
    return await lerArquivoSeguro(destino, limiteConfiguracao, home);
  } catch (erro) {
    if ((erro as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw erro;
  }
}

async function lerConfiguracao(home: string, destino: string): Promise<string | undefined> {
  return (await lerConfiguracaoBytes(home, destino))?.toString("utf8");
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

async function reciboAdaptador(c: Contexto, caminho: string): Promise<string> {
  return createHash("sha256")
    .update(await lerArquivoSeguro(caminho, limiteConfiguracao, c.raizPacote))
    .update(await lerArquivoSeguro(path.join(c.raizPacote, "package.json"), limiteConfiguracao, c.raizPacote))
    .digest("hex");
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
  const recibo = await reciboAdaptador(c, caminho);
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
  for (const evento of eventosHooksAgente) {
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
    + JSON.stringify(pathToFileURL(arquivo).href) + "\n"
    + "      config:\n        executavelNode: " + JSON.stringify(c.executavelNode) + "\n";
  const padraoGerenciado = /^# SEMA-MANAGED: agent-governance\/deepseek-harness-v1\r?\n- insert:\r?\n    - id: sema-governance\r?\n      name: "file:[^"\r\n]+\/agentGuard\/harness\.js"\r?\n(?:      config:\r?\n        executavelNode: "(?:[^"\r\n\\]|\\.)+"\r?\n)?$/u;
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

function versaoClaudeAtinge(versao: string | undefined, patchMinimo: number): boolean {
  const partes = /^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?$/u.exec(versao ?? "");
  if (!partes) return false;
  const major = Number(partes[1]);
  const minor = Number(partes[2]);
  const patch = Number(partes[3]);
  const patchCompativel = patch > patchMinimo || (patch === patchMinimo && partes[4] === undefined);
  return major > 2 || (major === 2 && (minor > 1 || (minor === 1 && patchCompativel)));
}

async function temGitBashClaude(c: Contexto): Promise<boolean> {
  const git = await programa(c, "git");
  const candidatos = [
    c.ambiente.CLAUDE_CODE_GIT_BASH_PATH,
    git && path.join(path.dirname(path.dirname(git)), "bin", "bash.exe"),
    ...[c.ambiente.ProgramFiles, c.ambiente["ProgramFiles(x86)"]].map((pasta) =>
      pasta && path.join(pasta, "Git", "bin", "bash.exe")),
    c.ambiente.LOCALAPPDATA && path.join(c.ambiente.LOCALAPPDATA, "Programs", "Git", "bin", "bash.exe"),
  ];
  for (const candidato of candidatos) {
    if (candidato && path.isAbsolute(candidato) && await existe(candidato)) return true;
  }
  return false;
}

function grupoNossoClaude(grupo: unknown): boolean {
  if (!objeto(grupo) || !Array.isArray(grupo.hooks)) return false;
  return grupo.hooks.some((hook: unknown) => objeto(hook) && hook.statusMessage === marcadorClaude);
}

function grupoClaudePodeAtualizar(grupo: unknown, evento: string): boolean {
  if (!objeto(grupo) || Object.keys(grupo).length !== 1 || !Array.isArray(grupo.hooks) || grupo.hooks.length !== 1) return false;
  const hook: unknown = grupo.hooks[0];
  if (!objeto(hook) || hook.type !== "command" || hook.timeout !== 20 || hook.statusMessage !== marcadorClaude
    || typeof hook.command !== "string" || (hook.onFailure !== undefined && hook.onFailure !== "block")
    || !Object.keys(hook).every((chave) => ["type", "timeout", "statusMessage", "command", "args", "onFailure"].includes(chave))) {
    return false;
  }
  if (Array.isArray(hook.args)) {
    const [script, eventoSalvo, recibo] = hook.args;
    return hook.args.length === 3 && path.isAbsolute(hook.command) && eventoSalvo === evento
      && typeof script === "string" && path.isAbsolute(script) && /[\\/]agentGuard[\\/]claude\.js$/u.test(script)
      && typeof recibo === "string" && /^[a-f0-9]{64}$/u.test(recibo);
  }
  if (hook.args !== undefined) return false;
  const legado = /^'[^'\r\n]*(?:'\\''[^'\r\n]*)*' '[^'\r\n]*(?:'\\''[^'\r\n]*)*\/agentGuard\/claude\.js' (SessionStart|PreToolUse|Stop) [a-f0-9]{64}$/u;
  return legado.exec(hook.command)?.[1] === evento;
}

async function gravarConfiguracaoClaude(c: Contexto, destino: string, antes: Buffer | undefined, depois: string): Promise<void> {
  if (antes) {
    const hash = createHash("sha256").update(antes).digest("hex");
    const backup = path.join(path.dirname(destino), "sema-backups", "settings." + hash + ".json");
    const copia = await lerConfiguracaoBytes(c.diretorioUsuario, backup);
    if (!copia) await escreverArquivoAtomico(c.diretorioUsuario, backup, antes, 0o600);
    else if (!copia.equals(antes)) throw new Error("backup_configuracao_divergente");
  }
  const atual = await lerConfiguracaoBytes(c.diretorioUsuario, destino);
  if (antes ? !atual?.equals(antes) : atual !== undefined) throw new Error("config_modificada_concorrentemente");
  await escreverArquivoAtomico(c.diretorioUsuario, destino, depois, 0o600);
}

async function configurarClaude(c: Contexto): Promise<EstadoIntegracao> {
  const raiz = pastaConfig(c, "CLAUDE_CONFIG_DIR", ".claude");
  const nativo = path.join(c.diretorioUsuario, ".local", "bin", c.plataforma === "win32" ? "claude.exe" : "claude");
  const cli = await programa(c, "claude") ?? (await existe(nativo) ? nativo : undefined);
  if (!cli && !await existe(raiz, true)) return resultado("claude", "NAO_DETECTADO", "claude_code_ausente");

  const destino = path.join(raiz, "settings.json");
  const antes = await lerConfiguracaoBytes(c.diretorioUsuario, destino);
  let configuracao: unknown;
  try {
    configuracao = antes ? JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(antes)) : {};
  } catch {
    return resultado("claude", "CONFLITO_CONFIGURACAO", "claude_settings_json_invalido_preservado");
  }
  if (!objeto(configuracao) || (configuracao.hooks !== undefined && !objeto(configuracao.hooks))) {
    return resultado("claude", "CONFLITO_CONFIGURACAO", "claude_formato_hooks_preservado");
  }
  if (configuracao.disableAllHooks === true || configuracao.allowManagedHooksOnly === true) {
    return resultado("claude", "CONFLITO_CONFIGURACAO", "claude_hooks_usuario_desativados_preservados");
  }

  const caminho = await adaptador(c, "claude");
  const recibo = await reciboAdaptador(c, caminho);
  // Claude substitui placeholders em command e args, inclusive sem shell.
  if ([c.executavelNode, caminho].some((valor) => valor.includes("${") || /[\r\n]/u.test(valor))) {
    throw new Error("claude_caminho_adaptador_invalido");
  }
  const versao = await versaoPrograma(c, cli, "Claude Code");
  const execDireto = !versao || versaoClaudeAtinge(versao, 139);
  // Em 2.1.120 a 2.1.138 no Windows o shell padrão depende de Git Bash.
  if (!execDireto && c.plataforma === "win32" && versaoClaudeAtinge(versao, 120) && !await temGitBashClaude(c)) {
    return resultado("claude", "VERSAO_SEM_INTERCEPTACAO_CONFIRMADA", "claude_atualizar_para_hooks_sem_shell");
  }
  const bloqueiaFalhas = versaoClaudeAtinge(versao, 295);
  const hooks = objeto(configuracao.hooks) ? { ...configuracao.hooks } : {};
  let alterado = false;
  for (const evento of eventosHooksAgente) {
    const existentes = hooks[evento];
    if (existentes !== undefined && !Array.isArray(existentes)) {
      return resultado("claude", "CONFLITO_CONFIGURACAO", "claude_grupos_hooks_preservados");
    }
    const grupos: unknown[] = existentes ?? [];
    const nossos = grupos.filter(grupoNossoClaude);
    if (nossos.length > 1 || (nossos.length === 1 && !grupoClaudePodeAtualizar(nossos[0], evento))) {
      return resultado("claude", "CONFLITO_CONFIGURACAO", "claude_hook_sema_modificado_preservado");
    }
    const argumentos = [caminho, evento, recibo];
    const shellCommand = () => {
      const prefixo = [c.executavelNode, caminho]
        .map((valor) => shellLiteral(c.plataforma === "win32" ? valor.replaceAll("\\", "/") : valor)).join(" ");
      return prefixo + " " + evento + " " + recibo;
    };
    const proximo = {
      hooks: [{
        type: "command",
        ...(execDireto ? { command: c.executavelNode, args: argumentos } : { command: shellCommand() }),
        timeout: 20,
        statusMessage: marcadorClaude,
        ...(bloqueiaFalhas && evento === "PreToolUse" ? { onFailure: "block" } : {}),
      }],
    };
    if (nossos.length === 0) {
      hooks[evento] = [...grupos, proximo];
      alterado = true;
    } else if (!isDeepStrictEqual(nossos[0], proximo)) {
      hooks[evento] = grupos.map((grupo) => grupo === nossos[0] ? proximo : grupo);
      alterado = true;
    }
  }
  if (alterado) {
    await gravarConfiguracaoClaude(c, destino, antes, JSON.stringify({ ...configuracao, hooks }, null, 2) + "\n");
  }
  return resultado("claude", "PENDENTE_CONFIANCA", bloqueiaFalhas
    ? "reabrir_claude_code_validar_hooks_workspace"
    : "reabrir_claude_code_validar_hooks_falha_do_runtime_nao_confirmada", alterado);
}

const configuradores = {
  codex: configurarCodex,
  opencode: configurarOpenCode,
  harness: configurarHarness,
  bionic: identificarBionic,
  claude: configurarClaude,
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
