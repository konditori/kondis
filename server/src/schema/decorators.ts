import type { Generated as KyselyGenerated } from 'kysely';

export type Timestamp = Date | string;
export type Generated<T> = KyselyGenerated<T>;

type TableConstructor = abstract new (...arguments_: never[]) => unknown;

const COLUMNS = Symbol('columns');
type ColumnCarrier = { [COLUMNS]?: string[] };

// Registers the decorated property on its class so column lists can be derived from the schema instead of hand-copied.
export const Column = (target: object, propertyKey: string | symbol): void => {
  const ctor = (target as { constructor: ColumnCarrier }).constructor;
  if (!Object.prototype.hasOwnProperty.call(ctor, COLUMNS)) {
    ctor[COLUMNS] = [];
  }
  ctor[COLUMNS]!.push(String(propertyKey));
};

// Single source of truth for a table's column names, derived from its @Column-decorated fields.
export const getColumns = <T>(ctor: TableConstructor & { new (...arguments_: never[]): T }): (keyof T)[] =>
  ((ctor as unknown as ColumnCarrier)[COLUMNS] ?? []) as (keyof T)[];
