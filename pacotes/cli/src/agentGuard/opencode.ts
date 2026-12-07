// SEMA-GOVERNED: sema.produto.governanca_ia.execucao
// Descrição: aplica a decisão Sema por meio do hook nativo do OpenCode.
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { EventoAgente } from "./runtime.js";

interface OpenCodeWorkspace {
  readonly directory: string;
}

interface OpenCodeToolCall {
  readonly tool: string;
  readonly sessionID: string;
}

interface OperacaoOpenCode {
  readonly cwd: string;
  readonly sessao: string;
  readonly tool?: string;
  readonly args?: unknown;
}

interface DecisaoOpenCode {
  readonly permitido: boolean;
  readonly ativo: boolean;
  readonly motivo: string;
}

const entradaDoAdaptador = fileURLToPath(import.meta.url);
const limiteEntrada = 1024 * 1024;
const limiteSaida = 16 * 1024;
const ferramentasDeConsulta = new Set(["read", "glob", "grep", "question", "todowrite"]);

function reconhecerOperacao(
  tool: string | undefined,
  args: unknown,
  cwd: string,
  arquivosApplyPatch: (texto: string) => string[],
): Pick<EventoAgente, "fase" | "arquivos" | "comando"> {
  if (tool === undefined) return { fase: "inicio" };
  const valores = args !== null && typeof args === "object" ? args as Record<string, unknown> : {};
  if (ferramentasDeConsulta.has(tool)) return { fase: "ler" };

  if (tool === "write" || tool === "edit") {
    return { fase: "editar", arquivos: typeof valores.filePath === "string" ? [valores.filePath] : [] };
  }
  if (tool === "apply_patch") {
    return {
      fase: "editar",
      arquivos: typeof valores.patchText === "string" ? arquivosApplyPatch(valores.patchText) : [],
    };
  }
  if (tool === "bash" && typeof valores.command === "string"
    && (valores.workdir === undefined
      || (typeof valores.workdir === "string" && path.relative(cwd, path.resolve(cwd, valores.workdir)) === ""))) {
    return { fase: "shell", comando: valores.command };
  }
  return { fase: "desconhecido" };
}

function decisaoValida(valor: unknown): valor is DecisaoOpenCode {
  if (!valor || typeof valor !== "object") return false;
  const decisao = valor as Partial<DecisaoOpenCode>;
  return typeof decisao.permitido === "boolean" && typeof decisao.ativo === "boolean" && typeof decisao.motivo === "string";
}

// OpenCode may host plugins in bundled Bun. Sema's compiled graph runs in Node
// to keep activation independent of the plugin host's ESM resolution.
function verificarComNode(executavelNode: string, operacao: OperacaoOpenCode): Promise<DecisaoOpenCode> {
  const entrada = JSON.stringify(operacao);
  if (Buffer.byteLength(entrada) > limiteEntrada) return Promise.reject(new Error("Operação Sema grande demais."));

  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    delete env.NODE_OPTIONS;
    delete env.NODE_PATH;
    const processo = spawn(executavelNode, [entradaDoAdaptador], {
      cwd: operacao.cwd,
      env,
      stdio: ["pipe", "pipe", "ignore"],
      timeout: 25_000,
      windowsHide: true,
    });
    let saida = "";
    processo.stdout.setEncoding("utf8");
    processo.stdout.on("data", (text: string) => {
      saida += text;
      if (Buffer.byteLength(saida) > limiteSaida) {
        reject(new Error("Resposta do guarda inválida."));
        processo.kill();
      }
    });
    processo.once("error", reject);
    processo.stdin.once("error", reject);
    processo.once("close", (codigo) => {
      try {
        if (codigo !== 0) throw new Error("Processo do guarda falhou.");
        const valor: unknown = JSON.parse(saida);
        if (!decisaoValida(valor)) throw new Error("Resposta do guarda inválida.");
        resolve(valor);
      } catch (erro) {
        reject(erro);
      }
    });
    processo.stdin.end(entrada);
  });
}

export async function OpenCodeSema(
  { directory }: OpenCodeWorkspace,
  { executavelNode }: { executavelNode?: string } = {},
) {
  const avaliar = process.versions.bun === undefined && executavelNode === undefined
    ? decidirOperacaoOpenCode
    : (operacao: OperacaoOpenCode) => verificarComNode(executavelNode ?? "node", operacao);
  return {
    "tool.execute.before": async ({ tool, sessionID }: OpenCodeToolCall, output: { args: unknown }) => {
      let decisao: DecisaoOpenCode;
      try {
        decisao = await avaliar({ cwd: directory, sessao: sessionID, tool, args: output.args });
      } catch {
        throw new Error("Sema: avaliação da operação indisponível. Próximo passo: confira a instalação do Guard do OpenCode e informe ao operador se o hook não responder; não repita a operação.");
      }
      if (decisao.permitido !== true) throw new Error("Sema: " + decisao.motivo);
    },

    "experimental.chat.system.transform": async (
      { sessionID }: { sessionID?: string },
      output: { system: string[] },
    ) => {
      if (!sessionID) return;
      try {
        const decisao = await avaliar({ cwd: directory, sessao: sessionID });
        if (decisao.ativo) output.system.push("Sema: " + decisao.motivo);
      } catch {
        output.system.push("Sema: avaliação da governança indisponível. Próximo passo: confira a instalação do Guard do OpenCode antes de editar.");
      }
    },
  };
}

async function decidirOperacaoOpenCode({ cwd, sessao, tool, args }: OperacaoOpenCode): Promise<DecisaoOpenCode> {
  const { avaliarEventoAgente, arquivosApplyPatch } = await import("./runtime.js");
  return avaliarEventoAgente({
    cliente: "opencode",
    cwd,
    sessao,
    ...reconhecerOperacao(tool, args, cwd, arquivosApplyPatch),
    ...(tool === undefined || tool === "bash"
      ? { launcherSema: { executavelNode: process.execPath, shell: "opencode" } } : {}),
  });
}

async function responderAoHost(): Promise<void> {
  const partes: Buffer[] = [];
  let tamanho = 0;
  for await (const parte of process.stdin) {
    const buffer = Buffer.from(parte);
    tamanho += buffer.length;
    if (tamanho > limiteEntrada) throw new Error("Operação Sema grande demais.");
    partes.push(buffer);
  }
  const { cwd, sessao, tool, args } = JSON.parse(Buffer.concat(partes).toString("utf8")) as OperacaoOpenCode;
  if (typeof cwd !== "string" || typeof sessao !== "string" || (tool !== undefined && typeof tool !== "string")) {
    throw new Error("Operação Sema inválida.");
  }
  const decisao = await decidirOperacaoOpenCode({ cwd, sessao, ...(tool === undefined ? {} : { tool }), args });
  process.stdout.write(JSON.stringify(decisao));
}

if (process.argv[1] && path.resolve(process.argv[1]) === entradaDoAdaptador) {
  void responderAoHost().catch(() => { process.exitCode = 1; });
}
