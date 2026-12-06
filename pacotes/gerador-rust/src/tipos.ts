// SEMA-GOVERNED: sema.produto.geradores_nativos
// Descrição: mapeia nomes, tipos, entidades e literais do IR para Rust.

import type { IrBlocoDeclarativo, IrCampo, IrModulo, IrTask } from "@sema/nucleo";
import { dividirTipoNoNivelRaiz, normalizarNomeParaSimbolo } from "@sema/padroes";

const PALAVRAS_RUST = new Set([
  "as", "async", "await", "break", "const", "continue", "crate", "dyn", "else", "enum", "extern",
  "false", "fn", "for", "if", "impl", "in", "let", "loop", "match", "mod", "move", "mut", "pub",
  "ref", "return", "self", "Self", "static", "struct", "super", "trait", "true", "type", "unsafe",
  "use", "where", "while", "abstract", "become", "box", "do", "final", "gen", "macro", "override",
  "priv", "try", "typeof", "unsized", "virtual", "yield",
]);
const TIPOS_RUST = new Set(["Box", "String", "Option", "Result", "Vec", "Some", "None", "Ok", "Err"]);
const TEXTO = new Set(["Texto", "Id", "Email", "Url", "Data", "DataHora", "Timestamp"]);

export type Tipo =
  | { classe: "texto" | "decimal" | "inteiro" | "booleano" | "json" | "vazio" }
  | { classe: "nomeado"; original: string }
  | { classe: "lista" | "opcao"; item: Tipo }
  | { classe: "mapa"; chave: Tipo; item: Tipo }
  | { classe: "uniao"; alternativas: Tipo[] };

type Modelo = { nome: string; campos: IrCampo[]; invariantes: string[] };

export function comentarioRust(texto: string): string {
  return texto.replace(/[\r\n\u0000]+/gu, " ").trim();
}

export function textoRust(texto: string): string {
  return '"' + Array.from(texto, (caractere) => {
    if (caractere === '"' || caractere === "\\") return "\\" + caractere;
    const ponto = caractere.codePointAt(0)!;
    return ponto < 32 || ponto === 127 ? "\\u{" + ponto.toString(16) + "}" : caractere;
  }).join("") + '"';
}

export function nomeRust(valor: string, pascal = false): string {
  const partes = (normalizarNomeParaSimbolo(valor.normalize("NFKD").replace(/\p{M}/gu, "")) || "sema")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2").split("_");
  let nome = pascal
    ? partes.map((parte) => parte[0]!.toUpperCase() + parte.slice(1).toLowerCase()).join("")
    : partes.join("_").toLowerCase();
  if (/^\d/u.test(nome)) nome = (pascal ? "Sema" : "sema_") + nome;
  if (PALAVRAS_RUST.has(nome)) nome += pascal ? "Sema" : "_sema";
  return nome;
}

function reservar(nome: string, usados: Set<string>): string {
  let candidato = nome;
  let indice = 2;
  while (usados.has(candidato)) candidato = nome + "_" + indice++;
  usados.add(candidato);
  return candidato;
}

function tipoDeclarado(declaracao: string): Tipo {
  const tipo = declaracao.trim();
  // O IR normaliza o opcional do campo inteiro antes de resolver uniões.
  if (tipo.endsWith("?")) return { classe: "opcao", item: tipoDeclarado(tipo.slice(0, -1)) };
  if (/^Opcional<.+>$/u.test(tipo)) return { classe: "opcao", item: tipoDeclarado(tipo.slice(9, -1)) };
  const alternativas = dividirTipoNoNivelRaiz(tipo, "|");
  if (alternativas.length > 1) return { classe: "uniao", alternativas: alternativas.map(tipoDeclarado) };
  if (tipo.endsWith("[]")) return { classe: "lista", item: tipoDeclarado(tipo.slice(0, -2)) };
  if (/^Lista<.+>$/u.test(tipo)) return { classe: "lista", item: tipoDeclarado(tipo.slice(6, -1)) };
  if (/^Mapa<.+>$/u.test(tipo)) {
    const [chave, valor] = dividirTipoNoNivelRaiz(tipo.slice(5, -1), ",");
    return { classe: "mapa", chave: tipoDeclarado(chave ?? "Texto"), item: tipoDeclarado(valor ?? "Json") };
  }
  if (TEXTO.has(tipo)) return { classe: "texto" };
  if (tipo === "Numero" || tipo === "Decimal") return { classe: "decimal" };
  if (tipo === "Inteiro") return { classe: "inteiro" };
  if (tipo === "Booleano") return { classe: "booleano" };
  if (tipo === "Vazio") return { classe: "vazio" };
  if (tipo === "Lista") return { classe: "lista", item: { classe: "json" } };
  if (tipo === "Mapa" || tipo === "Objeto") return { classe: "mapa", chave: { classe: "texto" }, item: { classe: "json" } };
  if (!tipo || tipo === "Json") return { classe: "json" };
  return { classe: "nomeado", original: tipo };
}

