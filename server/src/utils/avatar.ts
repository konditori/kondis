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
