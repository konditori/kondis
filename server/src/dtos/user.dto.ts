import { z } from '@hono/zod-openapi';

import { UnitSystem, UserRole } from 'src/enum';

export const NewUserInputSchema = z.object({
  email: z.string().email(),
  first_name: z.string(),
  last_name: z.string(),
  password_hash: z.string(),
  role: z.enum([UserRole.Admin, UserRole.User]),
});

export type NewUserInput = z.infer<typeof NewUserInputSchema>;

export type NewUserInputDto = z.output<typeof NewUserInputSchema>;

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
