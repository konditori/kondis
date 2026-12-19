// The reader looks only for ASCII markup characters, where a UTF-16 code unit is the code point, and it does so
// for every character of files of several megabytes.
/* eslint-disable unicorn/prefer-code-point */
export type XmlValue = string | XmlElement | XmlValue[];
export type XmlElement = { [name: string]: XmlValue };

const TEXT = '#text';
const NAMED_ENTITIES: Record<string, string> = { amp: '&', apos: "'", gt: '>', lt: '<', quot: '"' };

const decodeEntities = (text: string): string =>
  text.includes('&')
    ? text.replaceAll(/&(#x[\da-f]+|#\d+|amp|apos|gt|lt|quot);/gi, (entity, name: string) => {
        if (name.startsWith('#')) {
          const code = name[1] === 'x' || name[1] === 'X' ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
          return code > 0 && code <= 0x10_ff_ff && (code < 0xd8_00 || code > 0xdf_ff)
            ? String.fromCodePoint(code)
            : entity;
        }
        return NAMED_ENTITIES[name.toLowerCase()] ?? entity;
      })
    : text;

// `gpxtpx:hr` is read as `hr`.
const localName = (name: string): string => {
  const colon = name.indexOf(':');
  return colon === -1 ? name : name.slice(colon + 1);
};

// Namespace declarations (`xmlns`, `xmlns:gpxtpx`) describe the document, not the element.
const attributeName = (name: string): string => (name === 'xmlns' || name.startsWith('xmlns:') ? '' : localName(name));

const add = (parent: XmlElement, name: string, value: XmlValue): void => {
  const existing = parent[name];
  if (existing === undefined) {
    parent[name] = value;
  } else if (Array.isArray(existing)) {
    existing.push(value);
  } else {
    parent[name] = [existing, value];
  }
};

