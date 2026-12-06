// SEMA-GOVERNED: sema.produto.governanca_ia.contexto.indice, sema.produto.governanca_ia.contexto.drift_pack, sema.produto.governanca_ia.contexto.entrypoint_pack
// Descrição: prova que os pacotes compactos preservam evidência necessária e descartam contexto redundante de forma determinística.
import assert from "node:assert/strict";
import test from "node:test";
import { criarEntrypointPack } from "../../pacotes/cli/src/entrypointPack.js";
import { criarGuiaCapacidadeIa, criarAgentContextPack } from "../../pacotes/cli/src/agentContextPack.js";
import { criarDriftPack } from "../../pacotes/cli/src/driftPack.js";
import { selecionarIndiceContexto } from "../../pacotes/cli/src/indexPack.js";
import type { ResultadoDrift } from "../../pacotes/cli/src/drift.part01.js";
import { validarSintaxeInvocacaoPublica } from "../../pacotes/cli/src/cliGrammar.js";

test("index-pack seleciona módulos relacionados e não envia o índice bruto", () => {
  const pacote = selecionarIndiceContexto({
    request: "cancelar agendamento",
    baseProject: "C:/projeto",
    sourceIndexChars: 40_000,
    modulos: [
      {
        arquivo: "agenda.sema",
        modulo: "app.agenda",
        faz: "gerencia agendamentos e cancelamentos",
        tarefasPrincipais: ["cancelar_agendamento", "criar_agendamento"],
        regrasCriticas: ["cancelamento deve registrar motivo"],
        efeitos: ["persistir cancelamento"],
        riscosPrincipais: ["dupla reserva"],
        lacunas: [],
        arquivosProvaveis: ["src/agenda.ts"],
        arquivosProvaveisEditar: ["src/agenda.ts"],
        checksSugeridos: ["validar cancelamento"],
        testesMinimos: ["cancelamento"],
      },
      {
        arquivo: "financeiro.sema",
        modulo: "app.financeiro",
        faz: "concilia pagamentos",
        tarefasPrincipais: ["conciliar_pagamento"],
        regrasCriticas: [],
        efeitos: [],
        riscosPrincipais: [],
        lacunas: [],
        arquivosProvaveis: ["src/financeiro.ts"],
        arquivosProvaveisEditar: [],
        checksSugeridos: [],
        testesMinimos: [],
      },
    ],
  });
  assert.equal(pacote.schema, "sema.ai.index-pack/v1");
  assert.equal(pacote.authority.rawIndexForwarded, false);
  assert.equal(pacote.matches.length, 1);
  assert.equal(pacote.matches[0]?.module, "app.agenda");
  assert.ok(pacote.telemetry.reductionPercent > 0);
});

test("index-pack mantém arquivos de navegação não mencionados sem ampliar edição", () => {
  const modulo = {
    arquivo: "contratos/exportacao.sema",
    modulo: "app.exportacao",
    faz: "exporta registros em CSV",
    tarefasPrincipais: ["exportar_csv"],
    regrasCriticas: [],
    efeitos: [],
    riscosPrincipais: [],
    lacunas: [],
    arquivosProvaveis: ["src/serializador.ts", ...Array.from({ length: 9 }, (_, i) => `src/parte-${i}.ts`), "src/csv.ts"],
    arquivosProvaveisEditar: ["src/serializador.ts"],
    checksSugeridos: [],
    testesMinimos: [],
  };
  const pacote = selecionarIndiceContexto({
    request: "CSV",
    baseProject: "/projeto",
    modulos: [modulo, { ...modulo, modulo: "app.financeiro", faz: "concilia faturas",
      tarefasPrincipais: [], arquivosProvaveis: ["src/faturas.ts"], arquivosProvaveisEditar: [] }],
  });
  assert.equal(pacote.matches.length, 1);
  assert.equal(pacote.matches[0]?.module, "app.exportacao");
  assert.deepEqual(pacote.matches[0]?.likelyFiles, [
    "src/csv.ts", "src/serializador.ts", ...Array.from({ length: 6 }, (_, i) => `src/parte-${i}.ts`),
  ]);
  assert.deepEqual(pacote.matches[0]?.filesToEdit, []);
  assert.equal(pacote.authority.executionRequiresFreshValidation, true);
  const semNomeDeArquivo = selecionarIndiceContexto({
    request: "exportação",
    baseProject: "/projeto",
    modulos: [modulo],
  });
  assert.equal(semNomeDeArquivo.matches[0]?.likelyFiles[0], "src/serializador.ts");
  assert.equal(semNomeDeArquivo.matches[0]?.likelyFiles.length, 8);
  assert.deepEqual(semNomeDeArquivo.matches[0]?.filesToEdit, []);
});

