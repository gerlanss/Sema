// SEMA-GOVERNED: sema.produto.governanca_ia.execucao
// Descrição: Traduz chamadas nativas em decisões de governança.
import { lstat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  comandoFechamentoVinculadoAgente,
  conferirDestinosAgente,
  decidirNavegadorAgente,
  decidirOperacaoAgente,
  localizarPoliticaAgente,
  orientarFechamentoAgente,
  registrarDestinoAgente,
  type DecisaoAgente,
} from "./decision.js";
import { validarSintaxeInvocacaoPublica } from "../cliGrammar.js";

export interface EventoAgente {
  cliente: "claude" | "codex" | "opencode" | "harness";
  cwd: string;
  sessao: string;
  fase: "inicio" | "ler" | "shell" | "editar" | "finalizar" | "navegador" | "desconhecido";
  arquivos?: readonly string[];
  comando?: string;
  cwdComando?: string;
  entradaNavegador?: unknown;
  // Somente os adaptadores passam este valor; nunca o JSON da ferramenta.
  launcherSema?: { executavelNode: string; shell: "bash" | "pwsh" | "opencode" };
}

/** O formato de apply_patch usa cabeçalhos separados para origem e destino. */
export function arquivosApplyPatch(texto: string): string[] {
  const linhas = texto.trimEnd().split(/\r?\n/u);
  if (linhas[0] !== "*** Begin Patch" || linhas.at(-1) !== "*** End Patch") return [];
  const arquivos: string[] = [];
  let permiteMovimento = false;
  for (const linha of linhas.slice(1, -1)) {
    const cabecalho = /^\*\*\* (Add File|Update File|Delete File|Move to): (.+)$/u.exec(linha);
    if (cabecalho) {
      const [, tipo, arquivo] = cabecalho;
      if (!arquivo || arquivo.trim() !== arquivo || (tipo === "Move to" && !permiteMovimento)) return [];
      arquivos.push(arquivo);
      permiteMovimento = tipo === "Update File";
    } else {
      permiteMovimento = false;
      if (linha.startsWith("*** ") && linha !== "*** End of File") return [];
    }
  }
  return [...new Set(arquivos)];
}

const COMANDOS_SEMA = new Set([
  "sessao", "resumo", "inspecionar", "docs-impacto", "validar", "impacto", "drift", "finalizar-mudanca", "sync-codex",
  "descobrir", "diagnosticos", "doctor", "capabilities",
]);

/** Prefixos fechados, oriundos do adaptador instalado, não da chamada do agente. */
function prefixosLauncherOficial(launcher: EventoAgente["launcherSema"]): string[] {
  if (!launcher || typeof launcher.executavelNode !== "string") return [];
  const cli = fileURLToPath(new URL("../bin.js", import.meta.url));
  const node = launcher.executavelNode;
  // Evita diferenças de quoting/expansão entre os shells suportados. Em um
  // caminho incomum que não se possa representar, falhe fechado.
  const seguro = (arquivo: string) =>
    path.isAbsolute(arquivo) && /^[\p{L}\p{M}\p{N} _./:@()+\\-]+$/u.test(arquivo);
  if (!seguro(node) || !seguro(cli)) return [];
  const ps = "& '" + node + "' '" + cli + "'";
  const paraBash = (arquivo: string) => process.platform === "win32" ? arquivo.replaceAll("\\", "/") : arquivo;
  const bash = "'" + paraBash(node) + "' '" + paraBash(cli) + "'";
  if (launcher.shell === "pwsh") return [ps];
  return launcher.shell === "opencode" && process.platform === "win32" ? [ps, bash] : [bash];
}

function orientarLauncher(prefixos: readonly string[], exemplo = 'sessao "descreva a tarefa" --json'): string {
  if (prefixos.length === 0) {
    return " Se sema não resolver no PATH do cliente, informe a falha de instalação ao operador; não troque de shell.";
  }
  return " Se sema não resolver no PATH do cliente, substitua apenas o executável pelo launcher oficial deste adaptador, sem adicionar prefixos, pipes ou outra operação: "
    + prefixos.map((prefixo, i) => (prefixos.length > 1 ? (i === 0 ? "PowerShell: " : "Bash: ") : "") + prefixo + " " + exemplo).join(" | ") + ".";
}

