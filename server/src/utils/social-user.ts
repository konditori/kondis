import type { SocialUser } from 'src/dtos/social.dto';
import { publicMediaUrl } from 'src/utils/media';

export const toSocialUser = (
  user: { id: string; first_name: string; last_name: string; avatar_path: string | null },
  mediaBaseUrl?: string,
): SocialUser => ({
  id: user.id,
  firstName: user.first_name,
  lastName: user.last_name,
  avatarUrl: user.avatar_path
    ? publicMediaUrl(mediaBaseUrl, user.avatar_path, `/api/v1/users/${user.id}/avatar`)
    : null,
});
