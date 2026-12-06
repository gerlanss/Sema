// SEMA-GOVERNED: sema.produto.governanca_ia.execucao
// Descrição: grava texto de uma sessão isolada pelo único processo com acesso de escrita.
import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile, unlink } from "node:fs/promises";
import path from "node:path";
import { normalizarEscopo } from "../changeScope.js";
import { escreverArquivoWorkspaceSeguro, validarDestinosEscritaWorkspace } from "../workspaceWrite.js";
import { decidirOperacaoAgente } from "./decision.js";

const LIMITE = 256 * 1024;
const digest = (valor: Buffer | string) => createHash("sha256").update(valor).digest("hex");

export async function lerPropostaAgente(): Promise<string> {
  const partes: Buffer[] = [];
  let tamanho = 0;
  for await (const parte of process.stdin) {
    const bytes = Buffer.isBuffer(parte) ? parte : Buffer.from(parte as string);
    tamanho += bytes.length;
    if (tamanho > LIMITE) throw new Error("Proposta maior que 256 KiB. Próximo passo: reduza a proposta a uma alteração menor antes de reenviar.");
    partes.push(bytes);
  }
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.concat(partes));
}

export async function gravarComGuardaAgente(
  base: string, sessao: string, destino: string, hashAnterior: string, conteudo: string,
): Promise<{ gravou: true; sha256: string }> {
  if (!sessao.startsWith("bionic:") || !/^[a-f0-9]{64}$/u.test(hashAnterior)
      || Buffer.byteLength(conteudo, "utf8") > LIMITE || conteudo.includes("\0")) {
    throw new Error("Sessão isolada, SHA-256 e conteúdo de texto são obrigatórios.");
  }
  const [relativo] = normalizarEscopo(base, [destino]);
  const [arquivo] = await validarDestinosEscritaWorkspace(base, [relativo!]);
  if (!arquivo?.existe) throw new Error("O destino precisa existir para conferir o SHA-256 anterior.");
  const lock = ".sema/agentes/escrita-" + digest(process.platform === "win32" ? relativo!.toLowerCase() : relativo!);
  const recibo = randomUUID();
  const reserva = await escreverArquivoWorkspaceSeguro(base, lock, recibo);
  if (reserva.status !== "criado") throw new Error("Outra escrita está reservada para esse destino. Próximo passo: aguarde a escrita em andamento e releia o arquivo; não remova a reserva.");
  const guarda = await lstat(reserva.caminho, { bigint: true });
  try {
    const decisao = await decidirOperacaoAgente(base, sessao, "editar", [relativo!]);
    if (!decisao.permitido) throw new Error(decisao.motivo);
    const [atual] = await validarDestinosEscritaWorkspace(base, [relativo!]);
    if (!atual?.existe || digest(await readFile(atual.caminhoAbsoluto)) !== hashAnterior) {
      throw new Error("O destino mudou desde a leitura. Obtenha os bytes atuais antes de repetir.");
    }
    await escreverArquivoWorkspaceSeguro(base, relativo!, conteudo, { sobrescrever: true });
    return { gravou: true, sha256: digest(conteudo) };
  } finally {
    await validarDestinosEscritaWorkspace(base, [lock]);
    const fisico = await lstat(reserva.caminho, { bigint: true });
    if (fisico.dev === guarda.dev && fisico.ino === guarda.ino
        && await readFile(reserva.caminho, "utf8") === recibo) {
      await unlink(path.resolve(base, lock));
    }
  }
}
