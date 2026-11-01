# Database Boundary

The public Sema CLI does not require a database.

Sema reads contracts and source files from the local workspace. Any database used
by an application governed by Sema belongs to that application, not to the public
Sema CLI distribution.

## Public Rule

Do not ship private database material, real credentials, operational schemas, or
project-specific data in the public Sema package.

Application-specific database docs should live in the application repository
that owns the database.

## Historical migrations and contract bindings

Sema recognizes timestamped SQL migrations and Prisma's nested
`migrations/<14-digit-timestamp>_<name>/migration.sql` layout. Existing historical
SQL is exempt from header and line-budget repairs during drift and documentation
closure. This preserves bytes; it does not certify that a migration was applied.
Ordinary SQL and `schema.prisma` keep the existing governed-code checks.

Keep the historical file in `vinculos { arquivo: ".../migration.sql" }` when it
explains the contract. Bind current schema/code separately for the live behavior.
Do not delete a valid historical binding to improve the score. If a reference is
wrong or redundant, justify that semantic correction and retain necessary history;
missing files and broken symbols remain failures, including in historical SQL.

Before changing a migration, consult the application's runbook and verify its
application record and checksum in the relevant database. A timestamp or successful
drift is not that evidence. Applied SQL must retain its original bytes, including
comments. Restore accidental edits from the authoritative history; make behavior
changes in a new migration. New, confirmed unapplied migrations can receive the
required header before their first application. Sema does not query or modify the
database, restore history, or remove bindings automatically.

In full drift JSON, `resumo_operacional.migracoesHistoricas` lists the relevant
files and marks `aplicacao: "nao_verificada"` and `checksum: "nao_verificado"`.
The compact equivalent is `guidance.historicalMigrations`. This guidance is only
included when historical migrations occur in the selected scope. Such files stay
in the binding checks but are excluded from automatic editing suggestions.

See Prisma's [migration history guidance](https://www.prisma.io/docs/orm/v6/prisma-migrate/understanding-prisma-migrate/migration-histories).
