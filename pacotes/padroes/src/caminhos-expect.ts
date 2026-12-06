// SEMA-GOVERNED: sema.produto.geradores_codigo_governado
// Contrato: contratos/sema/geradores_codigo_governado.sema
// Descrição: mantém os caminhos aninhados do expect durante a geração.

type CampoExpect = { nome: string; tipo: string; tipoOriginal?: string };
type BlocoExpect = {
  campos: readonly CampoExpect[];
  blocos: readonly { nome: string; conteudo: BlocoExpect }[];
};

export function camposExpect(
  bloco: BlocoExpect,
  prefixo: readonly string[] = [],
): { caminho: string[]; valor: string }[] {
  return [
    ...bloco.campos.map((campo) => ({
      caminho: [...prefixo, ...campo.nome.split(".")],
      valor: campo.tipoOriginal || campo.tipo,
    })),
    ...bloco.blocos.flatMap((filho) =>
      camposExpect(filho.conteudo, [...prefixo, ...filho.nome.split(".")])),
  ];
}

export function resolverCamposExpect<T extends { nome: string; tipoBase: string }>(
  caminho: readonly string[],
  saida: readonly T[],
  tipos: ReadonlyMap<string, readonly T[]>,
): T[] | undefined {
  const campos: T[] = [];
  let origem = saida;
  for (const nome of caminho) {
    const campo = origem.find((item) => item.nome === nome);
    if (!campo) return undefined;
    campos.push(campo);
    origem = tipos.get(campo.tipoBase) ?? [];
  }
  return campos;
}
