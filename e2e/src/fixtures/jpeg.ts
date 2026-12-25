// A photo of a phone held upright: stored as 60×40, with an EXIF mark that turns it to 40×60. Made with sharp:
//   sharp({ create: { width: 60, height: 40, channels: 3, background: '#3377aa' } })
//     .withMetadata({ orientation: 6 }).jpeg({ quality: 20, mozjpeg: true }), and its colour profile taken out
export const rotatedJpeg = (): Buffer =>
  Buffer.from(
    '/9j/4QC8RXhpZgAASUkqAAgAAAAGABIBAwABAAAABgAAABoBBQABAAAAVgAAABsBBQABAAAAXgAAACgBAwABAAAAAgAAABMCAwABAAAAAQAA' +
      'AGmHBAABAAAAZgAAAAAAAAA4YwAA6AMAADhjAADoAwAABgAAkAcABAAAADAyMTABkQcABAAAAAECAwAAoAcABAAAADAxMDABoAMAAQAAAP//' +
      'AAACoAQAAQAAADwAAAADoAQAAQAAACgAAAAAAAAA/9sAQwAoKCgoKygtMjItP0Q8RD9dVU5OVV2MZGxkbGSM1YWbhYWbhdW85LmtueS8///r' +
      '6////////////////////////9sAQwEoKCgoKygtMjItP0Q8RD9dVU5OVV2MZGxkbGSM1YWbhYWbhdW85LmtueS8///r6///////////////' +
      '/////////8IAEQgAKAA8AwEiAAIRAQMRAf/EABUAAQEAAAAAAAAAAAAAAAAAAAAD/8QAFgEBAQEAAAAAAAAAAAAAAAAAAAME/9oADAMBAAIQ' +
      'AxAAAACQvnAAAAAAAAAAA//EABQQAQAAAAAAAAAAAAAAAAAAAFD/2gAIAQEAAT8AI//EABQRAQAAAAAAAAAAAAAAAAAAADD/2gAIAQIBAT8A' +
      'T//EABQRAQAAAAAAAAAAAAAAAAAAADD/2gAIAQMBAT8AT//Z',
    'base64',
  );
