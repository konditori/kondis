// Strava's web pages are read with patterns rather than a DOM: the server has no DOM, and only a few fields matter.

export const unescapeHtml = (text: string): string =>
  text.replaceAll(/&(#x[0-9a-f]+|#[0-9]+|amp|lt|gt|quot|apos);/gi, (match, entity: string) => {
    const lower = entity.toLowerCase();
    const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
    if (lower in named) {
      return named[lower];
    }
    const code = lower.startsWith('#x') ? Number.parseInt(lower.slice(2), 16) : Math.trunc(Number(lower.slice(1)));
    return Number.isSafeInteger(code) && code > 0 && code <= 0x10_ff_ff ? String.fromCodePoint(code) : match;
  });

const attribute = (tag: string, name: string): string | undefined => {
  const value = new RegExp(String.raw`\b${name}=(?:"([^"]*)"|'([^']*)')`).exec(tag);
  return value ? unescapeHtml(value[1] ?? value[2] ?? '') : undefined;
};

/**
The fields a browser would submit for this form: enabled inputs, checked checkboxes and radios, the selected option of
each select, and every textarea.
*/
export const parseForm = (form: string): Record<string, string> => {
  const data: Record<string, string> = {};

  for (const [tag] of form.matchAll(/<input\b[^>]*>/g)) {
    const name = attribute(tag, 'name');
    const type = attribute(tag, 'type')?.toLowerCase() ?? 'text';
    if (
      name === undefined ||
      /\sdisabled\b/.test(tag) ||
      ['submit', 'button', 'file', 'image', 'reset'].includes(type)
    ) {
      continue;
    }
    if (type === 'checkbox' || type === 'radio') {
      if (/\schecked\b/.test(tag)) {
        data[name] = attribute(tag, 'value') ?? 'on';
      }
      continue;
    }
    data[name] = attribute(tag, 'value') ?? '';
  }

  for (const [tag] of form.matchAll(/<select\b[^>]*>[\s\S]*?<\/select>/g)) {
    const open = /<select\b[^>]*>/.exec(tag)?.[0] ?? '';
    const name = attribute(open, 'name');
    if (name === undefined || /\sdisabled\b/.test(open)) {
      continue;
    }
    let option: RegExpExecArray | undefined;
    for (const candidate of tag.matchAll(/<option\b([^>]*)>([\s\S]*?)<\/option>/g)) {
      option ??= candidate;
      if (/\sselected\b/.test(` ${candidate[1]}`)) {
        option = candidate;
        break;
      }
    }
    if (option) {
      data[name] = attribute(option[1], 'value') ?? unescapeHtml(option[2].trim());
    }
  }

  for (const [tag] of form.matchAll(/<textarea\b[^>]*>[\s\S]*?<\/textarea>/g)) {
    const name = attribute(/<textarea\b[^>]*>/.exec(tag)?.[0] ?? '', 'name');
    if (name !== undefined) {
      data[name] = unescapeHtml(/>([\s\S]*)<\/textarea>/.exec(tag)?.[1] ?? '');
    }
  }

  return data;
};

/**
Rails' CSRF token, from the page's meta tag or a form's hidden field.
*/
export const csrfToken = (page: string): string | undefined => {
  const value =
    /<meta\s+name="csrf-token"\s+content="([^"]+)"/.exec(page)?.[1] ??
    /name="authenticity_token"\s+value="([^"]+)"/.exec(page)?.[1];
  return value === undefined ? undefined : unescapeHtml(value);
};