/**
Reads an XML document into plain objects, for the activity files Kondis imports.

An element becomes a property of its parent, named without its namespace prefix: its text when it has nothing
else, otherwise an object holding its attributes and children, with any text of its own under `#text`. An element
that repeats becomes an array. Text is trimmed and left as text, never turned into a number. Comments, processing
instructions and the document type are skipped, and only the entities XML itself defines are decoded.

Track files hold tens of thousands of elements, and this reads one in a few milliseconds, where a general XML
library that tracks each element's path took half a second. It does not check that the document is valid: a
closing tag closes the open element whatever its name, and elements left open at the end are closed.
*/
export function parseXml(xml: string): XmlElement {
  const root: XmlElement = Object.create(null) as XmlElement;
  // The open elements, innermost last. An element gets an object only once it has an attribute or a child.
  const names: string[] = [];
  const elements: (XmlElement | undefined)[] = [];
  const texts: string[] = [];
  const length = xml.length;
  let position = 0;

  const close = (): void => {
    const name = names.pop();
    if (name === undefined) {
      return;
    }
    const element = elements.pop();
    const text = decodeEntities(texts.pop() ?? '').trim();
    let value: XmlValue = text;
    if (element) {
      if (text !== '') {
        element[TEXT] = text;
      }
      value = element;
    }
    const depth = names.length;
    const parent = depth === 0 ? root : (elements[depth - 1] ??= Object.create(null) as XmlElement);
    add(parent, name, value);
  };

  while (position < length) {
    const open = xml.indexOf('<', position);
    if (open !== position && names.length > 0) {
      const text = xml.slice(position, open === -1 ? length : open);
      const depth = names.length - 1;
      // Indentation between elements is most of a document's text.
      if (texts[depth] !== '' || text.trim() !== '') {
        texts[depth] += text;
      }
    }
    if (open === -1) {
      break;
    }
    const marker = xml.charCodeAt(open + 1);
    if (marker === 47 /* / */) {
      const end = xml.indexOf('>', open + 2);
      if (end === -1) {
        throw new Error('A closing tag is not closed');
      }
      close();
      position = end + 1;
      continue;
    }
    if (marker === 63 /* ? */) {
      const end = xml.indexOf('?>', open + 2);
      if (end === -1) {
        throw new Error('A processing instruction is not closed');
      }
      position = end + 2;
      continue;
    }
    if (marker === 33 /* ! */) {
      if (xml.startsWith('<!--', open)) {
        const end = xml.indexOf('-->', open + 4);
        if (end === -1) {
          throw new Error('A comment is not closed');
        }
        position = end + 3;
      } else if (xml.startsWith('<![CDATA[', open)) {
        const end = xml.indexOf(']]>', open + 9);
        if (end === -1) {
          throw new Error('A CDATA section is not closed');
        }
        if (names.length > 0) {
          // Kept apart from entity decoding by escaping the one character it looks for.
          texts[names.length - 1] += xml.slice(open + 9, end).replaceAll('&', '&amp;');
        }
        position = end + 3;
      } else {
        // A document type, which may hold declarations of its own in brackets.
        let depth = 0;
        let index = open + 2;
        for (; index < length; index += 1) {
          const code = xml.charCodeAt(index);
          if (code === 91 /* [ */) {
            depth += 1;
          } else if (code === 93 /* ] */) {
            depth -= 1;
          } else if (code === 62 /* > */ && depth <= 0) {
            break;
          }
        }
        if (index >= length) {
          throw new Error('A declaration is not closed');
        }
        position = index + 1;
      }
      continue;
    }

    // An opening tag: its name, then its attributes, up to `>` or `/>`.
    let index = open + 1;
    while (index < length) {
      const code = xml.charCodeAt(index);
      if (code === 62 || code === 47 || code <= 32) {
        break;
      }
      index += 1;
    }
    const name = localName(xml.slice(open + 1, index));
    if (name === '') {
      throw new Error('An element has no name');
    }
    let element: XmlElement | undefined;
    let selfClosing = false;
    for (;;) {
      while (index < length && xml.charCodeAt(index) <= 32) {
        index += 1;
      }
      if (index >= length) {
        throw new Error(`The <${name}> tag is not closed`);
      }
      const code = xml.charCodeAt(index);
      if (code === 62 /* > */) {
        index += 1;
        break;
      }
      if (code === 47 /* / */) {
        selfClosing = true;
        index += 1;
        continue;
      }
      const nameStart = index;
      while (index < length) {
        const next = xml.charCodeAt(index);
        if (next === 61 || next === 62 || next === 47 || next <= 32) {
          break;
        }
        index += 1;
      }
      const attribute = attributeName(xml.slice(nameStart, index));
      while (index < length && xml.charCodeAt(index) <= 32) {
        index += 1;
      }
      if (xml.charCodeAt(index) !== 61 /* = */) {
        // An attribute without a value says nothing these files use.
        continue;
      }
      index += 1;
      while (index < length && xml.charCodeAt(index) <= 32) {
        index += 1;
      }
      const quote = xml.charCodeAt(index);
      let value: string;
      if (quote === 34 || quote === 39) {
        const end = xml.indexOf(quote === 34 ? '"' : "'", index + 1);
        if (end === -1) {
          throw new Error(`An attribute of <${name}> is not closed`);
        }
        value = xml.slice(index + 1, end);
        index = end + 1;
      } else {
        const valueStart = index;
        while (index < length) {
          const next = xml.charCodeAt(index);
          if (next === 62 || next <= 32) {
            break;
          }
          index += 1;
        }
        value = xml.slice(valueStart, index);
      }
      if (attribute !== '') {
        element ??= Object.create(null) as XmlElement;
        element[attribute] = decodeEntities(value).trim();
      }
    }
    names.push(name);
    elements.push(element);
    texts.push('');
    if (selfClosing) {
      close();
    }
    position = index;
  }
  while (names.length > 0) {
    close();
  }
  return root;
}
