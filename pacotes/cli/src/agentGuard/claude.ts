// SEMA-GOVERNED: sema.produto.governanca_ia.execucao
// Descrição: traduz eventos de hooks do Claude Code em decisões do Sema.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { EventoAgente } from "./runtime.js";

type EventoClaude = "SessionStart" | "PreToolUse" | "Stop";
type OperacaoFerramenta = Pick<EventoAgente, "fase" | "arquivos" | "comando">;

const LIMITE_ENTRADA = 1024 * 1024;
const SESSAO_NATIVA = /^[a-zA-Z0-9_-]{1,160}$/u;
const MOTIVO_FALHA = "O hook não conseguiu consultar a decisão do Sema. Confira a instalação antes de continuar.";

function nomeEvento(valor: unknown): EventoClaude | undefined {
  if (valor === "SessionStart" || valor === "PreToolUse" || valor === "Stop") return valor;
  return undefined;
}

function objeto(valor: unknown): Record<string, unknown> | undefined {
  if (valor !== null && typeof valor === "object" && !Array.isArray(valor)) {
    return valor as Record<string, unknown>;
  }
  return undefined;
}

function contextoInicio(motivo: string) {
  return { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: `SEMA: ${motivo}` } };
}

function bloquear(evento: EventoClaude, motivo: string) {
  const mensagem = `SEMA: ${motivo}`;
  if (evento === "SessionStart") return contextoInicio(motivo);
  if (evento === "Stop") return { decision: "block", reason: mensagem };
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: mensagem,
    },
  };
}

function classificarFerramenta(dados: Record<string, unknown>, cwd: string): OperacaoFerramenta {
  const ferramenta = dados.tool_name;
  const entrada = objeto(dados.tool_input);
  if (!entrada) return { fase: "desconhecido" };

  if (ferramenta === "Read" || ferramenta === "Grep" || ferramenta === "Glob") {
    return { fase: "ler" };
  }

  if (ferramenta === "Bash" || ferramenta === "PowerShell") {
    const { command, workdir } = entrada;
    if (typeof command === "string" && !Object.hasOwn(entrada, "cwd")
        && (workdir === undefined || (typeof workdir === "string"
          && path.relative(cwd, path.resolve(cwd, workdir)) === ""))) {
      return { fase: "shell", comando: command };
    }
    return { fase: "desconhecido" };
  }

  if (ferramenta === "Edit" || ferramenta === "Write" || ferramenta === "MultiEdit") {
    const { file_path: arquivo, edits } = entrada;
    if (typeof arquivo !== "string" || !path.isAbsolute(arquivo) || /[\0\r\n]/u.test(arquivo)) {
      return { fase: "desconhecido" };
    }
    if (ferramenta === "MultiEdit" && (!Array.isArray(edits) || !edits.length || edits.some((edicao) => {
      const campos = objeto(edicao);
      return !campos || Object.hasOwn(campos, "file_path");
    }))) {
      return { fase: "desconhecido" };
    }
    return { fase: "editar", arquivos: [arquivo] };
  }
  return { fase: "desconhecido" };
}

async function conferirRecibo(recibo: string): Promise<boolean> {
  const [adaptador, pacote] = await Promise.all([
    readFile(new URL(import.meta.url)),
    readFile(new URL("../../package.json", import.meta.url)),
  ]);
  return createHash("sha256").update(adaptador).update(pacote).digest("hex") === recibo;
}

export async function executarHookClaude(
  entrada: unknown, eventoEsperado?: EventoClaude, recibo?: string,
): Promise<object> {
  const dados = objeto(entrada);
  const evento = nomeEvento(dados?.hook_event_name);
  const cwd = dados?.cwd;
  const sessao = dados?.session_id;
  if (!dados || !evento || (eventoEsperado && evento !== eventoEsperado)
      || typeof cwd !== "string" || !path.isAbsolute(cwd)
      || typeof sessao !== "string" || !SESSAO_NATIVA.test(sessao)) {
    return bloquear(eventoEsperado ?? evento ?? "PreToolUse", MOTIVO_FALHA);
  }

  try {
    const operacao: OperacaoFerramenta = evento === "PreToolUse"
      ? classificarFerramenta(dados, cwd)
      : { fase: evento === "SessionStart" ? "inicio" : "finalizar" };
    if (recibo !== undefined && !await conferirRecibo(recibo)) {
      const { localizarPoliticaAgente } = await import("./decision.js");
      if (await localizarPoliticaAgente(cwd)) return bloquear(evento, MOTIVO_FALHA);
      const { politicaDoDestino } = await import("./runtime.js");
      for (const arquivo of operacao.arquivos ?? []) {
        if (await politicaDoDestino(arquivo)) return bloquear(evento, MOTIVO_FALHA);
      }
      return {};
    }
    // Se o runtime falhar ao carregar, o adaptador ainda devolve a negativa nativa.
    const { avaliarEventoAgente } = await import("./runtime.js");
    const decisao = await avaliarEventoAgente({ cliente: "claude", cwd, sessao, ...operacao });
    if (evento === "SessionStart" && decisao.ativo) return contextoInicio(decisao.motivo);
    // Para os demais eventos, o silêncio mantém o fluxo nativo de permissões.
    return decisao.permitido ? {} : bloquear(evento, decisao.motivo);
  } catch {
    return bloquear(evento, MOTIVO_FALHA);
  }
}

async function lerEntrada(): Promise<unknown> {
  const partes: Buffer[] = [];
  let total = 0;
  for await (const parte of process.stdin) {
    const bytes = Buffer.isBuffer(parte) ? parte : Buffer.from(parte as string);
    total += bytes.length;
    if (total > LIMITE_ENTRADA) throw new Error("Entrada do hook maior que o limite.");
    partes.push(bytes);
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(partes, total))) as unknown;
}

if (process.argv[1] && path.relative(fileURLToPath(import.meta.url), path.resolve(process.argv[1])) === "") {
  const eventoEsperado = nomeEvento(process.argv[2]);
  let resultado;
  try {
    resultado = await executarHookClaude(await lerEntrada(), eventoEsperado, process.argv[3]);
  } catch {
    resultado = bloquear(eventoEsperado ?? "PreToolUse", MOTIVO_FALHA);
  }
  process.stdout.write(JSON.stringify(resultado) + "\n");
}
