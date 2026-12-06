// SEMA-GOVERNED: sema.produto.rust.analise_estatica
// Descrição: testa a extração estática de assinaturas e a composição local de rotas Axum.

import assert from "node:assert/strict";
import { test } from "node:test";
import { analisarCodigoRust, mapearTipoRustParaSema } from "../../pacotes/cli/src/rust-http.js";

test("analisa Rust multiline, qualificadores, genéricos e escopos impl e mod", () => {
  const { simbolos } = analisarCodigoRust(`
    trait SomenteDeclaracao { fn ausente(&self) -> u64; }
    mod reports {
        pub struct Reader;
        impl<T> Read<T> for Reader where T: Send {
            pub(crate) async fn read<'a>(
                &self,
                file: Option<&'a str>,
                rows: Vec<(u64, crate::Row)>,
                index: usize,
            ) -> Result<Option<u64>, crate::Error> where Self: Sync {
                todo!()
            }
        }
        fn list() {}
    }
  `);

  assert.equal(simbolos.length, 2);
  const leitura = simbolos.find((funcao) => funcao.simbolo === "reports.Reader.read");
  assert.equal(leitura?.retorno, "Result<Option<u64>, crate::Error>");
  assert.deepEqual(leitura?.parametros, [
    { nome: "file", tipoTexto: "Option<&'a str>", obrigatorio: false },
    { nome: "rows", tipoTexto: "Vec<(u64, crate::Row)>", obrigatorio: true },
    { nome: "index", tipoTexto: "usize", obrigatorio: true },
  ]);
  assert.equal(mapearTipoRustParaSema(leitura?.retorno), "Inteiro");
  assert.equal(mapearTipoRustParaSema(leitura?.parametros[0]?.tipoTexto), "Texto");
  assert.equal(mapearTipoRustParaSema(leitura?.parametros[1]?.tipoTexto), "Json");
  assert.equal(mapearTipoRustParaSema(leitura?.parametros[2]?.tipoTexto), "Inteiro");
});

test("compõe Router::nest e merge com literais, bindings e funções locais", () => {
  const { rotas } = analisarCodigoRust(`
    use axum::{extract::Path, routing::get, Router};

    fn app() -> Router {
        let mut routes = Router::new();
        routes = routes.merge(
            Router::new().nest(
                r#"/api/{org}"#,
                self::records(),
            ),
        );
        routes.nest("/status/", Router::new().route("/", get(status)))
    }

    fn records() -> Router {
        Router::new().route(
            "/records/{id}",
            axum::routing::get(
                read,
            ).post(write),
        )
    }

    async fn read(axum::extract::Path(ids): Path<(uuid::Uuid, u64)>) {}
    async fn write(Path(ids): Path<(uuid::Uuid, u64)>) {}
    async fn status() {}
  `);

  assert.deepEqual(rotas.map(({ metodo, caminho, simbolo }) => [metodo, caminho, simbolo]), [
    ["GET", "/api/{org}/records/{id}", "read"],
    ["POST", "/api/{org}/records/{id}", "write"],
    ["GET", "/status/", "status"],
  ]);
  assert.deepEqual(rotas[0]?.parametros, [
    { nome: "org", tipoSema: "Id" },
    { nome: "id", tipoSema: "Inteiro" },
  ]);
});

test("ignora comentários, literais, macros e montagens com prefixos dinâmicos", () => {
  const { simbolos, rotas } = analisarCodigoRust(`
    fn app() -> Router {
        // Router::new().route("/comentario", get(ignorar));
        /* Rust pode aninhar comentários. /* nested */ fn falso() {} */
        let _mensagem = r###"Router::new().route("/string", get(ignorar))"###;
        macro_rules! mock_route { () => { Router::new().route("/macro", get(ignorar)) } }
        mock_outra!(Router::new().route("/invocacao", get(ignorar)));
        let oculto = Router::new().route("/interno", get(ignorar));
        Router::new().nest(PREFIXO, oculto).route("/real", get(real))
    }
    fn real() {}
  `);

  assert.deepEqual(simbolos.map(({ simbolo }) => simbolo), ["app", "real"]);
  assert.deepEqual(rotas.map(({ caminho }) => caminho), ["/real"]);
});