test("index-pack projeta o resumo inteiro quando não existe pedido explícito", () => {
  const pacote = selecionarIndiceContexto({
    request: "resumo:micro",
    baseProject: "C:/projeto",
    sourceIndexChars: 40_000,
    modulos: [
      {
        arquivo: "agenda.sema",
        modulo: "app.agenda",
        faz: "gerencia agendamentos",
        tarefasPrincipais: ["criar_agendamento"],
        regrasCriticas: [],
        efeitos: [],
        riscosPrincipais: [],
        lacunas: [],
        arquivosProvaveis: [],
        arquivosProvaveisEditar: [],
        checksSugeridos: [],
        testesMinimos: [],
      },
      {
        arquivo: "financeiro.sema",
        modulo: "app.financeiro",
        faz: "concilia pagamentos",
        tarefasPrincipais: ["conciliar_pagamento"],
        regrasCriticas: [],
        efeitos: [],
        riscosPrincipais: [],
        lacunas: [],
        arquivosProvaveis: [],
        arquivosProvaveisEditar: [],
        checksSugeridos: [],
        testesMinimos: [],
      },
    ],
  });
  assert.equal(pacote.selection, "deterministic_summary_projection");
  assert.equal(pacote.matches.length, 2);
  assert.deepEqual(pacote.matches.map((item) => item.module).sort(), ["app.agenda", "app.financeiro"]);
});

test("drift-pack preserva trava e divergência, omitindo somente detalhes válidos", () => {
  const resultado = {
    sucesso: false,
    escopo_aplicado: { escopo: "arquivo", cache: { modo: "fresh" } },
    modulos: [{ caminho: "x.sema", modulo: "app.x", tasks: 1, routes: 0 }],
    tasks: [{ modulo: "app.x", task: "salvar", impls: 1, implsValidos: 0, implsQuebrados: 1, semImplementacao: false, scoreSemantico: 70, confiancaVinculo: "media", riscoOperacional: "alto", lacunas: ["impl quebrada"], arquivosProvaveisEditar: ["src/x.ts"], checksSugeridos: ["verificar"] }],
    impls_validos: [{ modulo: "app.x", task: "ler", origem: "ts", caminho: "src/x.ts", status: "resolvido" }],
    impls_quebrados: [{ modulo: "app.x", task: "salvar", origem: "ts", caminho: "src/x.ts", status: "quebrado" }],
    vinculos_validos: [],
    vinculos_quebrados: [{ modulo: "app.x", donoTipo: "task", dono: "salvar", tipo: "arquivo", valor: "src/x.ts", status: "nao_encontrado", confianca: "baixa" }],
    vinculos_fora_do_escopo: [],
    rotas_divergentes: [],
    recursos_validos: [],
    recursos_divergentes: [],
    persistencia_real: [],
    resumo_operacional: {
      scoreMedio: 70, confiancaGeral: "media", pontuacaoAbaixoDoPiso: true, pontuacaoAbaixoDoAlvo: true,
      travasPontuacao: ["impl quebrada"], riscosPrincipais: ["salvar não rastreável"], oQueTocar: ["src/x.ts"],
      oQueValidar: ["sema verificar"], oQueEstaFrouxo: ["vínculo"], oQueFoiInferido: [],
    },
    diagnosticos: [{ tipo: "impl_quebrado", modulo: "app.x", task: "salvar", severidade: "erro", mensagem: "símbolo ausente" }],
  } as unknown as ResultadoDrift;
  const pacote = criarDriftPack(resultado, { rawDriftChars: 20_000 });
  assert.equal(pacote.schema, "sema.ai.drift-pack/v1");
  assert.equal(pacote.authority.rawDriftForwarded, false);
  assert.equal(pacote.counts.brokenImplementations, 1);
  assert.equal(pacote.blockers.implementations[0]?.task, "salvar");
  assert.equal(pacote.blockers.links[0]?.status, "nao_encontrado");
  assert.equal(pacote.blockers.diagnostics[0]?.mensagem, "símbolo ausente");
  assert.deepEqual(pacote.blockers.tasksWithoutImplementation[0]?.lacunas, ["impl quebrada"]);
  assert.deepEqual(pacote.blockers.tasksWithGaps, pacote.blockers.tasksWithoutImplementation);
  assert.deepEqual(pacote.guidance.touchFirst, ["src/x.ts"]);
  assert.ok(pacote.guidance.validate.includes("verificar"));
  assert.equal(pacote.telemetry.packChars, JSON.stringify(pacote, null, 2).length);
  assert.ok(pacote.telemetry.reductionPercent > 0);
  // Exercise the consumer-visible JSON, including evidence-only gaps and scope.
  const baseTask = resultado.tasks[0]!;
  const variantes = [
    { task: "sem_impl", semImplementacao: true, implsQuebrados: 0, lacunas: [] },
    { task: "sem_prova", semImplementacao: false, implsQuebrados: 0, lacunas: ["sem_evidencia_verificada"] },
    { task: "quebrada", semImplementacao: false, implsQuebrados: 1, lacunas: [] },
    { task: "saudavel", semImplementacao: false, implsQuebrados: 0, lacunas: [] },
    { task: "outro_modulo", modulo: "app.y", semImplementacao: true, implsQuebrados: 0, lacunas: [] },
  ];
  const entrada = { ...resultado, tasks: variantes.map((item) => ({ ...baseTask, ...item })) };
  const scoped = criarDriftPack(entrada, { targetModule: "app.x" });
  const json = JSON.parse(JSON.stringify(scoped));
  assert.deepEqual(json.blockers.tasksWithGaps.map((item: { task: string }) => item.task), ["sem_impl", "sem_prova", "quebrada"]);
  assert.deepEqual(json.blockers.tasksWithoutImplementation, json.blockers.tasksWithGaps);
  assert.equal(json.blockers.tasksWithGaps[1].semImplementacao, false);
  assert.deepEqual(json.blockers.tasksWithGaps[1].lacunas, ["sem_evidencia_verificada"]);
  assert.equal(scoped.telemetry.packChars, JSON.stringify(scoped, null, 2).length);
  const vazio = criarDriftPack({ ...resultado, tasks: [] });
  assert.deepEqual(vazio.blockers.tasksWithGaps, []);
  assert.deepEqual(vazio.blockers.tasksWithoutImplementation, []);
});