export function tipoCampo(campo: IrCampo): Tipo {
  if (campo.cardinalidade === "uniao") {
    const tipo: Tipo = { classe: "uniao", alternativas: campo.tiposAlternativos.map(tipoDeclarado) };
    return campo.opcional ? { classe: "opcao", item: tipo } : tipo;
  }
  const tipo = tipoDeclarado(campo.tipo);
  return campo.opcional && tipo.classe !== "opcao" ? { classe: "opcao", item: tipo } : tipo;
}

function modelosIr(modulo: IrModulo): Modelo[] {
  return [
    ...modulo.types.map((tipo) => ({
      nome: tipo.nome,
      campos: tipo.definicao.campos,
      invariantes: tipo.invariantes.map((item) => item.textoOriginal),
    })),
    ...modulo.entities.map((entidade) => ({
      nome: entidade.nome,
      campos: entidade.campos,
      invariantes: entidade.invariantes.map((item) => item.textoOriginal),
    })),
  ];
}

export class TiposRust {
  readonly modelos: Map<string, Modelo>;
  readonly enums: Map<string, Map<string, string>>;
  readonly tarefas: Map<IrTask, { nome: string; entrada: string; saida: string }>;
  private readonly nomes = new Map<string, string>();
  private readonly campos = new WeakMap<IrCampo[], Map<string, string>>();
  private readonly nomesUsados = new Set(TIPOS_RUST);
  private readonly externos = new Set<string>();
  private readonly unioes = new Map<string, { nome: string; tipo: Extract<Tipo, { classe: "uniao" }>; origem?: string }>();

  constructor(modulo: IrModulo) {
    this.modelos = new Map(modelosIr(modulo).map((modelo) => [modelo.nome, modelo]));
    this.enums = new Map(modulo.enums.map((item) => {
      const usados = new Set<string>();
      return [item.nome, new Map(item.valores.map((valor) => [valor, reservar(nomeRust(valor, true), usados)]))];
    }));
    for (const nome of ["SemaErro", "SemaJson", "SemaCampo", "SemaTask", "SemaRota", "SemaSuperficie"]) {
      this.nomesUsados.add(nome);
    }
    for (const nome of [...this.modelos.keys(), ...this.enums.keys()]) this.nomeTipo(nome);

    const usados = new Set<string>();
    this.tarefas = new Map(modulo.tasks.map((task) => {
      const base = nomeRust(task.nome);
      let nome = base;
      let indice = 2;
      while (usados.has(nome) || usados.has(nome + "_com")) nome = base + "_" + indice++;
      usados.add(nome);
      usados.add(nome + "_com");
      return [task, {
        nome,
        entrada: reservar(nomeRust(task.nome, true) + "Entrada", this.nomesUsados),
        saida: reservar(nomeRust(task.nome, true) + "Saida", this.nomesUsados),
      }];
    }));
  }

  nomeTipo(original: string): string {
    let nome = this.nomes.get(original);
    if (nome === undefined) {
      nome = reservar(nomeRust(original, true), this.nomesUsados);
      this.nomes.set(original, nome);
    }
    return nome;
  }

  nomeCampo(campos: IrCampo[], original: string): string {
    let nomes = this.campos.get(campos);
    if (!nomes) {
      const usados = new Set<string>();
      nomes = new Map(campos.map((campo) => [campo.nome, reservar(nomeRust(campo.nome), usados)]));
      this.campos.set(campos, nomes);
    }
    return nomes.get(original)!;
  }

  private referenciaDireta(tipo: Tipo, alvo: string, vistos: Set<string>): boolean {
    if (tipo.classe === "opcao") return this.referenciaDireta(tipo.item, alvo, vistos);
    if (tipo.classe === "uniao") return tipo.alternativas.some((item) => this.referenciaDireta(item, alvo, vistos));
    if (tipo.classe !== "nomeado" || vistos.has(tipo.original)) return false;
    if (tipo.original === alvo) return true;
    vistos.add(tipo.original);
    return this.modelos.get(tipo.original)?.campos.some((campo) => this.referenciaDireta(tipoCampo(campo), alvo, vistos)) ?? false;
  }

