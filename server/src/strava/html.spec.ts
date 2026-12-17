import { csrfToken, parseForm, unescapeHtml } from 'src/strava/html';
import { describe, expect, it } from 'vitest';

describe(parseForm.name, () => {
  it('collects what a browser would submit', () => {
    const form = `
      <form class="edit_activity" method="post">
        <input type="hidden" name="_method" value="patch">
        <input type="hidden" name="authenticity_token" value="a&amp;b">
        <input type="text" name="activity[name]" value="Morning Run">
        <input type="text" name="activity[locked]" value="x" disabled>
        <input type="checkbox" name="activity[commute]" value="1" checked>
        <input type="checkbox" name="activity[trainer]" value="1">
        <input type="file" name="photo">
        <input type="submit" name="commit" value="Save">
        <select name="activity[sport_type]">
          <option value="Run">Run</option>
          <option value="Ride" selected>Ride</option>
        </select>
        <select name="activity[visibility]"><option value="everyone">Everyone</option></select>
        <textarea name="activity[description]">Fast &lt;3</textarea>
      </form>`;

    expect(parseForm(form)).toEqual({
      _method: 'patch',
      authenticity_token: 'a&b',
      'activity[name]': 'Morning Run',
      'activity[commute]': '1',
      'activity[sport_type]': 'Ride',
      'activity[visibility]': 'everyone',
      'activity[description]': 'Fast <3',
    });
  });
});

describe(csrfToken.name, () => {
  it('reads the meta tag first and the form field otherwise', () => {
    expect(csrfToken('<meta name="csrf-token" content="meta&#x3D;">')).toBe('meta=');
    expect(csrfToken('<input name="authenticity_token" value="field">')).toBe('field');
    expect(csrfToken('<p>signed out</p>')).toBeUndefined();
  });
});

describe(unescapeHtml.name, () => {
  it('leaves code points it cannot represent alone', () => {
    expect(unescapeHtml('&#65;&#x42;&quot;&#9999999999;')).toBe('AB"&#9999999999;');
  });
});
