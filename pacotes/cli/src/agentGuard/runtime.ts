// SEMA-GOVERNED: sema.produto.governanca_ia.execucao
// Descrição: Traduz chamadas nativas em decisões de governança.
import { lstat } from "node:fs/promises";
import path from "node:path";
import { decidirNavegadorAgente, decidirOperacaoAgente, localizarPoliticaAgente, orientarFechamentoAgente, type DecisaoAgente } from "./decision.js";
import { validarSintaxeInvocacaoPublica } from "../cliGrammar.js";

export interface EventoAgente {
  cliente: "claude" | "codex" | "opencode" | "harness";
  cwd: string;
  sessao: string;
  fase: "inicio" | "ler" | "shell" | "editar" | "finalizar" | "navegador" | "desconhecido";
  arquivos?: readonly string[];
  comando?: string;
  entradaNavegador?: unknown;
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
    const arquivos = evento.arquivos?.map((arquivo) => path.resolve(evento.cwd, arquivo));
    if (evento.fase === "editar") {
      for (const arquivo of arquivos ?? []) {
        const destino = await politicaDoDestino(arquivo);
        if (destino && destino.base !== workspace?.base) {
          return { permitido: false, ativo: true, motivo: "A edição precisa partir de uma sessão no workspace protegido." };
        }
      }
    }
    if (!workspace) return { permitido: true, ativo: false, motivo: "Nenhum workspace governado pelo Sema localizado." };
    const sessao = evento.cliente + ":" + evento.sessao;
    if (evento.fase === "inicio") {
      return {
        permitido: true,
        ativo: true,
        motivo: "Sema ativo. Registre a mudança por docs-impacto, declare as leituras e execute "
          + "sema guard vincular --sessao " + sessao + " --mudanca-id <id> --alvo <tecnologia> --json. "
          + "Repita --alvo por tecnologia ou declare em sema.config.json. "
          + "Encerre os gates com sema guard fechar --sessao " + sessao + " --json."
          + await orientarFechamentoAgente(workspace.base, sessao, workspace.politica),
      };
    }
    if (evento.fase === "ler") return { permitido: true, ativo: true, motivo: "Ferramenta de leitura conhecida." };
    if (evento.fase === "navegador") return decidirNavegadorAgente(workspace.base, sessao, evento.entradaNavegador);
    if (evento.fase === "shell") {
      const permitido = evento.comando !== undefined && comandoSemaPermitido(evento.comando, sessao);
      return {
        permitido,
        ativo: true,
        motivo: permitido ? "Comando de leitura ou governança reconhecido."
          : "Sema bloqueou shell genérico. Use leitura e edição nativas, ou os comandos do fluxo Sema.",
      };
    }
    if (evento.fase === "desconhecido") {
      return { permitido: false, ativo: true, motivo: "Sema não conseguiu comprovar o efeito dessa ferramenta." };
    }
    return await decidirOperacaoAgente(workspace.base, sessao, evento.fase, arquivos, evento.cliente === "harness");
  } catch {
    return { permitido: false, ativo: true, motivo: "Sema não pôde determinar autorização para a operação." };
  }
}
