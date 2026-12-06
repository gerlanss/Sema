// SEMA-GOVERNED: sema.governanca_ia_contexto
// Descrição: fixture Cargo/Axum para integração de importação e drift.

import { mkdir } from "node:fs/promises";
import path from "node:path";
import { escreverFutebotFixture as escrever } from "./futebot-fixture.base.js";

export async function criarProjetoRustAxum(base: string): Promise<void> {
  await Promise.all([
    mkdir(path.join(base, "contratos"), { recursive: true }),
    mkdir(path.join(base, "src"), { recursive: true }),
  ]);

  await escrever(base, "Cargo.toml", `[package]
name = "sema_axum_import_fixture"
version = "0.1.0"
edition = "2021"

[dependencies]
axum = "0.8"
`);

  await escrever(
    base,
    "sema.config.json",
    JSON.stringify({
      origens: ["./contratos"],
      diretoriosCodigo: ["./src"],
      fontesLegado: ["rust"],
      modoAdocao: "incremental",
      modoEstrito: true,
    }, null, 2),
  );

  await escrever(
    base,
    "src/main.rs",
    `use axum::{routing::{get, post}, Router};

mod handlers;

fn health_routes() -> Router {
    Router::new().route(
        "/{id}",
        get(crate::handlers::health),
    )
}

fn app() -> Router {
    let refresh = Router::new().route("/refresh", post(handlers::refresh));
    Router::new().nest("/health", health_routes().merge(refresh))
}

fn main() {
    let _app = app();
}
`,
  );

  await escrever(
    base,
    "src/handlers.rs",
    `use axum::extract::Path;

pub async fn health(
    Path(id): Path<u64>,
) -> &'static str {
    let _ = id;
    "ok"
}

pub async fn refresh() -> &'static str {
    "refreshed"
}
`,
  );

  await escrever(
    base,
    "contratos/http.sema",
    `module legado.rust.http {
  task health {
    input {
      id: Inteiro required
    }
    output {
      resultado: Texto
    }
    impl {
      rust: src.handlers.health
    }
    guarantees {
      resultado existe
    }
  }

  task refresh {
    output {
      resultado: Texto
    }
    impl {
      rust: src.handlers.refresh
    }
    guarantees {
      resultado existe
    }
  }

  route health_publico {
    metodo: GET
    caminho: "/health/{id}"
    task: health
  }

  route refresh_publico {
    metodo: POST
    caminho: /health/refresh
    task: refresh
  }
}
`,
  );
}
