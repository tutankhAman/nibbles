import type { Database } from "bun:sqlite";
import { artifacts } from "./artifacts";
import { snapshot } from "./backup";
import { openDatabase } from "./database";
import { acquireOwner, check } from "./owner";

export { restoreBackup } from "./backup";

export type Vault = {
  readonly root: string;
  readonly db: Database;
  write(value: unknown): string;
  read<T>(ref: string): T;
  backup(): string;
  close(): void;
};

export type VaultOptions = {
  beforeUpgrade?: (db: Database, version: number) => void;
  boundary?: (
    name:
      | "before-artifact-flush"
      | "after-artifact-flush"
      | "before-backup"
      | "after-backup",
  ) => void;
};

export function openVault(
  path: string,
  migrations: readonly string[] = [],
  { boundary, beforeUpgrade }: VaultOptions = {},
): Vault {
  const { root, close: release } = acquireOwner(path);
  let connection: Database | undefined;

  function close() {
    try {
      connection?.close();
    } finally {
      connection = undefined;
      release();
    }
  }

  try {
    const db = openDatabase(root, migrations, (current, version) => {
      beforeUpgrade?.(current, version);
      snapshot(root, current, boundary);
    });
    connection = db;
    const store = artifacts(root, db, boundary);
    return {
      root,
      db,
      close,
      read<T>(ref: string) {
        check(connection, "Vault closed");
        return store.read<T>(ref);
      },
      write(value) {
        check(connection, "Vault closed");
        return store.write(value);
      },
      backup() {
        check(connection, "Vault closed");
        return snapshot(root, db, boundary);
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}
