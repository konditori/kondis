import { Effect } from 'effect';
import { effectRepository, type EffectRepository } from 'src/effect';
import { UnitSystem } from 'src/enum';
import { timezoneSchema } from 'src/mcp/context';
import type { McpPreferenceRepository } from 'src/repositories/mcp-preference.repository';
import { z } from 'zod';

export const McpPreferenceSchema = z.object({
  timezone: timezoneSchema,
  units: z.enum(UnitSystem),
});

export class McpPreferenceService {
  private readonly preferences: EffectRepository<McpPreferenceRepository>;

  constructor(preferences: McpPreferenceRepository) {
    this.preferences = effectRepository(preferences);
  }

  get(userId: string) {
    return Effect.gen(this, function* () {
      return (
        (yield* this.preferences.findByUserId(userId)) ?? {
          timezone: 'UTC',
          units: UnitSystem.Metric,
        }
      );
    });
  }

  update(userId: string, input: z.infer<typeof McpPreferenceSchema>) {
    return Effect.gen(this, function* () {
      const value = McpPreferenceSchema.parse(input);
      yield* this.preferences.upsert(userId, value.timezone, value.units);
      return value;
    });
  }
}
