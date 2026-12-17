import { ActivityType, StreamType } from 'src/enum';

export type TcxInput = {
  sport: ActivityType;
  startedAt: Date;
  elapsedTime: number | null;
  distance: number | null;
  calories: number | null;
  streams: ReadonlyArray<{ type: StreamType; data: ReadonlyArray<number | null> }>;
};

const RUNNING = new Set([ActivityType.Run, ActivityType.TrailRun, ActivityType.VirtualRun]);
const BIKING = new Set([
  ActivityType.Ride,
  ActivityType.GravelRide,
  ActivityType.MountainBikeRide,
  ActivityType.EBikeRide,
  ActivityType.EMountainBikeRide,
  ActivityType.VirtualRide,
  ActivityType.Velomobile,
  ActivityType.Handcycle,
]);

const escapeXml = (text: string): string =>
  text.replaceAll(
    /[<>&"']/g,
    (character) => `&${{ '<': 'lt', '>': 'gt', '&': 'amp', '"': 'quot', "'": 'apos' }[character]};`,
  );

const finite = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const element = (name: string, value: string): string => `<${name}>${value}</${name}>`;

/**
A TCX file built from an activity's stored streams, for an activity Kondis has no original file for. An activity
without streams, such as a strength workout, gets two points that mark its start and end.
*/
export const buildTcx = ({ sport, startedAt, elapsedTime, distance, calories, streams }: TcxInput): string => {
  const byType = new Map(streams.map((stream) => [stream.type, stream.data]));
  const at = (type: StreamType, index: number): number | undefined => {
    const value = byType.get(type)?.[index];
    return finite(value) ? value : undefined;
  };
  const length = Math.max(0, ...streams.map((stream) => stream.data.length));
  const start = startedAt.getTime();

  const points: string[] = [];
  for (let index = 0; index < length; index++) {
    const offset = at(StreamType.Time, index);
    if (offset === undefined) {
      continue;
    }
    const parts = [element('Time', new Date(start + offset * 1000).toISOString())];
    const latitude = at(StreamType.Latitude, index);
    const longitude = at(StreamType.Longitude, index);
    if (latitude !== undefined && longitude !== undefined) {
      parts.push(
        element(
          'Position',
          element('LatitudeDegrees', String(latitude)) + element('LongitudeDegrees', String(longitude)),
        ),
      );
    }
    const altitude = at(StreamType.Altitude, index);
    if (altitude !== undefined) {
      parts.push(element('AltitudeMeters', String(altitude)));
    }
    const covered = at(StreamType.Distance, index);
    if (covered !== undefined) {
      parts.push(element('DistanceMeters', String(covered)));
    }
    const heartRate = at(StreamType.Heartrate, index);
    if (heartRate !== undefined) {
      parts.push(element('HeartRateBpm', element('Value', String(Math.round(heartRate)))));
    }
    const cadence = at(StreamType.Cadence, index);
    if (cadence !== undefined) {
      parts.push(element('Cadence', String(Math.min(254, Math.round(cadence)))));
    }
    const power = at(StreamType.Power, index);
    if (power !== undefined) {
      parts.push(element('Extensions', element('ns3:TPX', element('ns3:Watts', String(Math.round(power))))));
    }
    points.push(element('Trackpoint', parts.join('')));
  }

  const seconds = finite(elapsedTime) ? elapsedTime : 0;
  if (points.length === 0) {
    const end = new Date(start + seconds * 1000).toISOString();
    points.push(
      element('Trackpoint', element('Time', startedAt.toISOString())),
      element('Trackpoint', element('Time', end)),
    );
  }

  const tcxSport = RUNNING.has(sport) ? 'Running' : BIKING.has(sport) ? 'Biking' : 'Other';
  const lap = [
    element('TotalTimeSeconds', String(seconds)),
    element('DistanceMeters', String(finite(distance) ? distance : 0)),
    element('Calories', String(finite(calories) ? Math.round(calories) : 0)),
    element('Intensity', 'Active'),
    element('TriggerMethod', 'Manual'),
    element('Track', points.join('')),
  ].join('');
  const id = escapeXml(startedAt.toISOString());

  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2" ' +
    'xmlns:ns3="http://www.garmin.com/xmlschemas/ActivityExtension/v2">' +
    `<Activities><Activity Sport="${tcxSport}">${element('Id', id)}` +
    `<Lap StartTime="${id}">${lap}</Lap>` +
    '</Activity></Activities></TrainingCenterDatabase>\n'
  );
};
