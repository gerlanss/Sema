// SEMA-GOVERNED: sema.produto.governanca_ia.execucao
// Descrição: Aplica a decisão Sema ao pipeline nativo e ao ToolGuard do Harness.
import { randomUUID } from "node:crypto";
import path from "node:path";
import { arquivosApplyPatch, avaliarEventoAgente } from "./runtime.js";

type EventoAgente = Parameters<typeof avaliarEventoAgente>[0];

interface MensagemDoGuarda {
  readonly id: string;
  readonly role: "user";
  readonly source: { readonly kind: "sema-governance" };
  readonly content: readonly { readonly type: "text"; readonly text: string }[];
}

interface AgenteHarness {
  readonly session: { readonly header: { readonly id: string } };
  steer(message: MensagemDoGuarda): unknown;
}

interface ExecucaoHarness {
  readonly name: string;
  readonly arguments: unknown;
  readonly agent?: AgenteHarness;
  readonly signal: AbortSignal;
}

type DecisaoHarness =
  | { readonly kind: "allow" | "ask" | "cancel" }
  | { readonly kind: "deny"; readonly reason: string };

interface ContextoHarness {
  readonly tools: {
    guard(guard: (exec: Readonly<ExecucaoHarness>) => string | undefined): () => void;
  };
  readonly workingDirectory: {
    ensure(agent: AgenteHarness, signal: AbortSignal): Promise<string>;
  };
  readonly logger: { warn(message: string): void };
  on(
    type: "tools/pre-execute",
    listener: (exec: ExecucaoHarness, next: () => Promise<DecisaoHarness>) => Promise<DecisaoHarness>,
    options: { prepend: true },
  ): unknown;
  on(
    type: "agent/turn-stopping",
    listener: (event: { agent: AgenteHarness; turn: number; signal: AbortSignal }) => Promise<void>,
  ): unknown;
}

export const name = "sema-governance";
export const inject = ["tools", "workingDirectory"];

const ferramentasDeConsulta = new Set(["read", "read_image", "glob", "grep", "todo_read", "todo_write"]);

function reconhecerOperacao(exec: ExecucaoHarness, cwd: string): Pick<EventoAgente, "fase" | "arquivos" | "comando"> {
  const valores = exec.arguments !== null && typeof exec.arguments === "object"
    ? exec.arguments as Record<string, unknown>
    : {};
  if (ferramentasDeConsulta.has(exec.name)) return { fase: "ler" };

  if (exec.name === "write" || exec.name === "edit") {
    return { fase: "editar", arquivos: typeof valores.file_path === "string" ? [valores.file_path] : [] };
  }
  if (exec.name === "apply_patch") {
    return {
      fase: "editar",
      arquivos: typeof valores.input === "string" ? arquivosApplyPatch(valores.input) : [],
    };
  }
  if (exec.name === "str_replace_editor") {
    if (valores.command === "view") return { fase: "ler" };
    if (valores.command === "create" || valores.command === "str_replace" || valores.command === "insert") {
      return { fase: "editar", arquivos: typeof valores.path === "string" ? [valores.path] : [] };
    }
  }
  if ((exec.name === "bash" || exec.name === "pwsh") && typeof valores.command === "string"
    && valores.run_in_background !== true
    && (valores.workdir === undefined
      || (typeof valores.workdir === "string" && path.relative(cwd, path.resolve(cwd, valores.workdir)) === ""))) {
    return { fase: "shell", comando: valores.command };
  }
  return { fase: "desconhecido" };
}

export function apply(ctx: ContextoHarness, config: { executavelNode?: string } = {}): void {
  const executavelNode = config?.executavelNode ?? (process.versions.bun === undefined ? process.execPath : undefined);
  const autorizacoes = new WeakMap<Readonly<ExecucaoHarness>, ExecucaoHarness>();
  const continuacoes = new WeakMap<AgenteHarness, number>();

  // The registry passes the same execution object to both callbacks.
  // The final guard requires a positive result even if an earlier listener skipped ours.
  ctx.tools.guard((exec) => {
    const autorizada = autorizacoes.get(exec);
    autorizacoes.delete(exec);
    if (autorizada && autorizada.name === exec.name && autorizada.arguments === exec.arguments
      && autorizada.agent === exec.agent) return undefined;
    return "Sema: falta uma decisão positiva para esta operação. Próximo passo: retome a tarefa na sessão ativa do Harness. Se a decisão continuar ausente, informe ao operador antes de tentar de novo.";
  });

  ctx.on("tools/pre-execute", async (exec, next) => {
    const execucao: ExecucaoHarness = {
      name: exec.name,
      arguments: exec.arguments,
      signal: exec.signal,
      ...(exec.agent === undefined ? {} : { agent: exec.agent }),
    };
    try {
      execucao.signal.throwIfAborted();
      if (execucao.agent === undefined) {
        if (reconhecerOperacao(execucao, process.cwd()).fase !== "ler") {
          return { kind: "deny", reason: "Sema: operação sem sessão do agente. Próximo passo: abra uma sessão do Harness na raiz governada antes de chamar a ferramenta." };
        }
      } else {
        const cwd = await ctx.workingDirectory.ensure(execucao.agent, execucao.signal);
        const decisao = await avaliarEventoAgente({
          cliente: "harness",
          cwd,
          sessao: execucao.agent.session.header.id,
          ...reconhecerOperacao(execucao, cwd),
          ...(executavelNode && (execucao.name === "bash" || execucao.name === "pwsh")
            ? { launcherSema: { executavelNode, shell: execucao.name } } : {}),
        });
        if (decisao.permitido !== true) return { kind: "deny", reason: "Sema: " + decisao.motivo };
      }
      execucao.signal.throwIfAborted();
      autorizacoes.set(exec, execucao);
    } catch {
      if (execucao.signal.aborted) return { kind: "cancel" };
      return { kind: "deny", reason: "Sema: avaliação da operação indisponível. Próximo passo: confira o workspace e a instalação do Guard no cliente. Se a falha persistir, informe ao operador; não repita a operação." };
    }
    return next();
  }, { prepend: true });

  // This lifecycle event supports one continuation prompt per turn, not a stop veto.
  ctx.on("agent/turn-stopping", async ({ agent, turn, signal }) => {
    if (signal.aborted || continuacoes.get(agent) === turn) return;
    try {
      const cwd = await ctx.workingDirectory.ensure(agent, signal);
      const decisao = await avaliarEventoAgente({
        cliente: "harness",
        cwd,
        sessao: agent.session.header.id,
        fase: "finalizar",
      });
      if (signal.aborted || !decisao.ativo || decisao.permitido) return;
      continuacoes.set(agent, turn);
      agent.steer(Object.freeze({
        id: randomUUID(),
        role: "user",
        source: Object.freeze({ kind: "sema-governance" }),
        content: Object.freeze([Object.freeze({ type: "text", text: "Sema: " + decisao.motivo })]),
      }));
    } catch {
      if (!signal.aborted) ctx.logger.warn("Sema: avaliação de conclusão indisponível.");
    }
  });
}
