// SEMA-GOVERNED: sema.produto.governanca_ia.execucao
// Descrição: Expõe pela CLI a ativação e os gates por sessão.
import { obterOpcao, obterOpcoesRepetidas } from "../cliArgs.js";
import {
  configurarPoliticaAgente,
  fecharMudancaAgente,
  localizarPoliticaAgente,
  vincularMudancaAgente,
} from "./decision.js";

export async function comandoGuardAgentes(operacao: string, args: string[], emJson: boolean): Promise<number> {
  const emitir = (dados: Record<string, unknown>, status: number) => {
    console.log(emJson ? JSON.stringify(dados) : String(dados.mensagem));
    return status;
  };
  const base = process.cwd();
  try {
    if (operacao === "agentes-on") {
      await configurarPoliticaAgente(base, JSON.parse(obterOpcao(args, "--teste")!));
      return emitir({ sucesso: true, mensagem: "Teste do workspace configurado. Confira se o agente carregou o hook do Sema." }, 0);
    }
    const workspace = await localizarPoliticaAgente(base);
    if (!workspace) throw new Error("A sessão precisa partir de um workspace governado pelo Sema.");
    const sessao = obterOpcao(args, "--sessao")!;
    if (operacao === "vincular") {
      const alvos = [
        ...obterOpcoesRepetidas(args, "--alvo"),
        ...args.filter((arg) => arg.startsWith("--alvo=")).map((arg) => arg.slice("--alvo=".length)),
      ];
      const preparado = await vincularMudancaAgente(workspace.base, sessao, obterOpcao(args, "--mudanca-id")!, alvos);
      return emitir({ sucesso: true, ...preparado, mensagem: "Gates iniciais aprovados. Scaffold em " + preparado.scaffold + "." }, 0);
    }
    if (operacao === "gravar") {
      const { gravarComGuardaAgente, lerPropostaAgente } = await import("./writer.js");
      const gravacao = await gravarComGuardaAgente(workspace.base, sessao,
        obterOpcao(args, "--arquivo")!, obterOpcao(args, "--sha256")!, await lerPropostaAgente());
      return emitir({ sucesso: true, ...gravacao, mensagem: "Arquivo gravado pelo processo Sema." }, 0);
    }
    const testes = await fecharMudancaAgente(workspace.base, sessao);
    return emitir({ sucesso: true, testes, mensagem: "Contrato, drift, documentos e execução dos testes conferidos." }, 0);
  } catch (erro) {
    const conhecida = erro instanceof Error && !("code" in erro) && !(erro instanceof SyntaxError);
    return emitir({
      sucesso: false,
      mensagem: conhecida ? (erro as Error).message : "Sema não concluiu o gate. Confira o escopo, os arquivos e a política.",
    }, 1);
  }
}
