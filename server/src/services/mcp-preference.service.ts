import { Effect } from 'effect';
import { fromPromise } from 'src/effect';
import { UnitSystem } from 'src/enum';
import { timezoneSchema } from 'src/mcp/context';
import type { McpPreferenceRepository } from 'src/repositories/mcp-preference.repository';
import { z } from 'zod';

export const McpPreferenceSchema = z.object({
  timezone: timezoneSchema,
  units: z.enum(UnitSystem),
});

export class McpPreferenceService {
  constructor(private readonly preferences: McpPreferenceRepository) {}

  get(userId: string) {
    return Effect.gen(this, function* () {
      return (
        (yield* fromPromise(() => this.preferences.findByUserId(userId))) ?? {
          timezone: 'UTC',
          units: UnitSystem.Metric,
        }
      );
    });
  }

  update(userId: string, input: z.infer<typeof McpPreferenceSchema>) {
    return Effect.gen(this, function* () {
      const value = McpPreferenceSchema.parse(input);
      yield* fromPromise(() => this.preferences.upsert(userId, value.timezone, value.units));
      return value;
    });
  }
}
