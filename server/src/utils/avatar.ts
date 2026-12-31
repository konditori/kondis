import { publicMediaUrl } from 'src/utils/media';

/**
Where the small copy of a profile picture is stored, if there is a picture. The size of the picture is in the name, so
the copy of an earlier picture is never taken for a copy of this one.
*/
export const smallAvatarPath = (
  avatar: { avatar_path: string | null; avatar_size: number | null } | undefined,
): string | undefined =>
  avatar?.avatar_path && avatar.avatar_size
    ? `${avatar.avatar_path.replace(/\.[^./]+$/, '')}-256-${avatar.avatar_size}.webp`
    : undefined;

/**
Which picture a file holds. Every new one is stored under a name of its own; the pictures from before that all have the
same version, as none of them is written again.
*/
export const avatarVersion = (path: string): string => /\.([\da-f]{12})\.webp$/.exec(path)?.[1] ?? '0';

/**
Where people get a picture. The version makes the address another one for a new picture, so nobody is shown an old
picture they still have.
*/
export const avatarUrl = (userId: string, path: string | null, mediaBaseUrl?: string): string | null =>
  path && publicMediaUrl(mediaBaseUrl, path, `/api/v1/users/${userId}/avatar?v=${avatarVersion(path)}`);