function orientarRecuperacao(fechamento?: string): string {
  if (!fechamento) {
    return ' Próximo passo: use a ferramenta nativa de leitura ou sema sessao "descreva a tarefa" --json. '
      + "Esta sessão ainda não tem mudança vinculada. Siga o fluxo da sessão para preparar o contrato e registrar o vínculo antes de testar. "
      + "Se não houver um caminho permitido, pare e peça autorização específica ao operador. Não repita o bloqueio nem tente por outro shell ou ferramenta.";
  }
  return " Próximo passo: para consultar o projeto use a ferramenta nativa de leitura. "
    + "Se estava tentando testar e concluiu as edições vinculadas, execute " + fechamento + ". "
    + "Se não houver um caminho permitido, pare e peça autorização específica ao operador. Não repita o bloqueio nem tente por outro shell ou ferramenta.";
}

function orientarBloqueioShell(comando: string | undefined, destinoGovernado: boolean,
  prefixos: readonly string[], fechamento?: string): string {
  const motivo = "Sema bloqueou shell genérico.";
  if (!destinoGovernado) {
    return motivo + " Próximo passo: retorne ao workspace governado para rodar sema --version. "
      + "Se a tarefa for em outra raiz, confirme o escopo com o operador.";
  }
  if (/sema-managed\.ps1|sema\.(?:cmd|ps1|exe)/iu.test(comando ?? "")) {
    return motivo + ' O Guard não aceita launchers alternativos. Próximo passo: use o comando direto '
      + 'sema sessao "descreva a tarefa" --json ou repita sua operação Sema sem o wrapper. '
      + orientarLauncher(prefixos).trimStart();
  }
  return motivo + orientarRecuperacao(fechamento) + orientarLauncher(prefixos, fechamento?.slice("sema ".length));
}

/**
 * A ferramenta de shell pode executar código arbitrário. Reconhece somente uma
 * invocação simples, com argumentos literais, da CLI controlada.
 */