  precisaBox(tipo: Extract<Tipo, { classe: "nomeado" }>, origem?: string): boolean {
    return origem !== undefined && this.referenciaDireta(tipo, origem, new Set());
  }

  mapaOrdenado(chave: Tipo): boolean {
    return chave.classe === "texto" || chave.classe === "inteiro" || chave.classe === "booleano"
      || (chave.classe === "nomeado" && this.enums.has(chave.original));
  }

  renderizar(tipo: Tipo, origem?: string): string {
    switch (tipo.classe) {
      case "texto": return "String";
      case "decimal": return "f64";
      case "inteiro": return "i64";
      case "booleano": return "bool";
      case "json": return "SemaJson";
      case "vazio": return "()";
      case "lista": return "Vec<" + this.renderizar(tipo.item) + ">";
      case "opcao": return "Option<" + this.renderizar(tipo.item, origem) + ">";
      case "mapa": {
        const chave = this.renderizar(tipo.chave);
        const item = this.renderizar(tipo.item);
        if (this.mapaOrdenado(tipo.chave)) return "::std::collections::BTreeMap<" + chave + ", " + item + ">";
        // Chaves como f64 e Json não implementam Ord em Rust.
        return "Vec<(" + chave + ", " + item + ")>";
      }
      case "nomeado": {
        if (!this.modelos.has(tipo.original) && !this.enums.has(tipo.original)) this.externos.add(tipo.original);
        const nome = this.nomeTipo(tipo.original);
        return this.precisaBox(tipo, origem) ? "Box<" + nome + ">" : nome;
      }
      case "uniao": {
        // A origem distingue uniões que precisam quebrar um ciclo de structs com Box.
        const chave = JSON.stringify([tipo, origem]);
        let uniao = this.unioes.get(chave);
        if (!uniao) {
          const nome = reservar("SemaUniao" + (this.unioes.size + 1), this.nomesUsados);
          uniao = { nome, tipo, origem };
          this.unioes.set(chave, uniao);
        }
        return uniao.nome;
      }
    }
  }

  struct(nome: string, campos: IrCampo[], origem?: string): string {
    const linhas = campos.map((campo) =>
      "    pub " + this.nomeCampo(campos, campo.nome) + ": " + this.renderizar(tipoCampo(campo), origem) + ",");
    return "#[derive(Debug, Clone, PartialEq)]\npub struct " + nome + " {\n" + linhas.join("\n") + "\n}";
  }

  declaracoes(): string[] {
    const enums = Array.from(this.enums, ([original, valores]) =>
      "#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]\npub enum " + this.nomeTipo(original) + " {\n"
      + Array.from(valores.values(), (valor) => "    " + valor + ",").join("\n") + "\n}");
    const modelos = Array.from(this.modelos.values(), (modelo) => [
      ...modelo.invariantes.map((item) => "// SEMA-UNENFORCED: invariante de domínio: " + comentarioRust(item)),
      this.struct(this.nomeTipo(modelo.nome), modelo.campos, modelo.nome),
    ].join("\n"));
    const unioes: string[] = [];
    for (const { nome, tipo, origem } of this.unioes.values()) {
      const variantes = tipo.alternativas.map((item, indice) =>
        "    Alternativa" + (indice + 1) + "(" + this.renderizar(item, origem) + "),");
      unioes.push("#[derive(Debug, Clone, PartialEq)]\npub enum " + nome + " {\n" + variantes.join("\n") + "\n}");
    }
    const externos = Array.from(this.externos, (original) =>
      "// SEMA-UNENFORCED: tipo externo " + comentarioRust(original) + " requer mapeamento da aplicação.\n"
      + "#[derive(Debug, Clone, PartialEq)]\npub struct " + this.nomeTipo(original) + "(pub SemaJson);");
    return [...enums, ...modelos, ...unioes, ...externos];
  }
}

export type ValorLiteral =
  | { forma: "texto" | "atomo"; valor: string }
  | { forma: "lista"; valor: ValorLiteral[] }
  | { forma: "objeto"; valor: Map<string, ValorLiteral> };

