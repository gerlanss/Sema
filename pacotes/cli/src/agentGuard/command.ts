// SEMA-GOVERNED: sema.produto.governanca_ia.execucao
// Descrição: Expõe pela CLI a ativação e os gates por sessão.
import { obterOpcao, obterOpcoesRepetidas } from "../cliArgs.js";
import {
  aprovarNavegadorAgente,
  aprovarReleaseAgente,
  configurarPoliticaAgente,
  executarReleaseAgente,
  FechamentoPendente,
  fecharMudancaAgente,
  localizarPoliticaAgente,
  vincularMudancaAgente,
} from "./decision.js";

function valores(args: string[], nome: string): string[] {
  return [...obterOpcoesRepetidas(args, nome),
    ...args.filter((arg) => arg.startsWith(nome + "=")).map((arg) => arg.slice(nome.length + 1))];
}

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
    const opcao = (nome: string) => (obterOpcao(args, nome) ?? valores(args, nome)[0])!;
    const sessao = opcao("--sessao");
    if (operacao === "vincular") {
      const preparado = await vincularMudancaAgente(
        workspace.base, sessao, opcao("--mudanca-id"), valores(args, "--alvo"), valores(args, "--teste-node"),
      );
      return emitir({ sucesso: true, ...preparado, mensagem: "Gates iniciais aprovados. Scaffold em " + preparado.scaffold + "." }, 0);
    }
    if (operacao === "aprovar-navegador") {
      const recibo = await aprovarNavegadorAgente(workspace.base, sessao, opcao("--mudanca-id"), opcao("--artefato-arquivo"));
      return emitir({ sucesso: true, ...recibo, mensagem: "Concessão CUA emitida para uma chamada exata." }, 0);
    }
    if (operacao === "aprovar-release") {
      const fase = opcao("--fase");
      const recibo = await aprovarReleaseAgente(workspace.base, sessao, opcao("--mudanca-id"),
        fase, opcao("--arquivo"), valores(args, "--dependencia"));
      return emitir({ sucesso: true, ...recibo, fase, mensagem: "Concessão emitida para uma única fase de release." }, 0);
    }
    if (operacao === "executar-release") {
      const resultado = await executarReleaseAgente(workspace.base, sessao, opcao("--concessao"));
      return emitir({ sucesso: true, ...resultado, mensagem: "Fase concluída com concessão consumida." }, 0);
    }
    if (operacao === "gravar") {
      const { gravarComGuardaAgente, lerPropostaAgente } = await import("./writer.js");
      const gravacao = await gravarComGuardaAgente(workspace.base, sessao,
        obterOpcao(args, "--arquivo")!, obterOpcao(args, "--sha256")!, await lerPropostaAgente());
      return emitir({ sucesso: true, ...gravacao, mensagem: "Arquivo gravado pelo processo Sema." }, 0);
    }
    const resultado = await fecharMudancaAgente(workspace.base, sessao);
    return emitir({ sucesso: true, ...resultado, mensagem: "Contrato, drift, documentos e execução dos testes conferidos." }, 0);
  } catch (erro) {
    if (erro instanceof FechamentoPendente) {
      return emitir({ sucesso: false, testes: erro.testes, cobertura: erro.cobertura, mensagem: erro.message }, 1);
    }
    const conhecida = erro instanceof Error && !("code" in erro) && !(erro instanceof SyntaxError);
    return emitir({
      sucesso: false,
      mensagem: conhecida ? (erro as Error).message : "Sema não concluiu o gate. Próximo passo: confira o escopo e a política com leitura nativa. Se a validação continuar indisponível, informe o operador antes de repetir.",
    }, 1);
  }
}
