import type { AuthenticatedUser } from 'src/auth';
import type { SocialUser } from 'src/dtos/social.dto';
import { avatarUrl } from 'src/utils/avatar';

export const toAuthUser = ({ avatarPath, ...user }: AuthenticatedUser, mediaBaseUrl?: string) => ({
  ...user,
  avatarUrl: avatarUrl(user.id, avatarPath, mediaBaseUrl),
});

export const toSocialUser = (
  user: { id: string; first_name: string; last_name: string; avatar_path: string | null },
  mediaBaseUrl?: string,
): SocialUser => ({
  id: user.id,
  firstName: user.first_name,
  lastName: user.last_name,
  avatarUrl: avatarUrl(user.id, user.avatar_path, mediaBaseUrl),
});
