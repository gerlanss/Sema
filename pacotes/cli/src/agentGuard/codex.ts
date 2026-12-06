// SEMA-GOVERNED: sema.produto.governanca_ia.execucao
// Descrição: Aplica a decisão Sema ao protocolo de hooks do Codex.
import path from "node:path";
import { fileURLToPath } from "node:url";

type EventoCodex = "SessionStart" | "PreToolUse" | "Stop";

const limiteEntrada = 1024 * 1024;
const motivoFalha = "O hook não conseguiu consultar a decisão do Sema. Confira a instalação antes de continuar.";
const ferramentasLeitura = new Set([
  "update_plan",
  "request_user_input",
  "functions.update_plan",
  "functions.request_user_input",
]);
const ferramentasShell = new Set(["Bash", "exec_command", "shell_command", "functions.exec_command"]);
const ferramentasPatch = new Set(["apply_patch", "functions.apply_patch"]);
const ferramentasCua = new Set(["mcp__cua_repl__js", "mcp__cua_repl.js"]);

function nomeEvento(valor: unknown): EventoCodex | undefined {
  if (valor === "SessionStart" || valor === "PreToolUse" || valor === "Stop") return valor;
}

function objeto(valor: unknown): Record<string, unknown> | undefined {
  if (valor !== null && typeof valor === "object" && !Array.isArray(valor)) {
    return valor as Record<string, unknown>;
  }
}

function bloquear(evento: EventoCodex, motivo: string) {
  const mensagem = `SEMA: ${motivo}`;
  if (evento === "SessionStart") return { systemMessage: mensagem };
  if (evento === "Stop") return { decision: "block", reason: mensagem };
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: mensagem,
    },
  };
}

function classificarFerramenta(
  entrada: Record<string, unknown>,
  cwd: string,
  arquivosApplyPatch: (texto: string) => string[],
): { fase: "ler" | "shell" | "editar" | "navegador" | "desconhecido";
  comando?: string; arquivos?: string[]; entradaNavegador?: unknown } {
  const ferramenta = entrada.tool_name;
  if (typeof ferramenta !== "string") return { fase: "desconhecido" };
  const argumentos = objeto(entrada.tool_input);
  const comando = argumentos?.command;

  if (ferramentasCua.has(ferramenta)) return { fase: "navegador", entradaNavegador: entrada.tool_input };
  if (ferramentasLeitura.has(ferramenta)) return { fase: "ler" };
  if (ferramentasShell.has(ferramenta) && typeof comando === "string") {
    const workdir = argumentos?.workdir;
    if (workdir !== undefined && workdir !== null &&
        (typeof workdir !== "string" || path.relative(cwd, path.resolve(cwd, workdir)) !== "")) {
      return { fase: "desconhecido" };
    }
    return { fase: "shell", comando };
  }
  if (ferramentasPatch.has(ferramenta) && typeof comando === "string") {
    try {
      const arquivos = arquivosApplyPatch(comando);
      if (arquivos.length) return { fase: "editar", arquivos };
    } catch {
      // A política do Sema decide ferramentas que não puderam ser classificadas.
    }
  }
  return { fase: "desconhecido" };
}

export async function executarHookCodex(entrada: unknown, eventoEsperado?: EventoCodex): Promise<object> {
  const dados = objeto(entrada);
  const evento = nomeEvento(dados?.hook_event_name);
  const cwd = dados?.cwd;
  const sessao = dados?.session_id;
  if (!dados || !evento || (eventoEsperado && evento !== eventoEsperado) ||
      typeof cwd !== "string" || !path.isAbsolute(cwd) || typeof sessao !== "string" || !sessao ||
      (evento === "Stop" && dados.stop_hook_active !== undefined && typeof dados.stop_hook_active !== "boolean")) {
    return bloquear(eventoEsperado ?? evento ?? "PreToolUse", motivoFalha);
  }

  try {
    // Se o módulo estiver ausente ou quebrado, ainda podemos devolver a negativa nativa.
    const { arquivosApplyPatch, avaliarEventoAgente } = await import("./runtime.js");
    const acao = evento === "PreToolUse"
      ? classificarFerramenta(dados, cwd, arquivosApplyPatch)
      : { fase: evento === "SessionStart" ? "inicio" as const : "finalizar" as const };
    const decisao = await avaliarEventoAgente({ cliente: "codex", cwd, sessao, ...acao });

    if (evento === "SessionStart" && decisao.ativo) {
      return {
        hookSpecificOutput: {
          hookEventName: "SessionStart",
          additionalContext: `SEMA: ${decisao.motivo}`,
        },
      };
    }
    if (decisao.permitido) return {};
    // O Codex já pediu uma continuação neste turno. Informe a pendência sem gerar outro prompt.
    if (evento === "Stop" && dados.stop_hook_active === true) {
      return { systemMessage: `SEMA: A mudança continua pendente. ${decisao.motivo}` };
    }
    return bloquear(evento, decisao.motivo);
  } catch {
    return bloquear(evento, motivoFalha);
  }
}

async function lerEntrada(): Promise<unknown> {
  const partes: Buffer[] = [];
  let total = 0;
  for await (const parte of process.stdin) {
    const bytes = Buffer.isBuffer(parte) ? parte : Buffer.from(parte as string);
    total += bytes.length;
    if (total > limiteEntrada) throw new Error("Entrada do hook maior que o limite.");
    partes.push(bytes);
  }
  const texto = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(partes, total));
  return JSON.parse(texto);
}

function executadoDiretamente(): boolean {
  return Boolean(process.argv[1]) && path.relative(fileURLToPath(import.meta.url), path.resolve(process.argv[1]!)) === "";
}

if (executadoDiretamente()) {
  const eventoEsperado = nomeEvento(process.argv[2]);
  let resultado;
  try {
    resultado = await executarHookCodex(await lerEntrada(), eventoEsperado);
  } catch {
    resultado = bloquear(eventoEsperado ?? "PreToolUse", motivoFalha);
  }
  process.stdout.write(JSON.stringify(resultado) + "\n");
}
