import type { UnitSystem } from 'src/enum';
import type { Generated } from 'src/schema/decorators';

export interface McpPreferenceTable {
  user_id: string;
  timezone: Generated<string>;
  units: Generated<UnitSystem>;
}
