import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";

export interface TestD1 {
  binding: D1Database;
  sqlite: DatabaseSync;
  /**
   * From now on every read (a SELECT or WITH statement) that names `table` after FROM or JOIN,
   * or every statement `reads` matches when one table holds several reads, rejects when it
   * executes, as an unavailable D1 read does. Writes keep working. A test asserts
   * `fired` so an injection that no longer matches the code under test fails instead of passing.
   * `message` replaces the synthetic error text (for example a D1 platform error); `times`
   * restores reads after that many failures.
   */
  failReads(target: string | RegExp, options?: { message?: string; times?: number }): ReadFailure;
  close(): void;
}

export interface ReadFailure {
  /** The table or statement pattern the failure targets. */
  readonly target: string;
  /** The error message every failed read carries. */
  readonly message: string;
  /** How many reads have failed so far. */
  readonly fired: number;
  restore(): void;
}

export function createTestD1(options: {
  /** "none" opens an existing database file without building the schema. */
  migrations?: "none";
  file?: string;
  timeout?: number;
  onPrepare?: (sql: string) => void;
  onBind?: (sql: string, values: readonly unknown[]) => void;
  beforeRun?: (sql: string) => void | Promise<void>;
  onBatch?: () => void;
} = {}): TestD1 {
  const sqlite = new DatabaseSync(options.file ?? ":memory:", {
    timeout: options.timeout ?? (options.file ? 5_000 : 0)
  });
  if (options.file) sqlite.exec("PRAGMA journal_mode = WAL");
  if (options.migrations !== "none") {
    for (const migration of migrationNames()) {
      sqlite.exec(readFileSync(new URL(`../../migrations/${migration}`, import.meta.url), "utf8"));
    }
  }
  const failures = new Set<ReadFailureState>();
  return {
    binding: new SqliteD1(sqlite, options, failures) as unknown as D1Database,
    sqlite,
    failReads(target, options = {}) {
      const name = typeof target === "string" ? target : target.source;
      const state: ReadFailureState = {
        target: name,
        message: options.message ?? `Synthetic ${name} read failure`,
        fired: 0,
        times: options.times ?? Infinity,
        reads: typeof target === "string"
          ? new RegExp(`^\\s*(?:SELECT|WITH)\\b[\\s\\S]*\\b(?:FROM|JOIN)\\s+${target}\\b`, "i")
          : target,
        restore: () => { failures.delete(state); }
      };
      failures.add(state);
      return state;
    },
    close: () => sqlite.close()
  };
}

interface ReadFailureState extends ReadFailure {
  fired: number;
  readonly times: number;
  readonly reads: RegExp;
}

function failRead(failures: ReadonlySet<ReadFailureState>, sql: string): void {
  for (const failure of failures) {
    if (failure.reads.test(sql) && failure.fired < failure.times) {
      failure.fired += 1;
      throw new Error(failure.message);
    }
  }
}

function migrationNames(): string[] {
  return readdirSync(new URL("../../migrations", import.meta.url))
    .filter((name) => /^\d{4}_.+\.sql$/.test(name))
    .sort();
}

class SqliteD1 {
  constructor(
    private readonly sqlite: DatabaseSync,
    private readonly hooks: {
      onPrepare?: (sql: string) => void;
      onBind?: (sql: string, values: readonly unknown[]) => void;
      beforeRun?: (sql: string) => void | Promise<void>;
      onBatch?: () => void;
    },
    private readonly failures: ReadonlySet<ReadFailureState>
  ) {}

  prepare(sql: string): SqliteD1Statement {
    this.hooks.onPrepare?.(sql);
    return new SqliteD1Statement(this.sqlite.prepare(sql), sql, this.hooks, this.failures, this.totalChanges);
  }

  /**
   * D1 reports a statement's `meta.changes` as every row it wrote, trigger rows included
   * (sqlite3_total_changes), where node:sqlite reports only the statement's own rows.
   */
  private readonly totalChanges = (): number =>
    Number((this.sqlite.prepare("SELECT total_changes() AS n").get() as { n: number }).n);



  /** D1 runs one batch at a time; a batch issued while another is open waits for it.
   * An uncontended batch still starts synchronously, as before. */
  private open: Promise<unknown> | null = null;

  batch(statements: SqliteD1Statement[]): Promise<unknown[]> {
    const run = this.open ? this.open.then(() => this.runBatch(statements)) : this.runBatch(statements);
    const settled = run.then(() => undefined, () => undefined);
    this.open = settled;
    void settled.then(() => { if (this.open === settled) this.open = null; });
    return run;
  }

  private async runBatch(statements: SqliteD1Statement[]): Promise<unknown[]> {
    this.hooks.onBatch?.();
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      const results = [];
      for (const statement of statements) {
        if (!(statement instanceof SqliteD1Statement)) {
          throw new TypeError("SQLite D1 batch received a statement from another Adapter");
        }
        results.push(await statement.batchResult());
      }
      this.sqlite.exec("COMMIT");
      return results;
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }
}

class SqliteD1Statement {
  private values: SQLInputValue[] = [];

  constructor(
    private readonly statement: StatementSync,
    private readonly sql: string,
    private readonly hooks: {
      onBind?: (sql: string, values: readonly unknown[]) => void;
      beforeRun?: (sql: string) => void | Promise<void>;
    },
    private readonly failures: ReadonlySet<ReadFailureState>,
    private readonly totalChanges: () => number
  ) {}

  bind(...values: unknown[]): this {
    this.hooks.onBind?.(this.sql, values);
    this.values = values.map(toSqliteValue);
    return this;
  }

  async first<T>(columnName?: string): Promise<T | null> {
    failRead(this.failures, this.sql);
    const row = this.statement.get(...this.values) as Record<string, unknown> | undefined;
    if (row === undefined) {
      return null;
    }
    return (columnName === undefined ? row : row[columnName]) as T;
  }

  async all<T>(): Promise<{ success: true; results: T[]; meta: Record<string, never> }> {
    failRead(this.failures, this.sql);
    return {
      success: true,
      results: this.statement.all(...this.values) as T[],
      meta: {}
    };
  }

  async run(): Promise<{
    success: true;
    results: never[];
    meta: { changes: number; last_row_id: number };
  }> {
    await this.hooks.beforeRun?.(this.sql);
    const before = this.totalChanges();
    const result = this.statement.run(...this.values);
    return {
      success: true,
      results: [],
      meta: {
        changes: this.totalChanges() - before,
        last_row_id: Number(result.lastInsertRowid)
      }
    };
  }

  async batchResult(): Promise<{
    success: true;
    results: Record<string, unknown>[];
    meta: { changes: number; last_row_id: number };
  }> {
    await this.hooks.beforeRun?.(this.sql);
    failRead(this.failures, this.sql);
    if (this.statement.columns().length > 0) {
      return {
        success: true,
        results: this.statement.all(...this.values) as Record<string, unknown>[],
        meta: { changes: 0, last_row_id: 0 }
      };
    }
    const before = this.totalChanges();
    const result = this.statement.run(...this.values);
    return {
      success: true,
      results: [],
      meta: {
        changes: this.totalChanges() - before,
        last_row_id: Number(result.lastInsertRowid)
      }
    };
  }
}

function toSqliteValue(value: unknown): SQLInputValue {
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  return value as SQLInputValue;
}
