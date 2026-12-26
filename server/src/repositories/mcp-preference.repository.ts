import type { UnitSystem } from 'src/enum';
import type { KondisDatabase } from 'src/types';

export class McpPreferenceRepository {
  constructor(private readonly db: KondisDatabase) {}

  /**
  What the user chose for MCP clients. Until they do, the units are those of their account.
  */
  findByUserId(userId: string) {
    return this.db
      .selectFrom('user')
      .leftJoin('mcp_preference', 'mcp_preference.user_id', 'user.id')
      .select(({ fn, val }) => [
        fn.coalesce('mcp_preference.timezone', val('UTC')).as('timezone'),
        fn.coalesce('mcp_preference.units', 'user.unit_system').as('units'),
      ])
      .where('user.id', '=', userId)
      .executeTakeFirst();
  }

  async upsert(userId: string, timezone: string, units: UnitSystem): Promise<void> {
    await this.db
      .insertInto('mcp_preference')
      .values({ user_id: userId, timezone, units })
      .onConflict((conflict) => conflict.column('user_id').doUpdateSet({ timezone, units }))
      .execute();
  }
}
