import { describe, expect, it } from 'vitest';

import { parseXml } from 'src/utils/xml';

describe(parseXml.name, () => {
  it('reads elements as properties: text alone as a string, anything more as an object', () => {
    expect(
      parseXml(`<?xml version="1.0" encoding="UTF-8"?>
        <gpx version="1.1">
          <trk>
            <name>Morning run</name>
            <trkseg>
              <trkpt lat="59.33" lon="18.07"><ele>12.5</ele></trkpt>
              <trkpt lat="59.34" lon="18.08"/>
            </trkseg>
          </trk>
        </gpx>`),
    ).toEqual({
      gpx: {
        version: '1.1',
        trk: {
          name: 'Morning run',
          trkseg: {
            trkpt: [
              { lat: '59.33', lon: '18.07', ele: '12.5' },
              { lat: '59.34', lon: '18.08' },
            ],
          },
        },
      },
    });
  });

  it('keeps the text of an element that also has attributes under #text', () => {
    expect(parseXml('<a><b unit="m"> 12 </b></a>')).toEqual({ a: { b: { unit: 'm', '#text': '12' } } });
  });

  it('drops namespace prefixes and namespace declarations', () => {
    expect(
      parseXml(
        '<gpx xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxtpx="http://example.com/tpx" xsi:schemaLocation="x">' +
          '<extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>150</gpxtpx:hr></gpxtpx:TrackPointExtension></extensions>' +
          '</gpx>',
      ),
    ).toEqual({ gpx: { schemaLocation: 'x', extensions: { TrackPointExtension: { hr: '150' } } } });
  });

  it('leaves numbers as text', () => {
    expect(parseXml('<a><b>007</b><c>1e3</c></a>')).toEqual({ a: { b: '007', c: '1e3' } });
  });

  it('decodes the entities XML defines, in text and in attributes, and leaves any other as it is', () => {
    expect(parseXml('<a title="Tom &amp; &quot;Jerry&quot;">&lt;caf&#233; &#xE9;&gt; &nbsp; &#xD800;</a>')).toEqual({
      a: { title: 'Tom & "Jerry"', '#text': '<café é> &nbsp; &#xD800;' },
    });
  });

  it('takes a CDATA section as text, without decoding what looks like an entity in it', () => {
    expect(parseXml('<a><name><![CDATA[Rock & roll &amp; <b>more</b>]]></name></a>')).toEqual({
      a: { name: 'Rock & roll &amp; <b>more</b>' },
    });
  });

  it('skips comments, processing instructions and a document type with declarations of its own', () => {
    expect(
      parseXml(
        '<?xml version="1.0"?><!DOCTYPE a [<!ENTITY x "y"> <!ELEMENT a (b)>]><!-- top --><a><!-- <b>no</b> --><b>yes</b><?pi x?></a>',
      ),
    ).toEqual({ a: { b: 'yes' } });
  });

  it('gives an empty element an empty string', () => {
    expect(parseXml('<a><b></b><c/></a>')).toEqual({ a: { b: '', c: '' } });
  });

  it('closes elements left open at the end', () => {
    expect(parseXml('<a><b>1</b><c>2')).toEqual({ a: { b: '1', c: '2' } });
  });

  it.each([
    ['a closing tag', '<a></a'],
    ['a comment', '<a><!-- never ends</a>'],
    ['a CDATA section', '<a><![CDATA[never ends</a>'],
    ['a processing instruction', '<?xml never ends'],
    ['an opening tag', '<a lat="1"'],
  ])('refuses %s that is not closed', (_name, xml) => {
    expect(() => parseXml(xml)).toThrow();
  });

  it('reads a track of many points without recursion', () => {
    const points = Array.from({ length: 20_000 }, (_, index) => `<trkpt lat="${index}" lon="1"><ele>2</ele></trkpt>`);
    const parsed = parseXml(`<gpx><trk><trkseg>${points.join('\n')}</trkseg></trk></gpx>`) as {
      gpx: { trk: { trkseg: { trkpt: { lat: string }[] } } };
    };

    expect(parsed.gpx.trk.trkseg.trkpt).toHaveLength(20_000);
    expect(parsed.gpx.trk.trkseg.trkpt.at(-1)).toEqual({ lat: '19999', lon: '1', ele: '2' });
  });
});
