import type { UnitSystem, UserRole } from 'src/enum';
import type { Generated, Timestamp } from 'src/schema/decorators';

export interface UserTable {
  id: Generated<string>;
  email: string;
  first_name: string;
  last_name: string;
  avatar_path: string | null;
  avatar_mime_type: string | null;
  avatar_size: number | null;
  password_hash: string;
  role: Generated<UserRole>;
  unit_system: Generated<UnitSystem>;
  created_at: Generated<Timestamp>;
  updated_at: Generated<Timestamp>;
}
