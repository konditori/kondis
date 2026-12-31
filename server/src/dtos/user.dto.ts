import { z } from '@hono/zod-openapi';

import { UnitSystem, type UserRole } from 'src/enum';

export type NewUserInput = {
  email: string;
  first_name: string;
  last_name: string;
  password_hash: string;
  role: UserRole;
};

export const ProfileUpdateSchema = z
  .object({
    firstName: z.string().trim().min(1).max(80).optional(),
    lastName: z.string().trim().min(1).max(80).optional(),
    unitSystem: z
      .enum([UnitSystem.Metric, UnitSystem.Imperial])
      .optional()
      .describe('Metric or imperial for the whole account, on every device'),
  })
  .refine((value) => (value.firstName === undefined) === (value.lastName === undefined), {
    message: 'Change the first and last name together',
  });

/**
The profile fields to change; a field left out keeps its value.
*/
export type ProfileChanges = z.output<typeof ProfileUpdateSchema>;