function comandoSemaPermitido(comando: string, sessao: string): boolean {
  if (/[\u0000-\u001f;&|<>$%!]/u.test(comando) || comando.includes(String.fromCharCode(96))) return false;
  const tokens = comando.trim().match(/"[^"\\]*"|'[^']*'|[^\s"'\\]+/gu);
  if (!tokens || tokens.join(" ") !== comando.trim().replace(/\s+(?=(?:[^"']|["'][^"']*["'])*$)/gu, " ")) {
    return false;
  }
  if (tokens.some((t) => !/^["\x27]/u.test(t) && !/^[a-zA-Z0-9_.:/+=-]+$/u.test(t))) return false;
  const args = tokens.map((t) => /^["']/u.test(t) ? t.slice(1, -1) : t);
  const [bin, sub, operacao] = args;
  if (args.some((a) => /\s--[a-z]/iu.test(a))) return false;
  if ((bin === "Get-Content" || bin === "Get-ChildItem") && sub === "-LiteralPath" && args.length === 3)
    return Boolean(operacao) && !operacao!.startsWith("-");
  if ((bin === "cat" || bin === "rg") && sub === "--" && args.length >= 3) return true;
  if (bin === "rg" && sub === "--files" && args.length === 2) return true;
  if (bin !== "sema" || !sub) return false;
  if (args.includes("--help") || args.includes("-h")) return true;
  if (sub === "--version") return args.length === 2;
  if (args.some((arg) => /^(?:--force|--criar-ausentes|--saida|-s)(?:=|$)/u.test(arg))) return false;
  if (sub === "guard") {
    return (operacao === "vincular" || operacao === "fechar" || operacao === "executar-release")
      && args[args.indexOf("--sessao") + 1] === sessao
      && validarSintaxeInvocacaoPublica(args.slice(1)).dispatchPermitido;
  }
  return COMANDOS_SEMA.has(sub) && validarSintaxeInvocacaoPublica(args.slice(1)).dispatchPermitido;
}

export async function politicaDoDestino(arquivo: string): ReturnType<typeof localizarPoliticaAgente> {
  let diretorio = path.dirname(arquivo);
  for (;;) {
    try {
      await lstat(diretorio);
      return localizarPoliticaAgente(diretorio);
    } catch (erro) {
      if ((erro as NodeJS.ErrnoException).code !== "ENOENT") throw erro;
      const pai = path.dirname(diretorio);
      if (pai === diretorio) return undefined;
      diretorio = pai;
    }
  }
}

export async function avaliarEventoAgente(evento: EventoAgente): Promise<DecisaoAgente> {
  try {
    const workspace = await localizarPoliticaAgente(evento.cwd);
    const sessao = evento.cliente + ":" + evento.sessao;
    const arquivos = evento.arquivos?.map((arquivo) => path.resolve(evento.cwd, arquivo));
    if (evento.fase === "editar" && arquivos?.length) {
      const destinos = await Promise.all(arquivos.map(politicaDoDestino));
      const externo = destinos.find((destino) => destino && destino.base !== workspace?.base);
      if (externo) {
        if (evento.cliente !== "codex" || !workspace) {
          return { permitido: false, ativo: true, motivo: "A edição precisa partir de uma sessão no workspace protegido. Próximo passo: abra a sessão nessa raiz, leia o contrato e vincule a mudança antes de editar." };
        }
        if (destinos.some((destino) => destino?.base !== externo.base)) {
          return { permitido: false, ativo: true, motivo: "O patch inclui mais de um workspace protegido. Próximo passo: separe as edições em uma chamada por workspace protegido e confira o vínculo de cada mudança." };
        }
        return await decidirOperacaoAgente(externo.base, sessao, "editar", arquivos, false,
          () => registrarDestinoAgente(workspace.base, sessao, externo.base));
      }
    }
    if (evento.fase === "shell") {
      const destino = evento.cwdComando ? await localizarPoliticaAgente(evento.cwdComando) : workspace;
      if (workspace || destino) {
        const prefixos = prefixosLauncherOficial(evento.launcherSema);
        const comando = evento.comando;
        const oficial = comando && prefixos.find((prefixo) => comando.startsWith(prefixo + " "));
        const normalizado = oficial ? "sema" + comando!.slice(oficial.length) : comando;
        const permitido = Boolean(destino && normalizado && comandoSemaPermitido(normalizado, sessao));
        return {
          permitido,
          ativo: true,
          motivo: permitido ? "Comando de leitura ou governança reconhecido."
            : orientarBloqueioShell(evento.comando, Boolean(destino), prefixos,
              destino ? await comandoFechamentoVinculadoAgente(destino.base, sessao) : undefined),
        };
      }
      return { permitido: true, ativo: false, motivo: "Nenhum workspace governado pelo Sema localizado." };
    }
    if (!workspace) return { permitido: true, ativo: false, motivo: "Nenhum workspace governado pelo Sema localizado." };
    if (evento.fase === "inicio") {
      return {
        permitido: true,
        ativo: true,
        motivo: "Sema ativo. Registre a mudança por docs-impacto, declare as leituras e execute "
          + "sema guard vincular --sessao " + sessao + " --mudanca-id <id> --alvo <tecnologia> --json. "
          + "Repita --alvo por tecnologia ou declare em sema.config.json. "
          + "Encerre os gates com sema guard fechar --sessao " + sessao + " --json."
          + await orientarFechamentoAgente(workspace.base, sessao, workspace.politica)
          + (evento.launcherSema ? orientarLauncher(prefixosLauncherOficial(evento.launcherSema)) : ""),
      };
    }
    if (evento.fase === "ler") return { permitido: true, ativo: true, motivo: "Ferramenta de leitura conhecida." };
    if (evento.fase === "navegador") return decidirNavegadorAgente(workspace.base, sessao, evento.entradaNavegador);
    if (evento.fase === "desconhecido") {
      const fechamento = await comandoFechamentoVinculadoAgente(workspace.base, sessao);
      return { permitido: false, ativo: true, motivo: "Sema não conseguiu comprovar o efeito dessa ferramenta."
        + orientarRecuperacao(fechamento) + (evento.launcherSema
          ? orientarLauncher(prefixosLauncherOficial(evento.launcherSema), fechamento?.slice("sema ".length)) : "") };
    }
    const decisao = await decidirOperacaoAgente(workspace.base, sessao, evento.fase, arquivos, evento.cliente === "harness");
    if (evento.fase === "finalizar" && evento.cliente === "codex" && decisao.permitido) {
      return await conferirDestinosAgente(workspace.base, sessao) ?? decisao;
    }
    return decisao;
  } catch {
    return { permitido: false, ativo: true, motivo: "Sema não pôde determinar autorização para a operação. Próximo passo: confira a raiz da sessão com sema --version e sema doctor; se a avaliação continuar indisponível, informe ao operador e não repita a operação." };
  }
}