export function lerLiteral(original: string): ValorLiteral | undefined {
  const texto = original.trim();
  if (!texto) return undefined;
  if (!texto.startsWith("[") && !texto.startsWith("{") && !texto.startsWith('"')) {
    return { forma: "atomo", valor: texto };
  }

  const tokens = /"(?:[^"\\]|\\.)*"|[{}\[\],:]|[^{}\[\],:"\s]+/gyu;
  let posicao = 0;
  let atual: string | undefined;
  function avancar(): void {
    while (/\s/u.test(texto[posicao] ?? "")) posicao++;
    tokens.lastIndex = posicao;
    const token = tokens.exec(texto);
    atual = token?.[0];
    if (token) posicao = tokens.lastIndex;
  }

  function ler(): ValorLiteral {
    const token = atual;
    if (token === undefined || ["}", "]", ",", ":"].includes(token)) throw new Error("Literal incompleto");
    avancar();
    if (token === "[") {
      const itens: ValorLiteral[] = [];
      while (atual !== "]") {
        itens.push(ler());
        if (atual === "]") break;
        if (atual !== ",") throw new Error("Separador da lista ausente");
        avancar();
      }
      avancar();
      return { forma: "lista", valor: itens };
    }
    if (token === "{") {
      const campos = new Map<string, ValorLiteral>();
      while (atual !== "}") {
        const chave = atual;
        if (!chave || /^[{}\[\],:]$/u.test(chave)) throw new Error("Chave ausente");
        const nome: string = chave.startsWith('"') ? JSON.parse(chave) : chave;
        avancar();
        if (atual !== ":" || campos.has(nome)) throw new Error("Campo inválido");
        avancar();
        campos.set(nome, ler());
        if ((atual as string | undefined) === "}") break;
        if ((atual as string | undefined) !== ",") throw new Error("Separador do objeto ausente");
        avancar();
      }
      avancar();
      return { forma: "objeto", valor: campos };
    }
    if (token.startsWith('"')) return { forma: "texto", valor: JSON.parse(token) };
    return { forma: "atomo", valor: token };
  }

  try {
    avancar();
    const valor = ler();
    return !atual && posicao === texto.length ? valor : undefined;
  } catch {
    return undefined;
  }
}

export function literalAninhado(bloco: IrBlocoDeclarativo): ValorLiteral | undefined {
  if (bloco.linhas.length) return undefined;
  const valor = new Map<string, ValorLiteral>();
  for (const campo of bloco.campos) {
    const literal = lerLiteral(campo.tipo);
    if (!literal || valor.has(campo.nome)) return undefined;
    valor.set(campo.nome, literal);
  }
  for (const subbloco of bloco.blocos) {
    const literal = literalAninhado(subbloco.conteudo);
    if (!literal || valor.has(subbloco.nome)) return undefined;
    valor.set(subbloco.nome, literal);
  }
  return { forma: "objeto", valor };
}

export function ehNulo(valor: ValorLiteral): boolean {
  return valor.forma === "atomo" && ["nulo", "null"].includes(valor.valor.toLowerCase());
}

function numeroRust(valor: ValorLiteral, inteiro: boolean): string | undefined {
  if (valor.forma !== "atomo") return undefined;
  const texto = valor.valor;
  if (inteiro) {
    if (!/^[+-]?\d+$/u.test(texto)) return undefined;
    const numero = BigInt(texto);
    return numero >= -(2n ** 63n) && numero < 2n ** 63n ? numero.toString() + "_i64" : undefined;
  }
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu.test(texto) || !Number.isFinite(Number(texto))) return undefined;
  return (Object.is(Number(texto), -0) ? "-0" : String(Number(texto))) + "_f64";
}

function booleanoRust(valor: ValorLiteral): string | undefined {
  if (valor.forma !== "atomo") return undefined;
  if (["true", "verdadeiro"].includes(valor.valor.toLowerCase())) return "true";
  if (["false", "falso"].includes(valor.valor.toLowerCase())) return "false";
  return undefined;
}

function textoPossivel(valor: ValorLiteral): string | undefined {
  if (valor.forma === "texto") return valor.valor;
  if (valor.forma === "atomo" && !ehNulo(valor) && !booleanoRust(valor) && !numeroRust(valor, false)) return valor.valor;
  return undefined;
}