test("entrypoint-pack preserva a política da capacidade escolhida sem duplicar o pack inteiro", () => {
  const agentContextPack = criarAgentContextPack(criarGuiaCapacidadeIa());
  const pacote = criarEntrypointPack({ agentContextPack, capacity: "media", rawAgentContextChars: 40_000 });
  assert.equal(pacote.schema, "sema.ai.entrypoint-pack/v1");
  assert.equal(pacote.capacity, "media");
  assert.match(pacote.context.policies.governedCode, /SEMA-GOVERNED/);
  assert.ok(pacote.context.failClosed.length > 0);
  assert.equal(pacote.authority.rawAgentContextForwarded, false);
  assert.ok(pacote.telemetry.reductionPercent > 0);
});

test("resumo sempre aceita a compactação automática e mantém os modos focados", () => {
  assert.equal(validarSintaxeInvocacaoPublica(["resumo", ".", "--micro", "--json"]).dispatchPermitido, true);
  assert.equal(validarSintaxeInvocacaoPublica(["resumo", ".", "--curto", "--json"]).dispatchPermitido, true);
  assert.equal(validarSintaxeInvocacaoPublica(["resumo", ".", "--medio", "--pedido", "cancelar", "--json"]).dispatchPermitido, true);
  assert.equal(validarSintaxeInvocacaoPublica(["resumo", ".", "--pacote", "--somente-pacote", "--pedido", "cancelar", "--json"]).dispatchPermitido, true);
  assert.equal(validarSintaxeInvocacaoPublica(["resumo", ".", "--somente-pacote", "--json"]).dispatchPermitido, true);
  assert.equal(validarSintaxeInvocacaoPublica(["drift", ".", "--pacote", "--json"]).dispatchPermitido, true);
  assert.equal(validarSintaxeInvocacaoPublica(["contexto-ia", "x.sema", "--pacote", "--capacidade", "media", "--json"]).dispatchPermitido, true);
  assert.throws(() => validarSintaxeInvocacaoPublica(["contexto-ia", "x.sema", "--capacidade", "inventada", "--json"]));
});
