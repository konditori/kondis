import { ActivityType, StreamType } from 'src/enum';
import { ConsoleLogger } from 'src/logger';
import { TcxRepository } from 'src/repositories/tcx.repository';
import { buildTcx } from 'src/strava/tcx';
import { describe, expect, it } from 'vitest';

const startedAt = new Date('2026-05-01T06:30:00.000Z');

describe(buildTcx.name, () => {
  it('writes a point for every timed sample, with what each one has', () => {
    const tcx = buildTcx({
      sport: ActivityType.Run,
      startedAt,
      elapsedTime: 10,
      distance: 30,
      calories: 4.4,
      streams: [
        { type: StreamType.Time, data: [0, 5, null, 10] },
        { type: StreamType.Latitude, data: [59.33, 59.3301, 59.3302, null] },
        { type: StreamType.Longitude, data: [18.06, 18.0601, 18.0602, null] },
        { type: StreamType.Heartrate, data: [120.4, 130, 131, 140] },
        { type: StreamType.Power, data: [null, 250, 251, 260] },
      ],
    });

    expect(tcx).toContain('<Activity Sport="Running">');
    expect(tcx.match(/<Trackpoint>/g)).toHaveLength(3);
    expect(tcx).toContain(
      '<Trackpoint><Time>2026-05-01T06:30:00.000Z</Time><Position><LatitudeDegrees>59.33</LatitudeDegrees><LongitudeDegrees>18.06</LongitudeDegrees></Position><HeartRateBpm><Value>120</Value></HeartRateBpm></Trackpoint>',
    );
    expect(tcx).toContain(
      '<Time>2026-05-01T06:30:10.000Z</Time><HeartRateBpm><Value>140</Value></HeartRateBpm><Extensions><ns3:TPX><ns3:Watts>260</ns3:Watts></ns3:TPX></Extensions>',
    );
    expect(tcx).toContain(
      '<TotalTimeSeconds>10</TotalTimeSeconds><DistanceMeters>30</DistanceMeters><Calories>4</Calories>',
    );
  });

  it('marks the start and end of an activity that has no samples', () => {
    const tcx = buildTcx({
      sport: ActivityType.WeightTraining,
      startedAt,
      elapsedTime: 3600,
      distance: null,
      calories: null,
      streams: [],
    });

    expect(tcx).toContain('<Activity Sport="Other">');
    expect(tcx).toContain(
      '<Track><Trackpoint><Time>2026-05-01T06:30:00.000Z</Time></Trackpoint><Trackpoint><Time>2026-05-01T07:30:00.000Z</Time></Trackpoint></Track>',
    );
  });

  it('reads back through the TCX importer', () => {
    const tcx = buildTcx({
      sport: ActivityType.Ride,
      startedAt,
      elapsedTime: 2,
      distance: 12,
      calories: 1,
      streams: [
        { type: StreamType.Time, data: [0, 1, 2] },
        { type: StreamType.Latitude, data: [59.33, 59.3301, 59.3302] },
        { type: StreamType.Longitude, data: [18.06, 18.0601, 18.0602] },
        { type: StreamType.Distance, data: [0, 6, 12] },
      ],
    });

    const messages = new TcxRepository(new ConsoleLogger({ logLevels: [] })).decode(Buffer.from(tcx));

    expect(messages.recordMesgs).toHaveLength(3);
    expect(messages.sessionMesgs?.[0]).toMatchObject({ sport: 'biking' });
  });
});