export function literalRust(valor: ValorLiteral, tipo: Tipo, tipos: TiposRust, origem?: string): string | undefined {
  switch (tipo.classe) {
    case "texto": {
      const texto = textoPossivel(valor);
      return texto !== undefined ? "String::from(" + textoRust(texto) + ")" : undefined;
    }
    case "booleano": return booleanoRust(valor);
    case "decimal": return numeroRust(valor, false);
    case "inteiro": return numeroRust(valor, true);
    case "vazio": return ehNulo(valor) ? "()" : undefined;
    case "opcao": {
      if (ehNulo(valor)) return "None";
      const parte = literalRust(valor, tipo.item, tipos, origem);
      return parte !== undefined ? "Some(" + parte + ")" : undefined;
    }
    case "lista": {
      if (valor.forma !== "lista") return undefined;
      const itens = valor.valor.map((item) => literalRust(item, tipo.item, tipos));
      return itens.every((item) => item !== undefined) ? "vec![" + itens.join(", ") + "]" : undefined;
    }
    case "mapa": {
      if (valor.forma !== "objeto") return undefined;
      const itens = Array.from(valor.valor, ([chave, valor]) => {
        const k = literalRust({ forma: tipo.chave.classe === "texto" ? "texto" : "atomo", valor: chave }, tipo.chave, tipos);
        const v = literalRust(valor, tipo.item, tipos);
        return k !== undefined && v !== undefined ? "(" + k + ", " + v + ")" : undefined;
      });
      if (itens.some((item) => item === undefined)) return undefined;
      return tipos.mapaOrdenado(tipo.chave)
        ? "::std::collections::BTreeMap::from([" + itens.join(", ") + "])"
        : "vec![" + itens.join(", ") + "]";
    }
    case "nomeado": {
      const nome = tipos.nomeTipo(tipo.original);
      const valores = tipos.enums.get(tipo.original);
      if (valores) {
        const variante = valor.forma === "texto" || valor.forma === "atomo" ? valores.get(valor.valor) : undefined;
        return variante !== undefined ? nome + "::" + variante : undefined;
      }
      const modelo = tipos.modelos.get(tipo.original);
      if (!modelo) {
        const json = literalJson(valor, tipos);
        return json !== undefined ? nome + "(" + json + ")" : undefined;
      }
      if (valor.forma !== "objeto") return undefined;
      const campos = inicializadoresRust(valor.valor, modelo.campos, tipos, modelo.nome);
      if (!campos) return undefined;
      const codigo = nome + " { " + campos.join(", ") + " }";
      return tipos.precisaBox(tipo, origem) ? "Box::new(" + codigo + ")" : codigo;
    }
    case "uniao": {
      for (const [indice, alternativa] of tipo.alternativas.entries()) {
        const parte = literalRust(valor, alternativa, tipos, origem);
        if (parte !== undefined) return tipos.renderizar(tipo, origem) + "::Alternativa" + (indice + 1) + "(" + parte + ")";
      }
      return undefined;
    }
    case "json": return literalJson(valor, tipos);
  }
}

function literalJson(valor: ValorLiteral, tipos: TiposRust): string | undefined {
  if (ehNulo(valor)) return "SemaJson::Nulo";
  const booleano = booleanoRust(valor);
  if (booleano !== undefined) return "SemaJson::Booleano(" + booleano + ")";
  const numero = numeroRust(valor, false);
  if (numero !== undefined) return "SemaJson::Numero(" + numero + ")";
  const texto = textoPossivel(valor);
  if (texto !== undefined) return "SemaJson::Texto(String::from(" + textoRust(texto) + "))";
  const codigo = valor.forma === "lista"
    ? literalRust(valor, { classe: "lista", item: { classe: "json" } }, tipos)
    : literalRust(valor, { classe: "mapa", chave: { classe: "texto" }, item: { classe: "json" } }, tipos);
  if (codigo === undefined) return undefined;
  return "SemaJson::" + (valor.forma === "lista" ? "Lista" : "Objeto") + "(" + codigo + ")";
}

export function inicializadoresRust(
  valores: Map<string, ValorLiteral>, campos: IrCampo[], tipos: TiposRust, origem?: string,
): string[] | undefined {
  if (Array.from(valores.keys()).some((nome) => !campos.some((item) => item.nome === nome))) return undefined;
  const partes = campos.map((campo) => {
    const tipo = tipoCampo(campo);
    const valor = valores.get(campo.nome);
    const literal = valor !== undefined ? literalRust(valor, tipo, tipos, origem) : tipo.classe === "opcao" ? "None" : undefined;
    return literal !== undefined ? tipos.nomeCampo(campos, campo.nome) + ": " + literal : undefined;
  });
  return partes.every((parte) => parte !== undefined) ? partes : undefined;
}
